import { randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(scrypt);
const parameters = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const fiveMinutes = 300_000;

export async function hashSeoPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const key = await derive(password, salt, 64, parameters);
  return `scrypt:${salt}:${key.toString("hex")}`;
}

export function createSeoAccess({ passwordHash, users = [], now = Date.now, ttl = 900_000 }) {
  const configured = /^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/.test(passwordHash || "");
  const allowed = new Set(users);
  const grants = new Map();
  const attempts = new Map();
  const fail = (status, message) => Object.assign(new Error(message), { status });

  function status(session) {
    const eligible = allowed.has(session.userId);
    const grant = grants.get(session.sessionId);
    const unlocked = Boolean(configured && eligible && grant &&
      grant.id === session.seoGrant && grant.userId === session.userId && grant.until > now());
    return { configured, eligible, unlocked, until: unlocked ? grant.until : null };
  }

  function lock(session) {
    grants.delete(session.sessionId);
    delete session.seoGrant;
  }

  async function unlock(session, password) {
    if (!configured) throw fail(503, "El acceso SEO no está configurado.");
    if (!allowed.has(session.userId) || !session.sessionId)
      throw fail(403, "Tu cuenta no puede desbloquear los campos SEO.");
    if (typeof password !== "string" || !password || password.length > 200)
      throw fail(400, "Introduce la contraseña de superadministrador SEO.");
    const time = now();
    for (const [id, grant] of grants) if (grant.until <= time) grants.delete(id);
    for (const [id, attempt] of attempts) if (attempt.until <= time) attempts.delete(id);
    const attempt = attempts.get(session.userId);
    if ((attempt?.count || 0) >= 5)
      throw fail(429, "Demasiados intentos. Espera cinco minutos.");
    attempts.set(session.userId, { count: (attempt?.count || 0) + 1, until: attempt?.until || time + fiveMinutes });
    const [, salt, expected] = passwordHash.split(":"), key = await derive(password, salt, 64, parameters);
    if (!timingSafeEqual(key, Buffer.from(expected, "hex")))
      throw fail(403, "La contraseña de superadministrador SEO no es correcta.");
    session.seoGrant = randomUUID();
    grants.set(session.sessionId, { id: session.seoGrant, userId: session.userId, until: now() + ttl });
    attempts.delete(session.userId);
    return status(session);
  }

  return { status, lock, unlock };
}
