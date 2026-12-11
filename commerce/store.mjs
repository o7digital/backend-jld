import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { openAgenda, testDepositCents } from "./agenda.mjs";

export const salons = ["santa-fe", "polanco"];
export const brands = ["kerastase", "jean-louis-david"];
export const problem = (status, message) => Object.assign(new Error(message), { status });
const digest = (value) => createHash("sha256").update(value).digest("hex");
const skuPattern = /^[A-Z0-9][A-Z0-9_.-]{0,59}$/;
const cents = (value) => Number.isSafeInteger(value) && value >= 1 && value <= 100_000_00;
const stock = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 10000;
const epoch = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) && Number.isFinite(Date.parse(value));
const holdLength = 15 * 60_000;
const checkoutLength = 45 * 60_000;

export function productFields(input) {
  if (!input || typeof input !== "object" || typeof input.sku !== "string" || !skuPattern.test(input.sku) || !brands.includes(input.brand) ||
      typeof input.name !== "string" || !input.name.trim() || input.name.length > 140 ||
      !cents(input.priceCents) || !stock(input.santaFe) || !stock(input.polanco) || typeof input.active !== "boolean")
    throw problem(400, "Revisa SKU, marca, nombre, precio y existencias por salón.");
  const variant = input.variant ?? "";
  const image = input.image ?? "";
  const collection = input.collection ?? "";
  const description = input.description ?? "";
  const demo = input.demo ?? false;
  if (typeof collection !== "string" || collection.length > 80 || typeof description !== "string" || description.length > 800 || typeof demo !== "boolean")
    throw problem(400, "Revisa la colección, la descripción y el estado de demostración.");
  if (typeof variant !== "string" || variant.length > 80 || typeof image !== "string" || image.length > 700)
    throw problem(400, "Variante o imagen no válida.");
  if (image) {
    let url;
    try { url = new URL(image); } catch { throw problem(400, "La imagen debe usar HTTPS."); }
    if (url.protocol !== "https:" || url.username || url.password) throw problem(400, "La imagen debe usar HTTPS.");
  }
  let offer = null;
  if (input.offer !== undefined && input.offer !== null) {
    const { priceCents, startsAt, endsAt } = input.offer;
    if (!cents(priceCents) || priceCents >= input.priceCents || !epoch(startsAt) || !epoch(endsAt) || Date.parse(startsAt) >= Date.parse(endsAt))
      throw problem(400, "La oferta debe tener un precio menor y fechas de inicio y fin válidas.");
    offer = { priceCents, startsAt: Date.parse(startsAt), endsAt: Date.parse(endsAt) };
  }
  return { sku: input.sku, brand: input.brand, name: input.name.trim(), variant, image, priceCents: input.priceCents,
    santaFe: input.santaFe, polanco: input.polanco, active: input.active, offer, presentation: { collection: collection.trim(), description: description.trim(), demo } };
}

