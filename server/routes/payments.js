import { Router } from "express";
import { requireSupabase } from "../lib/supabase.js";
import { pesapalConfig, getPesapalClient, ipnAck, PesapalError } from "../lib/pesapal.js";
import { applyPesapalTransaction } from "../lib/pesapalOrders.js";

function readIpn(req) {
  const source = { ...(req.query || {}), ...(req.body || {}) };
  const pick = (...keys) => {
    for (const key of keys) {
      if (source[key] != null && String(source[key]).trim()) return String(source[key]).trim();
    }
    return "";
  };
  return {
    orderTrackingId: pick("OrderTrackingId", "orderTrackingId", "order_tracking_id"),
    orderMerchantReference: pick(
      "OrderMerchantReference",
      "orderMerchantReference",
      "order_merchant_reference"
    ),
    orderNotificationType:
      pick("OrderNotificationType", "orderNotificationType", "order_notification_type") ||
      "IPNCHANGE",
  };
}

export function createPaymentsRouter({ getDb = requireSupabase, getClient = getPesapalClient } = {}) {
  const router = Router();

  router.get("/config", (_req, res) => {
    const config = pesapalConfig();
    res.set("Cache-Control", "no-store").json({
      pesapal: config.enabled,
      pesapalMode: config.enabled ? config.mode : null,
    });
  });

  async function syncTracking(orderTrackingId, merchantReference) {
    const { client } = getClient();
    const transaction = await client.getStatus(orderTrackingId);
    transaction.order_tracking_id = transaction.order_tracking_id || orderTrackingId;
    if (!transaction.merchant_reference && merchantReference) {
      transaction.merchant_reference = merchantReference;
    }
    return applyPesapalTransaction(getDb(), transaction);
  }

  /** Browser return: ask Pesapal for the real status, then update the order. */
  router.get("/pesapal/status", async (req, res) => {
    const orderTrackingId = String(
      req.query.orderTrackingId || req.query.OrderTrackingId || ""
    ).trim();
    if (!orderTrackingId) {
      return res.status(400).json({ error: "orderTrackingId is required" });
    }
    if (!pesapalConfig().enabled) {
      return res.status(503).json({ error: "Pesapal is not configured" });
    }
    try {
      const merchantReference = String(
        req.query.orderMerchantReference || req.query.OrderMerchantReference || ""
      ).trim();
      const applied = await syncTracking(orderTrackingId, merchantReference);
      if (!applied.ok && applied.status === "unknown") {
        return res.status(404).json({ error: "Payment not found" });
      }
      res.set("Cache-Control", "no-store").json({
        ok: true,
        status: applied.status,
        orderId: applied.orderId,
      });
    } catch (error) {
      const status = error instanceof PesapalError ? error.status : 502;
      console.error("[pesapal] status", error.message);
      res.status(status).json({ error: error.message || "Could not check Pesapal status" });
    }
  });

  /** Pesapal server notification. Must answer with their IPN JSON. */
  async function ipn(req, res) {
    const notice = readIpn(req);
    const ack = ipnAck(notice);
    if (!notice.orderTrackingId) {
      return res.status(400).json({ ...ack, status: 500 });
    }
    try {
      if (pesapalConfig().enabled) {
        await syncTracking(notice.orderTrackingId, notice.orderMerchantReference);
      }
    } catch (error) {
      console.error("[pesapal] ipn", error.message);
      return res.status(500).json({ ...ack, status: 500 });
    }
    res.json(ack);
  }

  router.get("/pesapal/ipn", ipn);
  router.post("/pesapal/ipn", ipn);

  return router;
}

export default createPaymentsRouter();
