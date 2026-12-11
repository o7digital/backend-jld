import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { createStore, problem } from "./store.mjs";
import { createStripe } from "./stripe.mjs";

const hash = (value) => createHash("sha256").update(value).digest();
const adminPage = readFileSync(new URL("./admin.html", import.meta.url));
const adminScript = readFileSync(new URL("./admin.js", import.meta.url));

async function readBody(req, limit) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) throw problem(415, "Se requiere JSON.");
  if (Number(req.headers["content-length"]) > limit) throw problem(413, "Solicitud demasiado grande.");
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) { req.resume(); throw problem(413, "Solicitud demasiado grande."); }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req, limit) {
  const body = await readBody(req, limit);
  let value;
  try { value = JSON.parse(body); } catch { throw problem(400, "JSON no válido."); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw problem(400, "JSON no válido.");
  return value;
}

export function createCommerceServer({ store, proxyKey, adminPassword, adminOrigin, stripe = null }) {
  if (!proxyKey || proxyKey.length < 24 || !adminPassword || adminPassword.length < 24 || !adminOrigin) {
    throw new Error("Missing commerce credentials or admin origin");
  }
  const proxyHash = hash(proxyKey);
  const adminHash = hash(`Basic ${Buffer.from(`olivier:${adminPassword}`).toString("base64")}`);
  return createServer({ requestTimeout: 20_000 }, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
    const send = (status, body, type = "application/json; charset=utf-8") => {
      res.writeHead(status, { "Content-Type": type });
      res.end(type.startsWith("application/json") ? JSON.stringify(body) : body);
    };
    try {
      const url = new URL(req.url, "http://commerce.internal");
      const route = `${req.method} ${url.pathname}`;
      if (route === "GET /health") return send(200, { ok: true });
      if (route === "POST /api/stripe/webhook" && stripe) {
        const session = stripe.event(await readBody(req, 256 * 1024), req.headers["stripe-signature"]);
        if (session) store.acceptStripeSession(session);
        return send(200, { received: true });
      }
      const admin = url.pathname === "/gestion" || url.pathname === "/gestion/" || url.pathname === "/gestion.js"
        || url.pathname === "/api/admin" || url.pathname.startsWith("/api/admin/");
      if (admin) {
        if (!timingSafeEqual(adminHash, hash(req.headers.authorization || ""))) {
          res.setHeader("WWW-Authenticate", 'Basic realm="JLD Commerce dev2", charset="UTF-8"');
          return send(401, { error: "Inicia sesión para gestionar la tienda." });
        }
        if (req.method !== "GET" && req.headers.origin !== adminOrigin) throw problem(403, "Origen no autorizado.");
        if (route === "GET /gestion/" || route === "GET /gestion") return send(200, adminPage, "text/html; charset=utf-8");
        if (route === "GET /gestion.js") return send(200, adminScript, "text/javascript; charset=utf-8");
        if (route === "GET /api/admin") return send(200, store.admin());
        if (route === "PUT /api/admin/settings") {
          const { key, enabled } = await readJson(req, 1024);
          return send(200, { settings: store.set(key, enabled) });
        }
        if (route === "PUT /api/admin/products") {
          const { products } = await readJson(req, 512 * 1024);
          return send(200, store.import(products));
        }
        if (req.method === "DELETE" && url.pathname.startsWith("/api/admin/products/")) {
          return send(200, store.remove(url.pathname.slice("/api/admin/products/".length)));
        }
      } else {
        if (!timingSafeEqual(proxyHash, hash(req.headers["x-jld-commerce-key"] || ""))) throw problem(404, "Ruta no disponible.");
        if (route === "GET /api/catalog") return send(200, { ...store.catalog(url.searchParams.get("salon")), stripeEnabled: Boolean(stripe) });
        if (route === "GET /api/agenda") return send(200, { slots: store.agenda.list(url.searchParams.get("salon"), url.searchParams.get("service")) });
        if (route === "POST /api/agenda/hold") {
          const { id } = await readJson(req, 512);
          return send(201, { hold: store.agenda.hold(id) });
        }
        if (route === "POST /api/agenda/release") {
          const { id, token } = await readJson(req, 512);
          return send(200, store.agenda.release(id, token));
        }
        if (route === "POST /api/orders") {
          const { salon, lines, appointment } = await readJson(req, 4096);
          return send(201, { order: store.createOrder(salon, lines, appointment) });
        }
        if (route === "POST /api/orders/cancel") {
          const { id, token } = await readJson(req, 512);
          const payment = store.payment(id, token);
          if (stripe && payment.state === "payment_pending") {
            let session = payment.sessionId ? await stripe.get(payment.sessionId) : await stripe.create(payment);
            if (session.status === "open") {
              try { session = await stripe.expire(session.id); } catch { session = await stripe.get(session.id); }
            }
            const result = store.acceptStripeSession(session);
            if (result?.state !== "expired") throw problem(409, "El pago sigue activo o ya fue confirmado.");
          }
          return send(200, store.cancel(id, token));
        }
        if (route === "POST /api/orders/checkout" && stripe) {
          const { id, token } = await readJson(req, 512);
          const order = store.beginPayment(id, token);
          const session = order.sessionId ? await stripe.get(order.sessionId) : await stripe.create(order);
          const payment = store.acceptStripeSession(session);
          if (!payment) throw problem(502, "Stripe no devolvió el pedido esperado.");
          return send(200, { payment, checkoutUrl: stripe.url(session) });
        }
        if (route === "POST /api/orders/status") {
          const { id, token } = await readJson(req, 512);
          const { sessionId, items, ...payment } = store.payment(id, token);
          if (stripe && payment.state === "payment_pending" && sessionId) {
            const refreshed = store.acceptStripeSession(await stripe.get(sessionId));
            return send(200, { payment: refreshed ?? payment });
          }
          return send(200, { payment });
        }
      }
      return send(404, { error: "Ruta no disponible." });
    } catch (error) {
      if (error.status) return send(error.status, { error: error.message });
      console.error("JLD commerce request failed", error.code || error.name);
      return send(503, { error: "La tienda de prueba no está disponible." });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { RAILWAY_ENVIRONMENT_NAME, RAILWAY_VOLUME_MOUNT_PATH, RAILWAY_PUBLIC_DOMAIN, COMMERCE_PROXY_KEY, COMMERCE_ADMIN_PASSWORD, PORT } = process.env;
  if (RAILWAY_ENVIRONMENT_NAME !== "dev2" || RAILWAY_VOLUME_MOUNT_PATH !== "/data" || !RAILWAY_PUBLIC_DOMAIN) {
    throw new Error("Commerce requires Railway dev2 and its persistent /data volume");
  }
  const store = createStore("/data/commerce.sqlite");
  const stripe = createStripe({ secretKey: process.env.COMMERCE_STRIPE_SECRET_KEY, webhookSecret: process.env.COMMERCE_STRIPE_WEBHOOK_SECRET });
  const server = createCommerceServer({ store, proxyKey: COMMERCE_PROXY_KEY, adminPassword: COMMERCE_ADMIN_PASSWORD,
    adminOrigin: `https://${RAILWAY_PUBLIC_DOMAIN}`, stripe });
  server.listen(Number(PORT) || 8080, "0.0.0.0");
  process.once("SIGTERM", () => server.close(() => store.close()));
}
