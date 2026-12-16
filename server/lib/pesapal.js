/**
 * Pesapal API 3.0 client.
 * Sandbox: https://cybqa.pesapal.com/pesapalv3
 * Live:    https://pay.pesapal.com/v3
 * Docs:    https://developer.pesapal.com/how-to-integrate/e-commerce/api-30-json/api-reference
 */

export const PESAPAL_SANDBOX_URL = "https://cybqa.pesapal.com/pesapalv3";
export const PESAPAL_LIVE_URL = "https://pay.pesapal.com/v3";

const STATUS_BY_CODE = {
  0: "invalid",
  1: "completed",
  2: "failed",
  3: "reversed",
};

export class PesapalError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = "PesapalError";
    this.status = status;
  }
}

export function pesapalConfig(env = process.env) {
  const consumerKey = env.PESAPAL_CONSUMER_KEY?.trim() || "";
  const consumerSecret = env.PESAPAL_CONSUMER_SECRET?.trim() || "";
  const mode = env.PESAPAL_ENV?.trim().toLowerCase() === "live" ? "live" : "sandbox";
  const baseUrl = (
    env.PESAPAL_BASE_URL?.trim() ||
    (mode === "live" ? PESAPAL_LIVE_URL : PESAPAL_SANDBOX_URL)
  ).replace(/\/$/, "");
  return {
    enabled: Boolean(consumerKey && consumerSecret),
    consumerKey,
    consumerSecret,
    mode,
    baseUrl,
    ipnId: env.PESAPAL_IPN_ID?.trim() || "",
    ipnUrl: env.PESAPAL_IPN_URL?.trim() || "",
    callbackUrl: env.PESAPAL_CALLBACK_URL?.trim() || "",
  };
}

/** Pesapal billing text: letters, numbers, and - _ . : @ only. Spaces become dashes. */
const PESAPAL_FIELD = /[^A-Za-z0-9\-_.:@]+/g;

export function pesapalField(value, fallback = "") {
  const cleaned = String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(PESAPAL_FIELD, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);
  return cleaned || fallback;
}

/** Uganda handset as Pesapal shows it: 07XXXXXXXX, country code sent separately. */
export function pesapalPhone(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  let local = digits;
  if (local.startsWith("256")) local = local.slice(3);
  if (local.startsWith("0")) local = local.slice(1);
  if (local.length === 9) return `0${local}`;
  return digits;
}

