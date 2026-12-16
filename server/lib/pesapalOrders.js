/**
 * Start a Pesapal checkout for an order we already priced and saved,
 * and apply IPN / status results. Stock stays claimed while payment is
 * pending, and goes back only after a failed, invalid, or reversed result.
 */

import { releaseStock } from "./stockReservation.js";
import { sendOrderPlacedEmail } from "./mail.js";
import {
  PesapalError,
  buildSubmitOrderBody,
  ensureIpnId,
  getPesapalClient,
  normalizePesapalStatus,
  pesapalConfig,
} from "./pesapal.js";
import { env } from "./env.js";

const ORDER_EMAIL_SELECT = `
  id,
  email,
  full_name,
  phone,
  address_line1,
  address_line2,
  city,
  district,
  notes,
  subtotal,
  delivery_fee,
  total,
  currency,
  status,
  order_items (
    product_title,
    quantity,
    line_total
  )
`;

function isMissingPaymentsTable(error) {
  const code = String(error?.code ?? "");
  const message = String(error?.message ?? error ?? "").toLowerCase();
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    (message.includes("order_payments") &&
      (message.includes("does not exist") ||
        message.includes("schema cache") ||
        message.includes("could not find")))
  );
}

function paymentsTableError() {
  return new PesapalError(
    "Pesapal payments are not installed yet. Run server/supabase/pesapal.sql in the Supabase SQL editor.",
    503
  );
}

async function findPayment(db, { orderId, trackingId, merchantReference }) {
  let query = db.from("order_payments").select("*");
  if (orderId) query = query.eq("order_id", orderId);
  else if (trackingId) query = query.eq("tracking_id", trackingId);
  else if (merchantReference) query = query.eq("merchant_reference", merchantReference);
  else return null;
  const { data, error } = await query.maybeSingle();
  if (error) {
    if (isMissingPaymentsTable(error)) throw paymentsTableError();
    throw error;
  }
  return data;
}

async function loadOrderForEmail(db, orderId) {
  const { data, error } = await db
    .from("orders")
    .select(ORDER_EMAIL_SELECT)
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function markPayment(db, orderId, patch, fromStatus) {
  let query = db.from("order_payments").update({
    ...patch,
    updated_at: new Date().toISOString(),
  }).eq("order_id", orderId);
  if (fromStatus) query = query.eq("status", fromStatus);
  const { data, error } = await query.select("order_id, stock_released, status").maybeSingle();
  if (error) throw error;
  return data;
}

async function restoreStockAndCancel(db, orderId) {
  const claimed = await db
    .from("order_payments")
    .update({ stock_released: true, updated_at: new Date().toISOString() })
    .eq("order_id", orderId)
    .eq("stock_released", false)
    .select("order_id")
    .maybeSingle();
  if (claimed.error) throw claimed.error;
  if (!claimed.data) return;
  try {
    const { data: items, error } = await db
      .from("order_items")
      .select("product_id, quantity")
      .eq("order_id", orderId);
    if (error) throw error;
    await releaseStock(
      db,
      (items ?? []).map((item) => ({
        product_id: item.product_id,
        quantity: item.quantity,
      })),
      { via: "rpc" }
    );
    const cancelled = await db
      .from("orders")
      .update({ status: "cancelled", updated_at: new Date().toISOString() })
      .eq("id", orderId)
      .in("status", ["placed", "confirmed"])
      .select("id")
      .maybeSingle();
    if (cancelled.error) throw cancelled.error;
  } catch (error) {
    await db
      .from("order_payments")
      .update({ stock_released: false, updated_at: new Date().toISOString() })
      .eq("order_id", orderId);
    throw error;
  }
}

/**
 * Register the IPN if needed, open a Pesapal payment, and store the tracking id.
 * Throws PesapalError before any redirect exists so the caller can void the order.
 */
export async function startPesapalCheckout(db, order, { shopUrl = env.shopUrl, client, config } = {}) {
  const cfg = config || pesapalConfig();
  if (!cfg.enabled) {
    throw new PesapalError(
      "Pesapal is not configured. Add PESAPAL_CONSUMER_KEY and PESAPAL_CONSUMER_SECRET.",
      503
    );
  }
  const amount = Number(order.total);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new PesapalError("Order total must be greater than zero.", 400);
  }
  if (!order.phone) {
    throw new PesapalError("A phone number is required for Pesapal.", 400);
  }

  const merchantReference = String(order.id);
  const inserted = await db.from("order_payments").insert({
    order_id: order.id,
    provider: "pesapal",
    status: "pending",
    merchant_reference: merchantReference,
    amount,
    currency: order.currency || "UGX",
  });
  if (inserted.error) {
    if (isMissingPaymentsTable(inserted.error)) throw paymentsTableError();
    throw inserted.error;
  }

  const pesapal = client || getPesapalClient().client;
  const callbackUrl = cfg.callbackUrl || `${shopUrl}/checkout/pesapal/return`;
  const ipnUrl = cfg.ipnUrl || `${shopUrl}/api/payments/pesapal/ipn`;
  const notificationId = await ensureIpnId(pesapal, cfg, { url: ipnUrl });
  const submitted = await pesapal.submitOrder(
    buildSubmitOrderBody({
      order: { ...order, merchant_reference: merchantReference },
      callbackUrl,
      notificationId,
    })
  );
  const redirectUrl = submitted?.redirect_url;
  const trackingId = submitted?.order_tracking_id;
  if (!redirectUrl || !trackingId) {
    throw new PesapalError("Pesapal did not return a payment page.");
  }

  const saved = await db
    .from("order_payments")
    .update({ tracking_id: trackingId, updated_at: new Date().toISOString() })
    .eq("order_id", order.id);
  if (saved.error) throw saved.error;

  return {
    provider: "pesapal",
    redirectUrl,
    trackingId,
    merchantReference,
  };
}

