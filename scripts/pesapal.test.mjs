import assert from "node:assert/strict";
import { test } from "node:test";
import { parseOrderRequest } from "../server/lib/orderPricing.js";
import {
  buildSubmitOrderBody,
  createPesapalClient,
  ipnAck,
  normalizePesapalStatus,
  pesapalField,
  pesapalPhone,
  _resetPesapalCacheForTests,
} from "../server/lib/pesapal.js";
import { startPesapalCheckout, applyPesapalTransaction } from "../server/lib/pesapalOrders.js";

const order = {
  id: "11111111-1111-1111-1111-111111111111",
  email: "ada@example.com",
  full_name: "Ada Lovelace",
  phone: "256700000000",
  address_line1: "1 Market Street",
  address_line2: "",
  city: "Kampala",
  district: "Kampala",
  total: 24000,
  currency: "UGX",
};

function memoryDb() {
  const tables = {
    order_payments: [],
    orders: [],
    order_items: [],
    products: [],
  };
  const calls = [];

  function rows(name) {
    return tables[name] ?? [];
  }

  function chain(name) {
    const state = { filters: [], op: "select", patch: null };
    const matched = () =>
      rows(name).filter((row) =>
        state.filters.every(([column, value]) =>
          Array.isArray(value) ? value.includes(row[column]) : row[column] === value
        )
      );
    const api = {
      select() {
        return api;
      },
      eq(column, value) {
        state.filters.push([column, value]);
        return api;
      },
      in(column, value) {
        state.filters.push([column, value]);
        return api;
      },
      insert(row) {
        rows(name).push({ ...row });
        calls.push(["insert", name]);
        return Promise.resolve({ error: null });
      },
      update(patch) {
        state.op = "update";
        state.patch = patch;
        return api;
      },
      maybeSingle() {
        return Promise.resolve(api.apply());
      },
      apply() {
        const found = matched();
        if (state.op === "update") {
          const row = found[0];
          if (!row) return { data: null, error: null };
          Object.assign(row, state.patch);
          calls.push(["update", name, state.patch.status || state.patch.stock_released]);
          return { data: { ...row }, error: null };
        }
        return { data: name === "order_items" ? found : found[0] || null, error: null };
      },
      then(resolve, reject) {
        return Promise.resolve(api.apply()).then(resolve, reject);
      },
    };
    return api;
  }

  return {
    tables,
    calls,
    rpc() {
      return Promise.resolve({
        error: { code: "PGRST202", message: "could not find the function release_product_stock" },
      });
    },
    from(name) {
      if (!tables[name]) tables[name] = [];
      return chain(name);
    },
  };
}

test("pesapal submit body uses the server total and splits the payer name", () => {
  const body = buildSubmitOrderBody({
    order,
    callbackUrl: "https://shop.example/checkout/pesapal/return",
    notificationId: "ipn-1",
  });
  assert.equal(body.amount, 24000);
  assert.equal(body.currency, "UGX");
  assert.equal(body.id, order.id);
  assert.equal(body.billing_address.first_name, "Ada");
  assert.equal(body.billing_address.last_name, "Lovelace");
  assert.equal(body.billing_address.country_code, "UG");
  assert.equal(body.billing_address.line_1, "1-Market-Street");
  assert.equal(body.notification_id, "ipn-1");
});

test("pesapal address lines drop characters the gateway rejects", () => {
  const body = buildSubmitOrderBody({
    order: {
      ...order,
      full_name: "Mary-Jane O'Brien",
      address_line1: "Plot 12, Bukoto Rd.",
      address_line2: "Flat #4 / Block A",
      city: "Kampala Central",
    },
    callbackUrl: "https://shop.example/checkout/pesapal/return",
    notificationId: "ipn-1",
  });
  const allowed = /^[A-Za-z0-9\-_.:@]+$/;
  assert.equal(pesapalField("Plot 12, Bukoto Rd."), "Plot-12-Bukoto-Rd.");
  assert.equal(pesapalPhone("+256 772 120 556"), "0772120556");
  assert.equal(pesapalPhone("256772120556"), "0772120556");
  assert.equal(body.billing_address.phone_number, "0700000000");
  assert.equal(body.billing_address.line_1, "Plot-12-Bukoto-Rd.");
  assert.equal(body.billing_address.line_2, "Flat-4-Block-A");
  assert.equal(body.billing_address.city, "Kampala-Central");
  assert.equal(body.billing_address.last_name, "O-Brien");
  for (const field of ["line_1", "line_2", "city", "first_name", "last_name"]) {
    assert.match(body.billing_address[field], allowed);
  }
});

