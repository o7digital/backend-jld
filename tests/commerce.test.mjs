import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createCommerceServer } from "../commerce/server.mjs";
import { createStore } from "../commerce/store.mjs";

const product = { sku: "QA-001", brand: "kerastase", name: "Referencia de prueba", priceCents: 10000, santaFe: 2, polanco: 7, active: true };

test("sections, offers and holds use authoritative inventory for each salon", () => {
  let time = Date.parse("2026-12-10T18:00:00Z");
  const store = createStore(":memory:", () => time);
  try {
    const offer = { priceCents: 8500, startsAt: new Date(time).toISOString(), endsAt: new Date(time + 600_000).toISOString() };
    store.import([{ ...product, offer }, { ...product, sku: "QA-002", brand: "jean-louis-david" }]);
    assert.deepEqual(store.catalog("santa-fe"), { enabled: false, currency: "MXN", products: [] });
    assert.throws(() => store.import([{ ...product, name: "Cambio" }, { ...product, sku: "QA-INVALID", priceCents: 0 }]), { status: 400 });
    store.set("shop", true);
    assert.equal(store.catalog("santa-fe").products.length, 1);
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
    assert.deepEqual(await catalog.json(), { enabled: true, currency: "MXN", products: [] });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  }
});
