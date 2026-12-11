import { createHash, randomBytes } from "node:crypto";

const services = {
  corte: { name: "Corte", minutes: 45 },
  peinado: { name: "Peinado", minutes: 45 },
  barberia: { name: "Barbería", minutes: 30 },
  manicure: { name: "Manicure", minutes: 45 },
};
const timetable = ["corte", "peinado", "barberia", "manicure", "corte", "peinado", "barberia", "manicure"];
const mexicoDate = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "America/Mexico_City" });
const hash = (value) => createHash("sha256").update(value).digest("hex");
const iso = (time) => new Date(time).toISOString();
const makeSlot = (row) => ({ id: row.id, salon: row.salon, service: row.service, starts_at: iso(row.starts), ends_at: iso(row.ends) });
export const testDepositCents = 10000;

export function openAgenda(db, now, salons, problem, transaction) {
  db.exec(`CREATE TABLE IF NOT EXISTS slots (
    id INTEGER PRIMARY KEY, salon TEXT NOT NULL, service TEXT NOT NULL, starts INTEGER NOT NULL, ends INTEGER NOT NULL,
    hold_hash TEXT, hold_by INTEGER, UNIQUE (salon, starts)
  );
  CREATE TABLE IF NOT EXISTS appointment_orders (
    order_id TEXT PRIMARY KEY REFERENCES orders(id), slot_id INTEGER NOT NULL REFERENCES slots(id), price_cents INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS appointment_slots ON appointment_orders(slot_id);`);
  const seedSlot = db.prepare("INSERT OR IGNORE INTO slots (salon, service, starts, ends) VALUES (?,?,?,?)");
  const activeOrder = `SELECT 1 FROM appointment_orders r JOIN orders o ON o.id=r.order_id
    LEFT JOIN stripe_checkout p ON p.order_id=o.id WHERE r.slot_id=slots.id AND o.state='awaiting_payment'
    AND (p.state IN ('pending','paid') OR (p.state IS NULL AND o.expires>?))`;
  const freeSlot = `starts>? AND (hold_by IS NULL OR hold_by<=?) AND NOT EXISTS (${activeOrder})`;
  let seeded = "";
  function seed(time) {
    const today = mexicoDate.format(new Date(time));
    if (today === seeded) return;
    const midnight = Date.parse(`${today}T00:00:00-06:00`);
    transaction(() => {
      for (let offset = 1; offset <= 21; offset++) {
        const day = new Date(midnight + offset * 86_400_000);
        if (day.getUTCDay() < 2) continue;
        for (const salon of salons) {
          for (const [index, service] of timetable.entries()) {
            const hour = index < 4 ? 10 + index : 11 + index;
            const start = Number(day) + hour * 3_600_000;
            seedSlot.run(salon, service, start, start + services[service].minutes * 60_000);
          }
        }
      }
    });
    seeded = today;
  }
  function validHold(id, token) {
    if (!Number.isSafeInteger(id) || id < 1 || typeof token !== "string" || !/^[\w-]{32}$/.test(token))
      throw problem(400, "Selecciona un horario válido.");
  }
  return {
    list(salon, service) {
      if (!salons.includes(salon) || !Object.hasOwn(services, service)) throw problem(400, "Selecciona un salón y un servicio.");
      const time = now();
      seed(time);
      return db.prepare(`SELECT * FROM slots WHERE salon=? AND service=? AND ${freeSlot} ORDER BY starts LIMIT 40`)
        .all(salon, service, time, time, time).map(makeSlot);
    },
    hold(id) {
      if (!Number.isSafeInteger(id) || id < 1) throw problem(400, "Selecciona un horario válido.");
      const time = now();
      const token = randomBytes(24).toString("base64url");
      const row = db.prepare(`UPDATE slots SET hold_hash=?,hold_by=min(starts,?) WHERE id=? AND ${freeSlot} RETURNING *`)
        .get(hash(token), time + 10 * 60_000, id, time, time, time);
      if (!row) throw problem(409, "Este horario ya no está disponible. Elige otro.");
      return { ...makeSlot(row), token, held_until: iso(row.hold_by), depositCents: testDepositCents };
    },
    release(id, token) {
      validHold(id, token);
      const result = db.prepare("UPDATE slots SET hold_hash=NULL,hold_by=NULL WHERE id=? AND hold_hash=?").run(id, hash(token));
      if (!result.changes) throw problem(409, "Este bloqueo ya no está activo.");
      return { released: true };
    },
    slotForOrder(appointment, salon, time) {
      validHold(appointment?.id, appointment?.token);
      const row = db.prepare("SELECT * FROM slots WHERE id=? AND salon=? AND hold_hash=? AND hold_by>? AND starts>?")
        .get(appointment.id, salon, hash(appointment.token), time, time);
      if (!row) throw problem(409, "El horario no está disponible para este pedido.");
      return row;
    },
    attach(orderId, slot) {
      db.prepare("INSERT INTO appointment_orders VALUES (?,?,?)").run(orderId, slot.id, testDepositCents);
      db.prepare("UPDATE slots SET hold_hash=NULL,hold_by=NULL WHERE id=?").run(slot.id);
    },
    appointment(orderId) {
      const row = db.prepare("SELECT s.*, a.price_cents FROM appointment_orders a JOIN slots s ON s.id=a.slot_id WHERE order_id=?").get(orderId);
      return row ? { ...makeSlot(row), priceCents: row.price_cents, name: services[row.service].name } : null;
    },
  };
}