export function splitPayerName(fullName) {
  const parts = String(fullName || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const first = parts[0] || "Customer";
  const last = parts.length > 1 ? parts.slice(1).join(" ") : first;
  return { first, last };
}

/** Amount is the server-priced order total in major units (UGX whole shillings). */
export function buildSubmitOrderBody({ order, callbackUrl, notificationId }) {
  const { first, last } = splitPayerName(order.full_name);
  const amount = Number(order.total);
  return {
    id: String(order.merchant_reference || order.id),
    currency: order.currency || "UGX",
    amount,
    description: `One Source order ${String(order.id).slice(0, 8)}`,
    callback_url: callbackUrl,
    notification_id: notificationId,
    billing_address: {
      email_address: order.email,
      phone_number: pesapalPhone(order.phone),
      country_code: "UG",
      first_name: pesapalField(first, "Customer"),
      middle_name: "",
      last_name: pesapalField(last, "Customer"),
      line_1: pesapalField(order.address_line1, "Kampala"),
      line_2: pesapalField(order.address_line2),
      city: pesapalField(order.city, "Kampala"),
      state: pesapalField(order.district),
      postal_code: "",
      zip_code: "",
    },
  };
}

export function normalizePesapalStatus(body = {}) {
  const description = String(body.payment_status_description || "")
    .trim()
    .toUpperCase();
  const code = Number(body.status_code);
  let status = "pending";
  if (description === "COMPLETED" || code === 1) status = "completed";
  else if (description === "FAILED" || code === 2) status = "failed";
  else if (description === "REVERSED" || code === 3) status = "reversed";
  else if (description === "INVALID" || code === 0) status = "invalid";
  else if (STATUS_BY_CODE[code]) status = STATUS_BY_CODE[code];
  return {
    status,
    statusCode: Number.isFinite(code) ? code : null,
    confirmationCode: body.confirmation_code || null,
    merchantReference: body.merchant_reference || null,
    trackingId: body.order_tracking_id || null,
    message: body.message || body.payment_status_description || "",
    raw: body,
  };
}

export function ipnAck({ orderNotificationType, orderTrackingId, orderMerchantReference }) {
  return {
    orderNotificationType: orderNotificationType || "IPNCHANGE",
    orderTrackingId: orderTrackingId || "",
    orderMerchantReference: orderMerchantReference || "",
    status: 200,
  };
}

function pesapalFailed(res, data) {
  if (!res.ok) return true;
  if (data?.error && typeof data.error === "object" && (data.error.message || data.error.code)) {
    return true;
  }
  const status = String(data?.status ?? "");
  return Boolean(status) && status !== "200";
}

function pesapalMessage(res, data) {
  return (
    data?.error?.message ||
    data?.message ||
    `Pesapal request failed (${res.status})`
  );
}

export function createPesapalClient({
  config,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
} = {}) {
  let token = "";
  let tokenExpiresAt = 0;

  async function requestToken(force = false) {
    if (!force && token && now() < tokenExpiresAt - 60_000) return token;
    const res = await fetchImpl(`${config.baseUrl}/api/Auth/RequestToken`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        consumer_key: config.consumerKey,
        consumer_secret: config.consumerSecret,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (pesapalFailed(res, data) || !data?.token) {
      throw new PesapalError(pesapalMessage(res, data));
    }
    token = data.token;
    const expiry = Date.parse(data.expiryDate || "");
    tokenExpiresAt = Number.isFinite(expiry) ? expiry : now() + 4 * 60 * 1000;
    return token;
  }

  async function authed(path, { method = "GET", body } = {}) {
    const bearer = await requestToken();
    const res = await fetchImpl(`${config.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${bearer}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (pesapalFailed(res, data)) {
      throw new PesapalError(pesapalMessage(res, data));
    }
    return data;
  }

  return {
    requestToken,
    registerIpn({ url, method = "GET" }) {
      return authed("/api/URLSetup/RegisterIPN", {
        method: "POST",
        body: { url, ipn_notification_type: method },
      });
    },
    submitOrder(body) {
      return authed("/api/Transactions/SubmitOrderRequest", { method: "POST", body });
    },
    getStatus(orderTrackingId) {
      const query = new URLSearchParams({ orderTrackingId: String(orderTrackingId) });
      return authed(`/api/Transactions/GetTransactionStatus?${query}`);
    },
  };
}

let cachedIpnId = "";
let singleton = null;

export function getPesapalClient(env = process.env) {
  const config = pesapalConfig(env);
  const key = `${config.baseUrl}|${config.consumerKey}`;
  if (!singleton || singleton.key !== key) {
    singleton = { key, config, client: createPesapalClient({ config }) };
  }
  return singleton;
}

export async function ensureIpnId(client, config, { url }) {
  if (config.ipnId) return config.ipnId;
  if (cachedIpnId) return cachedIpnId;
  const registered = await client.registerIpn({ url, method: "GET" });
  const id = registered?.ipn_id;
  if (!id) {
    throw new PesapalError(
      "Pesapal did not return an IPN id. Register the notification URL in the Pesapal dashboard and set PESAPAL_IPN_ID."
    );
  }
  cachedIpnId = id;
  console.log(`[pesapal] registered IPN ${id}. Set PESAPAL_IPN_ID to reuse it.`);
  return id;
}

/** Test helper. */
export function _resetPesapalCacheForTests() {
  cachedIpnId = "";
  singleton = null;
}