test("pesapal status codes map to completed, failed, and reversed", () => {
  assert.equal(normalizePesapalStatus({ status_code: 1 }).status, "completed");
  assert.equal(normalizePesapalStatus({ payment_status_description: "FAILED" }).status, "failed");
  assert.equal(normalizePesapalStatus({ status_code: 3 }).status, "reversed");
  assert.equal(normalizePesapalStatus({ payment_status_description: "PENDING" }).status, "pending");
  assert.equal(ipnAck({ orderTrackingId: "track-1" }).status, 200);
});

test("unknown payment methods are rejected before an order is priced", () => {
  const parsed = parseOrderRequest({
    email: "ada@example.com",
    fullName: "Ada Lovelace",
    addressLine1: "1 Market Street",
    city: "Kampala",
    paymentMethod: "bitcoin",
    items: [{ productId: "mango", quantity: 1 }],
  });
  assert.equal(parsed.error, "Invalid payment method");
});

test("checkout asks Pesapal for a redirect and stores the tracking id", async () => {
  _resetPesapalCacheForTests();
  const db = memoryDb();
  let submitted = null;
  const client = {
    async submitOrder(body) {
      submitted = body;
      return {
        redirect_url: "https://cybqa.pesapal.com/pay/abc",
        order_tracking_id: "track-1",
      };
    },
  };
  const payment = await startPesapalCheckout(db, order, {
    shopUrl: "https://shop.example",
    client,
    config: {
      enabled: true,
      ipnId: "ipn-1",
      callbackUrl: "",
      ipnUrl: "",
    },
  });
  assert.equal(payment.redirectUrl, "https://cybqa.pesapal.com/pay/abc");
  assert.equal(submitted.notification_id, "ipn-1");
  assert.equal(submitted.callback_url, "https://shop.example/checkout/pesapal/return");
  assert.equal(db.tables.order_payments[0].tracking_id, "track-1");
  assert.equal(db.tables.order_payments[0].amount, 24000);
});

test("a completed notification sends one email and a later duplicate does not", async () => {
  const db = memoryDb();
  db.tables.order_payments.push({
    order_id: order.id,
    status: "pending",
    merchant_reference: order.id,
    tracking_id: "track-1",
    stock_released: false,
  });
  db.tables.orders.push({ ...order, status: "placed", order_items: [] });
  let emails = 0;
  const txn = {
    payment_status_description: "COMPLETED",
    status_code: 1,
    merchant_reference: order.id,
    order_tracking_id: "track-1",
    confirmation_code: "ABC123",
  };
  const first = await applyPesapalTransaction(db, txn, {
    notify: async () => {
      emails += 1;
      return { sent: true };
    },
  });
  const second = await applyPesapalTransaction(db, txn, {
    notify: async () => {
      emails += 1;
      return { sent: true };
    },
  });
  assert.equal(first.status, "completed");
  assert.equal(second.status, "completed");
  assert.equal(emails, 1);
  assert.equal(db.tables.order_payments[0].status, "completed");
});

test("a failed notification cancels the order and restores stock once", async () => {
  const db = memoryDb();
  db.tables.order_payments.push({
    order_id: order.id,
    status: "pending",
    merchant_reference: order.id,
    tracking_id: "track-1",
    stock_released: false,
  });
  db.tables.orders.push({ id: order.id, status: "placed" });
  db.tables.order_items.push({ order_id: order.id, product_id: "mango", quantity: 2 });
  db.tables.products.push({ id: "mango", stock_quantity: 3, in_stock: true });
  const result = await applyPesapalTransaction(db, {
    payment_status_description: "FAILED",
    status_code: 2,
    merchant_reference: order.id,
    order_tracking_id: "track-1",
  });
  assert.equal(result.status, "failed");
  assert.equal(db.tables.orders[0].status, "cancelled");
  assert.equal(db.tables.products[0].stock_quantity, 5);
  assert.equal(db.tables.order_payments[0].stock_released, true);
});

test("pesapal client caches the bearer token", async () => {
  let authCalls = 0;
  const fetchImpl = async (url) => {
    if (String(url).endsWith("/api/Auth/RequestToken")) {
      authCalls += 1;
      return {
        ok: true,
        json: async () => ({ token: "jwt-1", expiryDate: "2099-01-01T00:00:00.000Z", status: "200" }),
      };
    }
    return {
      ok: true,
      json: async () => ({ order_tracking_id: "track-1", redirect_url: "https://pay.example", status: "200" }),
    };
  };
  const client = createPesapalClient({
    config: { baseUrl: "https://pesapal.example", consumerKey: "key", consumerSecret: "secret" },
    fetchImpl,
  });
  await client.submitOrder({ id: "1", amount: 10, currency: "UGX" });
  await client.getStatus("track-1");
  assert.equal(authCalls, 1);
});
