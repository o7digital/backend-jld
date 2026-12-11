import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { createCommerceServer } from "../commerce/server.mjs";
import { createStore } from "../commerce/store.mjs";
import { createStripe } from "../commerce/stripe.mjs";

const product = { sku: "QA-001", brand: "kerastase", name: "Referencia de prueba", priceCents: 10000, santaFe: 2, polanco: 7, active: true };

test("sections, offers and holds use authoritative inventory for each salon", () => {
  let time = Date.parse("2026-12-10T18:00:00Z");
  const store = createStore(":memory:", () => time);
  try {
    const offer = { priceCents: 8500, startsAt: new Date(time).toISOString(), endsAt: new Date(time + 600_000).toISOString() };
    store.import([{ ...product, offer, collection: "Genesis", description: "Descripción de prueba", demo: true }, { ...product, sku: "QA-002", brand: "jean-louis-david" }]);
    assert.deepEqual(store.catalog("santa-fe"), { enabled: false, currency: "MXN", products: [] });
    assert.throws(() => store.import([{ ...product, name: "Cambio" }, { ...product, sku: "QA-INVALID", priceCents: 0 }]), { status: 400 });
    store.set("shop", true);
    assert.equal(store.catalog("santa-fe").products.length, 1);
    assert.equal(store.catalog("santa-fe").products[0].collection, "Genesis");
    assert.equal(store.catalog("santa-fe").products[0].description, "Descripción de prueba");
    assert.equal(store.catalog("santa-fe").products[0].demo, true);
    const order = store.createOrder("santa-fe", [{ sku: product.sku, quantity: 2, priceCents: 1 }]);
    assert.equal(order.items[0].name, product.name);
    assert.equal(order.totalCents, 17000);
    assert.equal(store.catalog("santa-fe").products[0].available, 0);
    assert.equal(store.catalog("polanco").products[0].available, 7);
    assert.throws(() => store.createOrder("santa-fe", [{ sku: product.sku, quantity: 1 }]), { status: 409 });
    assert.throws(() => store.remove(product.sku), { status: 409 });
    assert.throws(() => store.cancel(order.id, "x".repeat(32)), { status: 404 });
    assert.deepEqual(store.cancel(order.id, order.token), { cancelled: true });
    assert.equal(store.catalog("santa-fe").products[0].available, 2);
    store.createOrder("santa-fe", [{ sku: product.sku, quantity: 2 }]);
    time += 900_000;
    assert.equal(store.catalog("santa-fe").products[0].available, 2);
    assert.equal(store.catalog("santa-fe").products[0].priceCents, 10000);
    assert.equal(store.admin().orders.filter((entry) => entry.state === "expired").length, 1);
    store.set("jean-louis-david", true);
    assert.equal(store.catalog("santa-fe").products.length, 2);
  } finally { store.close(); }
});

test("HTTP requires the service key, admin credentials, and the exact admin origin", async () => {
  const store = createStore(":memory:");
  const proxyKey = "test-proxy-key".repeat(3);
  const adminPassword = "test-admin-password".repeat(3);
  const origin = "https://commerce-dev2.example";
  const adminHeaders = { Authorization: `Basic ${Buffer.from(`olivier:${adminPassword}`).toString("base64")}`, "Content-Type": "application/json" };
  const server = createCommerceServer({ store, proxyKey, adminPassword, adminOrigin: origin });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const request = (path, options) => fetch(`http://127.0.0.1:${server.address().port}${path}`, options);
  try {
    assert.equal((await request("/health")).status, 200);
    assert.equal((await request("/api/catalog?salon=santa-fe")).status, 404);
    assert.equal((await request("/gestion/")).status, 401);
    assert.equal((await request("/gestion/", { headers: adminHeaders })).status, 200);
    const body = JSON.stringify({ key: "shop", enabled: true });
    assert.equal((await request("/api/admin/settings", { method: "PUT", headers: adminHeaders, body })).status, 403);
    assert.equal((await request("/api/admin/settings", { method: "PUT", headers: { ...adminHeaders, Origin: origin }, body })).status, 200);
    const catalog = await request("/api/catalog?salon=santa-fe", { headers: { "x-jld-commerce-key": proxyKey } });
    assert.deepEqual(await catalog.json(), { enabled: true, currency: "MXN", products: [], stripeEnabled: false });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  }
});

