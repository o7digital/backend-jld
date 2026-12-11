import { createHmac, timingSafeEqual } from "node:crypto";
import { problem } from "./store.mjs";

const preview = "https://jeanlouisdavid-git-dev2-olivier-steineur.vercel.app/tienda/";

export function createStripe({ secretKey, webhookSecret, fetchRequest = fetch, now = Date.now }) {
  if (!secretKey && !webhookSecret) return null;
  if (!/^(sk|rk|rkcs)_test_\w+$/.test(secretKey || "") || !/^whsec_\w+$/.test(webhookSecret || "")) {
    throw new Error("Stripe checkout requires test credentials and the test webhook secret");
  }
  async function request(path, body, key, method = body ? "POST" : "GET") {
    const headers = { Authorization: `Bearer ${secretKey}`, "Stripe-Version": "2026-11-18.endive" };
    if (key) headers["Idempotency-Key"] = key;
    const response = await fetchRequest(`https://api.stripe.com/v1/checkout/sessions${path}`, {
      method, headers, body, redirect: "error", signal: AbortSignal.timeout(7000),
    });
    if (!response.ok) {
      console.error("JLD Stripe test request failed", response.status, response.headers.get("request-id"));
      throw problem(502, "Stripe de prueba no pudo procesar la solicitud.");
    }
    return response.json();
  }
  const sessionPath = (id) => {
    if (!/^cs_test_[a-zA-Z0-9]+$/.test(id)) throw new Error("Invalid Stripe test session ID");
    return `/${id}`;
  };
  return {
    create(order) {
      const params = new URLSearchParams({ mode: "payment", locale: "es-419", "allowed_payment_method_types[0]": "card", "adaptive_pricing[enabled]": "false",
        client_reference_id: order.id, "metadata[jld_environment]": "dev2", expires_at: String(Date.parse(order.expiresAt) / 1000),
        success_url: `${preview}?stripe=return`, cancel_url: `${preview}?stripe=return` });
      for (const [index, item] of order.items.entries()) {
        const field = `line_items[${index}]`;
        params.set(`${field}[quantity]`, String(item.quantity));
        params.set(`${field}[price_data][currency]`, "mxn");
        params.set(`${field}[price_data][unit_amount]`, String(item.priceCents));
        params.set(`${field}[price_data][product_data][name]`, item.name);
      }
      return request("", params, `jld-dev2-order-${order.id}`);
    },
    get(id) { return request(sessionPath(id)); },
    expire(id) { return request(`${sessionPath(id)}/expire`, undefined, undefined, "POST"); },
    url(session) {
      if (session.status !== "open" || !session.url) return null;
      const url = new URL(session.url);
      if (url.origin !== "https://checkout.stripe.com" || url.username || url.password) throw new Error("Unexpected checkout URL");
      return url.href;
    },
    event(body, signature = "") {
      const fields = signature.split(",").map((field) => field.trim().split("="));
      const timestamp = fields.find(([key]) => key === "t")?.[1];
      if (!timestamp || !/^\d{1,12}$/.test(timestamp) || Math.abs(now() / 1000 - Number(timestamp)) > 300) {
        throw problem(400, "Firma no válida.");
      }
      const expected = createHmac("sha256", webhookSecret).update(`${timestamp}.`).update(body).digest();
      const matches = fields.some(([key, value]) => key === "v1" && /^[a-f\d]{64}$/i.test(value || "") &&
        timingSafeEqual(expected, Buffer.from(value, "hex")));
      if (!matches) throw problem(400, "Firma no válida.");
      let event;
      try { event = JSON.parse(body); } catch { throw problem(400, "Evento no válido."); }
      if (event?.livemode !== false) throw problem(400, "Se requiere un evento de prueba.");
      if (!["checkout.session.completed", "checkout.session.expired"].includes(event.type)) return null;
      return event.data?.object;
    },
  };
}
