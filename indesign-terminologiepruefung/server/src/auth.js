"use strict";

/**
 * Anmeldung: Passwörter (scrypt), Sitzungen (Cookie), API-Schlüssel für das Plugin.
 */

const crypto = require("node:crypto");

const SESSION_COOKIE = "tp_session";
const SESSION_DAYS = 7;
const ROLES = { viewer: 1, editor: 2, admin: 3 };

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$${salt.toString("base64")}$${hash.toString("base64")}`;
}

function verifyPassword(password, stored) {
  const parts = String(stored || "").split("$");
  if (parts.length !== 4 || parts[0] !== "scrypt") return false;
  const N = Number(parts[1]);
  const salt = Buffer.from(parts[2], "base64");
  const expected = Buffer.from(parts[3], "base64");
  const actual = crypto.scryptSync(String(password), salt, expected.length, { N, r: 8, p: 1 });
  return crypto.timingSafeEqual(actual, expected);
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function randomToken(prefix) {
  return (prefix || "") + crypto.randomBytes(24).toString("base64url");
}

function parseCookies(header) {
  const out = {};
  String(header || "")
    .split(";")
    .forEach((part) => {
      const i = part.indexOf("=");
      if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    });
  return out;
}

function createAuth(db, config) {
  const now = () => Date.now();

  function createSession(userId) {
    const token = randomToken();
    const expires = now() + SESSION_DAYS * 86400000;
    db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(sha256(token), userId, expires);
    db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now());
    return { token, expires };
  }

  function sessionCookie(token, expires) {
    const parts = [`${SESSION_COOKIE}=${token}`, "Path=/", "HttpOnly", "SameSite=Lax"];
    if (expires === 0) parts.push("Max-Age=0");
    else parts.push(`Max-Age=${SESSION_DAYS * 86400}`);
    if (config.cookieSecure) parts.push("Secure");
    return parts.join("; ");
  }

  function destroySession(token) {
    if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
  }

  /**
   * Ermittelt, wer anfragt.
   * @returns {{type:"user", id, username, displayName, role} | {type:"apikey", id, name, canPropose} | null}
   */
  function identify(req) {
    const authHeader = req.headers.authorization || "";
    const bearer = /^Bearer\s+(.+)$/i.exec(authHeader);
    if (bearer) {
      const key = db.prepare("SELECT id, name, can_propose FROM api_keys WHERE key_hash = ?").get(sha256(bearer[1].trim()));
      if (!key) return null;
      db.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").run(new Date().toISOString(), key.id);
      return { type: "apikey", id: key.id, name: key.name, canPropose: !!key.can_propose };
    }
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!token) return null;
    const row = db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.role FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`
      )
      .get(sha256(token), now());
    if (!row) return null;
    return { type: "user", id: row.id, username: row.username, displayName: row.display_name || row.username, role: row.role, token };
  }

  function login(username, password) {
    const user = db.prepare("SELECT * FROM users WHERE username = ? AND active = 1").get(String(username || ""));
    // Auch bei unbekanntem Benutzer rechnen, damit die Antwortzeit nichts verrät
    const ok = verifyPassword(password, user ? user.password_hash : hashPassword("x"));
    if (!user || !ok) return null;
    return { user, session: createSession(user.id) };
  }

  function createApiKey(name, canPropose) {
    const key = randomToken("tpk_");
    const info = db
      .prepare("INSERT INTO api_keys (name, key_hash, prefix, can_propose, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(name, sha256(key), key.slice(0, 10), canPropose ? 1 : 0, new Date().toISOString());
    return { id: Number(info.lastInsertRowid), key };
  }

  /** Legt beim ersten Start einen Administrator an. */
  function ensureAdmin(log) {
    const count = db.prepare("SELECT COUNT(*) AS n FROM users").get().n;
    if (count > 0) return null;
    const password = config.adminPassword || crypto.randomBytes(9).toString("base64url");
    db.prepare("INSERT INTO users (username, display_name, password_hash, role, created_at) VALUES (?, ?, ?, 'admin', ?)").run(
      "admin",
      "Administrator",
      hashPassword(password),
      new Date().toISOString()
    );
    if (!config.adminPassword && log) {
      log(`Erster Start: Benutzer „admin“ angelegt. Passwort: ${password}  (bitte nach der Anmeldung ändern)`);
    }
    return password;
  }

  return { identify, login, createSession, destroySession, sessionCookie, createApiKey, ensureAdmin };
}

function hasRole(identity, role) {
  return !!identity && identity.type === "user" && ROLES[identity.role] >= ROLES[role];
}

module.exports = { createAuth, hashPassword, verifyPassword, hasRole, parseCookies, ROLES, SESSION_COOKIE };