/**
 * Apply a GetTransactionStatus payload. Safe to call from both the browser
 * return and the IPN. Only the request that wins the status change sends mail
 * or puts stock back.
 */
export async function applyPesapalTransaction(db, transaction, { notify = sendOrderPlacedEmail } = {}) {
  const normalized = normalizePesapalStatus(transaction);
  const trackingId = normalized.trackingId || transaction?.orderTrackingId || null;
  const merchantReference = normalized.merchantReference || null;
  let payment = null;
  if (trackingId) payment = await findPayment(db, { trackingId });
  if (!payment && merchantReference) {
    payment = await findPayment(db, { merchantReference });
  }
  if (!payment) return { ok: false, status: "unknown", orderId: null };

  const next = normalized.status;
  if (next === "pending") {
    return { ok: true, status: "pending", orderId: payment.order_id };
  }

  if (next === "completed") {
    if (payment.status === "completed") {
      return { ok: true, status: "completed", orderId: payment.order_id };
    }
    const won = await markPayment(
      db,
      payment.order_id,
      {
        status: "completed",
        confirmed_at: new Date().toISOString(),
        confirmation_code: normalized.confirmationCode,
        tracking_id: trackingId || payment.tracking_id,
        raw_status: normalized.raw,
      },
      "pending"
    );
    if (won) {
      const order = await loadOrderForEmail(db, payment.order_id);
      if (order) {
        notify(order).catch((error) => {
          console.error("[pesapal] placed email failed:", error.message);
        });
      }
    }
    return { ok: true, status: "completed", orderId: payment.order_id };
  }

  if (next === "failed" || next === "invalid" || next === "reversed") {
    if (payment.status === "completed" && next !== "reversed") {
      return { ok: true, status: "completed", orderId: payment.order_id };
    }
    if (payment.status === next) {
      return { ok: true, status: next, orderId: payment.order_id };
    }
    const fromStatus = payment.status === "pending" || payment.status === "completed"
      ? payment.status
      : null;
    if (!fromStatus || (next !== "reversed" && fromStatus !== "pending")) {
      return { ok: true, status: payment.status, orderId: payment.order_id };
    }
    const won = await markPayment(
      db,
      payment.order_id,
      {
        status: next,
        tracking_id: trackingId || payment.tracking_id,
        raw_status: normalized.raw,
      },
      fromStatus
    );
    if (won && !payment.stock_released) {
      try {
        await restoreStockAndCancel(db, payment.order_id);
      } catch (error) {
        await markPayment(db, payment.order_id, { status: fromStatus }, next).catch(() => {});
        throw error;
      }
    }
    return { ok: true, status: next, orderId: payment.order_id };
  }

  return { ok: true, status: payment.status, orderId: payment.order_id };
}
