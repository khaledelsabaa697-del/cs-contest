// Contestant tokens, admin sessions, timing-safe password checks and rate limits.
import crypto from "node:crypto";

export function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

// Hash both inputs first so the comparison always works on equal-length buffers.
export function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function createAuth({ db, adminPassword, rateLimitMs = 10000, sessionTtlMs = 4 * 60 * 60 * 1000 }) {
  const sessions = new Map(); // admin token -> expires at (ms)
  const lastSubmissionAt = new Map(); // contestant id -> ms

  function bearer(req) {
    const header = req.headers.authorization || "";
    return header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  }

  function resolveContestant(req) {
    const token = bearer(req);
    if (!token) return null;
    return db.prepare(`SELECT id, handle FROM contestants WHERE token_hash = ?`)
      .get(hashToken(token)) || null;
  }

  function issueAdminSession() {
    const token = crypto.randomBytes(24).toString("hex");
    sessions.set(token, Date.now() + sessionTtlMs);
    return token;
  }

  function isAdmin(req) {
    const token = bearer(req);
    if (!token) return false;
    const expiresAt = sessions.get(token);
    if (!expiresAt) return false;
    if (Date.now() >= expiresAt) {
      sessions.delete(token);
      return false;
    }
    return true;
  }

  function adminAuth(req, res, next) {
    if (!isAdmin(req)) return res.status(401).json({ error: "Unauthorized" });
    next();
  }

  function checkAdminPassword(password) {
    return safeEqual(password, adminPassword);
  }

  function checkRateLimit(contestantId) {
    const now = Date.now();
    const last = lastSubmissionAt.get(contestantId) || 0;
    if (rateLimitMs > 0 && now - last < rateLimitMs) {
      return { ok: false, retryAfterMs: rateLimitMs - (now - last) };
    }
    lastSubmissionAt.set(contestantId, now);
    return { ok: true, retryAfterMs: 0 };
  }

  function enforceProductionConfig(env = process.env) {
    if (env.NODE_ENV === "production" && (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD === "admin123")) {
      console.error("Refusing to start: set a strong ADMIN_PASSWORD before running with NODE_ENV=production.");
      process.exit(1);
    }
  }

  return {
    hashToken,
    resolveContestant,
    issueAdminSession,
    isAdmin,
    adminAuth,
    checkAdminPassword,
    checkRateLimit,
    enforceProductionConfig,
  };
}