export function createStore(path, now = Date.now) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)));
    INSERT OR IGNORE INTO settings VALUES ('shop', 0), ('kerastase', 1), ('jean-louis-david', 0);
    CREATE TABLE IF NOT EXISTS products (
      sku TEXT PRIMARY KEY, brand TEXT NOT NULL, name TEXT NOT NULL, variant TEXT NOT NULL, image TEXT NOT NULL,
      price_cents INTEGER NOT NULL, santa_fe INTEGER NOT NULL, polanco INTEGER NOT NULL, active INTEGER NOT NULL,
      offer_price INTEGER, offer_start INTEGER, offer_end INTEGER
    );
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, salon TEXT NOT NULL, total_cents INTEGER NOT NULL,
      created INTEGER NOT NULL, expires INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('awaiting_payment','cancelled'))
    );
    CREATE TABLE IF NOT EXISTS order_items (
      order_id TEXT REFERENCES orders(id) ON DELETE CASCADE, sku TEXT NOT NULL,
      name TEXT NOT NULL, quantity INTEGER NOT NULL, price_cents INTEGER NOT NULL,
      PRIMARY KEY(order_id, sku)
    );
    CREATE TABLE IF NOT EXISTS stripe_checkout (
      order_id TEXT PRIMARY KEY REFERENCES orders(id), session_id TEXT UNIQUE,
      state TEXT NOT NULL CHECK(state IN ('pending','paid','expired'))
    );
    CREATE INDEX IF NOT EXISTS order_item_sku ON order_items(sku);
    CREATE INDEX IF NOT EXISTS order_hold_expiry ON orders(salon, state, expires);`);
  if (!db.prepare("PRAGMA table_info(products)").all().some((column) => column.name === "presentation")) {
    db.exec("ALTER TABLE products ADD COLUMN presentation TEXT NOT NULL DEFAULT '{}'");
  }
  const presentation = (row) => ({ collection: "", description: "", demo: false, ...JSON.parse(row.presentation) });
  const settings = () => Object.fromEntries(db.prepare("SELECT * FROM settings").all().map((entry) => [entry.key, Boolean(entry.enabled)]));
  const toProduct = (row) => ({ sku: row.sku, brand: row.brand, name: row.name, variant: row.variant, image: row.image,
    priceCents: row.price_cents, santaFe: row.santa_fe, polanco: row.polanco, active: Boolean(row.active), ...presentation(row),
    offer: row.offer_price === null ? null : {priceCents: row.offer_price, startsAt: new Date(row.offer_start).toISOString(), endsAt: new Date(row.offer_end).toISOString()} });
  const transaction = (work) => {
    db.exec("BEGIN IMMEDIATE");
    try { const result = work(); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  };
  const reserved = db.prepare(`SELECT coalesce(sum(i.quantity), 0) AS quantity FROM order_items i
    JOIN orders o ON o.id=i.order_id LEFT JOIN stripe_checkout s ON s.order_id=o.id
    WHERE i.sku=? AND o.salon=? AND o.state='awaiting_payment'
    AND (s.state='pending' OR (s.state IS NULL AND o.expires>?))`);
  const availability = (row, salon, time) => Math.max(0,
    row[salon === "polanco" ? "polanco" : "santa_fe"] - reserved.get(row.sku, salon, time).quantity);
  const salePrice = (row, time) => row.offer_start !== null && row.offer_start <= time && time < row.offer_end ? row.offer_price : row.price_cents;
  const allProducts = db.prepare("SELECT * FROM products ORDER BY brand, name, sku");
  const orderById = db.prepare(`SELECT o.*, s.session_id, s.state AS checkout_state FROM orders o
    LEFT JOIN stripe_checkout s ON s.order_id=o.id WHERE o.id=?`);
  const details = db.prepare("SELECT sku,name,quantity,price_cents AS priceCents FROM order_items WHERE order_id=? ORDER BY sku");
  const agenda = openAgenda(db, now, salons, problem, transaction);
  const paymentItems = (id) => {
    const items = details.all(id);
    const appointment = agenda.appointment(id);
    if (appointment) items.push({ sku: "APPOINTMENT", name: `Anticipo de prueba · ${appointment.name}`, quantity: 1, priceCents: appointment.priceCents });
    return items;
  };
  const getOrder = (id, token) => {
    if (typeof id !== "string" || !/^[\da-f-]{36}$/.test(id) || typeof token !== "string" || !/^[\w-]{32}$/.test(token))
      throw problem(400,"Referencia no válida.");
    const order = orderById.get(id);
    if (!order || order.token_hash !== digest(token)) throw problem(404,"Pedido no disponible.");
    return order;
  };
  const summary = (order) => ({ id: order.id, totalCents: order.total_cents, expiresAt: new Date(order.expires).toISOString(),
    state: order.checkout_state === "pending" ? "payment_pending" : order.checkout_state ??
      (order.state === "awaiting_payment" && order.expires <= now() ? "expired" : order.state) });
  return {
    agenda,
    admin() {
      const time = now();
      const orders = db.prepare(`SELECT o.id,o.salon,o.total_cents AS totalCents,o.created,o.expires,
        CASE WHEN s.state='pending' THEN 'payment_pending' WHEN s.state IS NOT NULL THEN s.state
        WHEN o.state='awaiting_payment' AND o.expires<=? THEN 'expired' ELSE o.state END AS state
        FROM orders o LEFT JOIN stripe_checkout s ON s.order_id=o.id ORDER BY o.created DESC LIMIT 50`).all(time);
      return { settings: settings(), products: allProducts.all().map(toProduct), orders: orders.map((order) => ({ ...order, appointment: agenda.appointment(order.id) })) };
    },
    set(key, enabled) {
      if (!["shop", ...brands].includes(key) || typeof enabled !== "boolean") throw problem(400, "Ajuste no válido.");
      db.prepare("UPDATE settings SET enabled = ? WHERE key = ?").run(Number(enabled), key);
      return settings();
    },
    import(items) {
      if (!Array.isArray(items) || !items.length || items.length > 500) throw problem(400, "Importa entre 1 y 500 referencias.");
      const rows = items.map(productFields);
      if (new Set(rows.map((row) => row.sku)).size !== rows.length) throw problem(400, "El archivo contiene un SKU duplicado.");
      return transaction(() => {
        const upsert = db.prepare(`INSERT INTO products (sku,brand,name,variant,image,price_cents,santa_fe,polanco,active,
          offer_price,offer_start,offer_end,presentation) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(sku) DO UPDATE SET
          brand=excluded.brand, name=excluded.name, variant=excluded.variant, image=excluded.image,
          price_cents=excluded.price_cents, santa_fe=excluded.santa_fe, polanco=excluded.polanco, active=excluded.active,
          offer_price=excluded.offer_price, offer_start=excluded.offer_start, offer_end=excluded.offer_end, presentation=excluded.presentation`);
        const time = now();
        for (const row of rows) {
          if (reserved.get(row.sku, "santa-fe", time).quantity > row.santaFe || reserved.get(row.sku, "polanco", time).quantity > row.polanco)
            throw problem(409, `El stock de ${row.sku} es menor que la cantidad reservada.`);
          upsert.run(row.sku,row.brand,row.name,row.variant,row.image,row.priceCents,row.santaFe,row.polanco,Number(row.active),row.offer?.priceCents ?? null,row.offer?.startsAt ?? null,row.offer?.endsAt ?? null, JSON.stringify(row.presentation));
        }
        return { imported: rows.length };
      });
    },
    remove(sku) {
      if (!skuPattern.test(sku)) throw problem(400, "SKU no válido.");
      return transaction(() => {
        const time = now();
        if (salons.some((salon) => reserved.get(sku, salon, time).quantity > 0))
          throw problem(409, "Este producto tiene pedidos pendientes.");
        return { removed: Boolean(db.prepare("DELETE FROM products WHERE sku=?").run(sku).changes) };
      });
    },
    catalog(salon) {
      if (!salons.includes(salon)) throw problem(400, "Selecciona Santa Fe o Polanco.");
      const config = settings(), time = now();
      const products = config.shop ? allProducts.all().filter((row) => row.active && config[row.brand]).map((row) => {
        const priceCents = salePrice(row,time);
        return {sku:row.sku,brand:row.brand,name:row.name,variant:row.variant,image:row.image, ...presentation(row),
          priceCents, compareAtCents: priceCents < row.price_cents ? row.price_cents : null, available: availability(row,salon,time)};
      }) : [];
      return { enabled: config.shop, currency: "MXN", products };
    },
    createOrder(salon, lines, appointment) {
      if (!salons.includes(salon) || !Array.isArray(lines) || (!lines.length && !appointment) || lines.length > 20)
        throw problem(400,"Selecciona un salón y productos.");
      return transaction(() => {
        const config = settings(), time = now();
        if (lines.length && !config.shop) throw problem(409,"La tienda de prueba está pausada.");
        const slot = appointment ? agenda.slotForOrder(appointment, salon, time) : null;
        const seen = new Set();
        const items = lines.map((line) => {
          if (!line || typeof line.sku !== "string" || !skuPattern.test(line.sku) || seen.has(line.sku) || !Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity > 10)
            throw problem(400,"Revisa las referencias y las cantidades.");
          seen.add(line.sku);
          const row = db.prepare("SELECT * FROM products WHERE sku=?").get(line.sku);
          if (!row?.active || !config[row.brand] || line.quantity > availability(row,salon,time))
            throw problem(409,"Algunos productos ya no tienen existencias. Actualiza tu carrito.");
          return { sku:row.sku,name:row.name,quantity:line.quantity,priceCents:salePrice(row,time) };
        });
        const id = randomUUID(), token = randomBytes(24).toString("base64url"), expires = Math.min(time + holdLength, slot?.starts ?? Infinity);
        const totalCents = items.reduce((sum,item) => sum + item.priceCents * item.quantity, slot ? testDepositCents : 0);
        db.prepare("INSERT INTO orders VALUES(?,?,?,?,?,?,'awaiting_payment')").run(id,digest(token),salon,totalCents,time,expires);
        const insert = db.prepare("INSERT INTO order_items VALUES(?,?,?,?,?)");
        for (const item of items) insert.run(id,item.sku,item.name,item.quantity,item.priceCents);
        if (slot) agenda.attach(id, slot);
        return { id, token, expiresAt: new Date(expires).toISOString(), salon, currency:"MXN", totalCents,
          items: paymentItems(id), appointment: agenda.appointment(id), state:"awaiting_payment" };
      });
    },
    cancel(id, token) {
      return transaction(() => {
        const order = getOrder(id, token);
        if (order.checkout_state === "pending" || order.checkout_state === "paid") throw problem(409,"Consulta el estado del pago con Stripe.");
        db.prepare("UPDATE orders SET state='cancelled' WHERE id=? AND state='awaiting_payment'").run(id);
        return { cancelled:true };
      });
    },
    payment(id, token) {
      const order = getOrder(id, token);
      return { ...summary(order), sessionId: order.session_id, items: paymentItems(id) };
    },
    beginPayment(id, token) {
      return transaction(() => {
        const order = getOrder(id, token);
        const { state } = summary(order);
        if (state === "payment_pending") return { ...summary(order), sessionId: order.session_id, items: paymentItems(id) };
        if (state !== "awaiting_payment" || (!settings().shop && details.all(id).length)) throw problem(409,"El pedido no está disponible para pago.");
        if (order.total_cents < 1000) throw problem(400,"El total mínimo de Stripe es de $10 MXN.");
        const appointment = agenda.appointment(id);
        const deadline = Math.floor((now() + checkoutLength) / 1000) * 1000;
        if (appointment && Date.parse(appointment.starts_at) <= deadline) throw problem(409,"Elige un horario con más tiempo para pagar.");
        db.prepare("INSERT INTO stripe_checkout VALUES (?,NULL,'pending')").run(id);
        db.prepare("UPDATE orders SET expires=? WHERE id=?").run(deadline, id);
        return { ...summary(orderById.get(id)), sessionId: null, items: paymentItems(id) };
      });
    },
    acceptStripeSession(session) {
      const id = session.client_reference_id;
      if (typeof id !== "string" || !/^[\da-f-]{36}$/.test(id) || session.metadata?.jld_environment !== "dev2") return null;
      return transaction(() => {
        const order = orderById.get(id);
        if (!order?.checkout_state) return null;
        if (!/^cs_test_[a-zA-Z0-9]+$/.test(session.id) || session.livemode !== false || session.mode !== "payment" ||
            session.currency !== "mxn" || session.amount_total !== order.total_cents || session.expires_at * 1000 !== order.expires ||
            (order.session_id && session.id !== order.session_id)) throw problem(409,"Los datos de Stripe no corresponden al pedido.");
        if (order.checkout_state !== "pending") return summary(order);
        let state = "pending";
        if (session.status === "complete" && session.payment_status === "paid") {
          const column = order.salon === "polanco" ? "polanco" : "santa_fe";
          const decrement = db.prepare(`UPDATE products SET ${column}=${column}-? WHERE sku=? AND ${column}>=?`);
          for (const item of details.all(id)) {
            if (!decrement.run(item.quantity, item.sku, item.quantity).changes) throw new Error("Paid order has inconsistent stock");
          }
          state = "paid";
        } else if (session.status === "expired") state = "expired";
        db.prepare("UPDATE stripe_checkout SET session_id=?,state=? WHERE order_id=?").run(session.id,state,id);
        return summary(orderById.get(id));
      });
    },
    close() { db.close(); },
  };
}