test("test checkout only applies verified payment once and holds stock until Stripe resolves it", async () => {
  let time = Date.parse("2026-12-10T18:00:00Z");
  const store = createStore(":memory:", () => time);
  try {
    const stripe = createStripe({ secretKey: "sk_test_sample", webhookSecret: "whsec_example", now: () => time,
      fetchRequest: async (url, { body, headers }) => {
        assert.equal(url, "https://api.stripe.com/v1/checkout/sessions");
        assert.equal(body.get("line_items[0][price_data][unit_amount]"), "10000");
        assert.equal(body.get("line_items[0][price_data][currency]"), "mxn");
        assert.equal(body.get("allowed_payment_method_types[0]"), "card");
        assert.equal(headers["Idempotency-Key"], `jld-dev2-order-${body.get("client_reference_id")}`);
        return Response.json({ id: "cs_test_sample", livemode: false, mode: "payment", status: "open",
          client_reference_id: body.get("client_reference_id"), metadata: { jld_environment: "dev2" },
          expires_at: Number(body.get("expires_at")), currency: "mxn", amount_total: 20000 });
      },
    });
    assert.throws(() => createStripe({ secretKey: "sk_live_sample", webhookSecret: "whsec_example" }), /test credentials/);
    store.set("shop", true);
    store.import([product]);
    const order = store.createOrder("santa-fe", [{ sku: product.sku, quantity: 2 }]);
    const preparing = store.beginPayment(order.id, order.token);
    assert.equal(store.beginPayment(order.id, order.token).expiresAt, preparing.expiresAt);
    const session = await stripe.create(preparing);
    assert.equal(store.acceptStripeSession(session).state, "payment_pending");
    assert.throws(() => store.cancel(order.id, order.token), { status: 409 });
    assert.throws(() => store.acceptStripeSession({ ...session, livemode: true }), { status: 409 });
    assert.throws(() => store.acceptStripeSession({ ...session, amount_total: 1 }), { status: 409 });
    time += 46 * 60_000;
    assert.equal(store.catalog("santa-fe").products[0].available, 0);
    assert.throws(() => store.import([{ ...product, santaFe: 0 }]), { status: 409 });
    const body = Buffer.from(JSON.stringify({ type: "checkout.session.completed", livemode: false,
      data: { object: { ...session, status: "complete", payment_status: "paid" } } }));
    const timestamp = time / 1000;
    const signature = createHmac("sha256", "whsec_example").update(`${timestamp}.`).update(body).digest("hex");
    assert.throws(() => stripe.event(body, `t=${timestamp},v1=${"0".repeat(64)}`), { status: 400 });
    const verified = stripe.event(body, `t=${timestamp},v1=${signature}`);
    assert.equal(store.acceptStripeSession(verified).state, "paid");
    assert.equal(store.acceptStripeSession(verified).state, "paid");
    assert.equal(store.admin().products[0].santaFe, 0);
    const expired = store.createOrder("polanco", [{ sku: product.sku, quantity: 2 }]);
    const pending = await stripe.create(store.beginPayment(expired.id, expired.token));
    assert.equal(store.acceptStripeSession({ ...pending, id: "cs_test_expired", status: "expired" }).state, "expired");
    assert.equal(store.catalog("polanco").products[0].available, 7);
  } finally { store.close(); }
});

test("the agenda and a product share one hold, expiry and confirmed payment", () => {
  let time = Date.parse("2026-12-10T18:00:00Z");
  const store = createStore(":memory:", () => time);
  try {
    store.set("shop", true);
    store.import([product]);
    const [slot] = store.agenda.list("santa-fe", "corte");
    const hold = store.agenda.hold(slot.id);
    assert.throws(() => store.agenda.hold(slot.id), { status: 409 });
    assert.throws(() => store.createOrder("polanco", [], hold), { status: 409 });
    const order = store.createOrder("santa-fe", [{ sku: product.sku, quantity: 1 }], hold);
    assert.equal(order.totalCents, product.priceCents + hold.depositCents);
    assert.equal(order.appointment.id, slot.id);
    assert.throws(() => store.agenda.release(hold.id, hold.token), { status: 409 });
    assert.throws(() => store.agenda.hold(slot.id), { status: 409 });
    store.cancel(order.id, order.token);
    assert.equal(store.catalog("santa-fe").products[0].available, 2);
    const newHold = store.agenda.hold(slot.id);
    const unpaid = store.createOrder("santa-fe", [], newHold);
    time += 15 * 60_000;
    assert.equal(store.payment(unpaid.id, unpaid.token).state, "expired");
    const paid = store.createOrder("santa-fe", [{ sku: product.sku, quantity: 1 }], store.agenda.hold(slot.id));
    const checkout = store.beginPayment(paid.id, paid.token);
    assert.equal(checkout.items.length, 2);
    store.acceptStripeSession({ id: "cs_test_combined", livemode: false, mode: "payment", status: "complete", payment_status: "paid",
      client_reference_id: paid.id, metadata: { jld_environment: "dev2" }, expires_at: Date.parse(checkout.expiresAt) / 1000,
      currency: "mxn", amount_total: paid.totalCents });
    time += 46 * 60_000;
    assert.throws(() => store.agenda.hold(slot.id), { status: 409 });
    assert.equal(store.catalog("santa-fe").products[0].available, 1);
  } finally { store.close(); }
});
