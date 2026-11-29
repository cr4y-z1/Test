"use strict";

/**
 * HTTP-Schicht: API für Weboberfläche und InDesign-Plugin, Auslieferung der Weboberfläche.
 * Bewusst ohne Framework – nur Node.js-Bordmittel.
 */

const fs = require("node:fs");
const path = require("node:path");
const { createAuth, hasRole, hashPassword, verifyPassword } = require("./auth.js");
const { createRepository, HttpError } = require("./repository.js");

const WEB_DIR = path.join(__dirname, "..", "web");
const MAX_BODY = 10 * 1024 * 1024;
const STATIC_TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };

function createApp({ db, config, log }) {
  const auth = createAuth(db, config);
  const repo = createRepository(db);
  const routes = [];

  function route(method, pattern, handler) {
    const keys = [];
    const re = new RegExp("^" + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), "([^/]+)")) + "$");
    routes.push({ method, re, keys, handler });
  }

  // ---------- Hilfen ----------

  function actorOf(identity) {
    if (!identity) return "anonym";
    return identity.type === "user" ? identity.username : "API: " + identity.name;
  }

  function requireUser(ctx, role) {
    if (!ctx.identity || ctx.identity.type !== "user") throw new HttpError(401, "Bitte anmelden.");
    if (role && !hasRole(ctx.identity, role)) throw new HttpError(403, "Keine Berechtigung.");
    // Schutz gegen CSRF bei Cookie-Anmeldung: Änderungen nur mit eigenem Kopfzeilenfeld
    if (ctx.method !== "GET" && ctx.req.headers["x-requested-with"] !== "tp-web") {
      throw new HttpError(403, "Anfrage abgelehnt (fehlende Kopfzeile X-Requested-With).");
    }
  }

  /** Lesender Zugriff für das Plugin: API-Schlüssel, angemeldeter Benutzer oder öffentlich (Konfiguration). */
  function requireRead(ctx) {
    if (config.publicRead) return;
    if (!ctx.identity) throw new HttpError(401, "API-Schlüssel oder Anmeldung erforderlich.");
  }

  // ---------- Anmeldung ----------

  route("GET", "/api/health", () => ({ ok: true }));

  route("POST", "/api/login", (ctx) => {
    const { username, password } = ctx.body || {};
    const result = auth.login(username, password);
    if (!result) throw new HttpError(401, "Benutzername oder Passwort falsch.");
    ctx.setHeader("Set-Cookie", auth.sessionCookie(result.session.token));
    repo.audit(result.user.username, "user.login", null, null, {});
    return { username: result.user.username, displayName: result.user.display_name || result.user.username, role: result.user.role };
  });

  route("POST", "/api/logout", (ctx) => {
    if (ctx.identity && ctx.identity.type === "user") auth.destroySession(ctx.identity.token);
    ctx.setHeader("Set-Cookie", auth.sessionCookie("", 0));
    return { ok: true };
  });

  route("GET", "/api/me", (ctx) => {
    if (!ctx.identity) throw new HttpError(401, "Nicht angemeldet.");
    const i = ctx.identity;
    return i.type === "user" ? { type: "user", username: i.username, displayName: i.displayName, role: i.role } : { type: "apikey", name: i.name };
  });

  route("PUT", "/api/me/password", (ctx) => {
    requireUser(ctx);
    const { current, next } = ctx.body || {};
    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(ctx.identity.id);
    if (!verifyPassword(current, user.password_hash)) throw new HttpError(400, "Aktuelles Passwort ist falsch.");
    validatePassword(next);
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(next), user.id);
    repo.audit(user.username, "user.password", null, null, {});
    return { ok: true };
  });

  // ---------- Termlisten ----------

  route("GET", "/api/termbases", (ctx) => {
    requireRead(ctx);
    return repo.listTermbases();
  });

  route("POST", "/api/termbases", (ctx) => {
    requireUser(ctx, "admin");
    ctx.status = 201;
    return repo.createTermbase(ctx.body, actorOf(ctx.identity));
  });

  route("PUT", "/api/termbases/:id", (ctx) => {
    requireUser(ctx, "admin");
    return repo.updateTermbase(ctx.params.id, ctx.body, actorOf(ctx.identity));
  });

  route("DELETE", "/api/termbases/:id", (ctx) => {
    requireUser(ctx, "admin");
    repo.deleteTermbase(ctx.params.id, actorOf(ctx.identity));
    return { ok: true };
  });

  route("GET", "/api/termbases/:id/revision", (ctx) => {
    requireRead(ctx);
    const tb = repo.getTermbase(ctx.params.id);
    return { termbaseId: tb.id, revision: tb.revision };
  });

  route("GET", "/api/termbases/:id/export", (ctx) => {
    requireRead(ctx);
    const tb = repo.getTermbase(ctx.params.id);
    const format = ctx.query.get("format") || "json";
    const etag = `"tb${tb.id}-r${tb.revision}-${format}"`;
    ctx.setHeader("ETag", etag);
    ctx.setHeader("Cache-Control", "no-cache");
    if (ctx.req.headers["if-none-match"] === etag) {
      ctx.status = 304;
      return null;
    }
    if (format === "csv") {
      const safeName = tb.name.replace(/[^\w.-]+/g, "_");
      ctx.setHeader("Content-Disposition", `attachment; filename="${safeName}.csv"`);
      return { raw: repo.exportCsv(tb.id), type: "text/csv; charset=utf-8" };
    }
    if (ctx.query.get("download")) {
      ctx.setHeader("Content-Disposition", `attachment; filename="${tb.name.replace(/[^\w.-]+/g, "_")}.json"`);
    }
    return repo.exportTermbase(tb.id);
  });

  route("POST", "/api/termbases/:id/import", (ctx) => {
    requireUser(ctx, "editor");
    const { text, fileName, mode } = ctx.body || {};
    if (mode === "replace" && !hasRole(ctx.identity, "admin")) throw new HttpError(403, "Ersetzen dürfen nur Administratoren.");
    return repo.importTerms(ctx.params.id, text, fileName, mode === "replace" ? "replace" : "merge", actorOf(ctx.identity));
  });

  route("POST", "/api/termbases/:id/test", (ctx) => {
    requireUser(ctx, "viewer");
    return repo.testText(ctx.params.id, (ctx.body || {}).text);
  });

  route("GET", "/api/termbases/:id/categories", (ctx) => {
    requireUser(ctx, "viewer");
    return repo.categories(ctx.params.id);
  });

  // ---------- Begriffe ----------

  route("GET", "/api/termbases/:id/terms", (ctx) => {
    requireUser(ctx, "viewer");
    return repo.listTerms(ctx.params.id, { q: ctx.query.get("q"), status: ctx.query.get("status"), category: ctx.query.get("category") });
  });

  route("POST", "/api/termbases/:id/terms", (ctx) => {
    requireUser(ctx, "editor");
    ctx.status = 201;
    return repo.createTerm(ctx.params.id, ctx.body, actorOf(ctx.identity));
  });

  route("PUT", "/api/terms/:id", (ctx) => {
    requireUser(ctx, "editor");
    return repo.updateTerm(ctx.params.id, ctx.body, actorOf(ctx.identity));
  });

  route("DELETE", "/api/terms/:id", (ctx) => {
    requireUser(ctx, "editor");
    repo.deleteTerm(ctx.params.id, actorOf(ctx.identity));
    return { ok: true };
  });

  /** Vorschlag aus dem Plugin (API-Schlüssel) oder von angemeldeten Benutzern. */
  route("POST", "/api/termbases/:id/proposals", (ctx) => {
    const i = ctx.identity;
    if (!i) throw new HttpError(401, "API-Schlüssel oder Anmeldung erforderlich.");
    if (i.type === "apikey" && !i.canPropose) throw new HttpError(403, "Dieser API-Schlüssel darf keine Vorschläge senden.");
    if (i.type === "user" && ctx.req.headers["x-requested-with"] !== "tp-web") throw new HttpError(403, "Anfrage abgelehnt.");
    const body = ctx.body || {};
    const by = typeof body.proposedBy === "string" && body.proposedBy.trim() ? ` (${body.proposedBy.trim().slice(0, 80)})` : "";
    const comment = typeof body.comment === "string" && body.comment.trim() ? body.comment.trim().slice(0, 1000) : "";
    const note = [body.note, comment ? "Kommentar: " + comment : ""].filter(Boolean).join(" ");
    ctx.status = 201;
    return repo.createTerm(ctx.params.id, Object.assign({}, body, { note, status: "proposed" }), actorOf(i) + by);
  });

  // ---------- Erlaubte Wörter ----------

  route("GET", "/api/termbases/:id/allowed", (ctx) => {
    requireUser(ctx, "viewer");
    return { words: repo.listAllowed(ctx.params.id) };
  });

  route("PUT", "/api/termbases/:id/allowed", (ctx) => {
    requireUser(ctx, "editor");
    return { words: repo.setAllowed(ctx.params.id, (ctx.body || {}).words, actorOf(ctx.identity)) };
  });

  // ---------- Verlauf ----------

  route("GET", "/api/audit", (ctx) => {
    requireUser(ctx, "editor");
    return repo.listAudit({ termbaseId: ctx.query.get("termbase"), limit: ctx.query.get("limit") });
  });

  // ---------- Benutzer ----------

  function validatePassword(pw) {
    if (typeof pw !== "string" || pw.length < 8) throw new HttpError(400, "Das Passwort muss mindestens 8 Zeichen haben.");
  }
  function userOut(u) {
    return { id: u.id, username: u.username, displayName: u.display_name, role: u.role, active: !!u.active, createdAt: u.created_at };
  }
  function checkRole(role) {
    if (!["admin", "editor", "viewer"].includes(role)) throw new HttpError(400, "Ungültige Rolle.");
  }
  function ensureAnotherAdmin(exceptId) {
    const n = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id != ?").get(Number(exceptId)).n;
    if (n === 0) throw new HttpError(400, "Es muss mindestens ein aktiver Administrator bleiben.");
  }

  route("GET", "/api/users", (ctx) => {
    requireUser(ctx, "admin");
    return db.prepare("SELECT * FROM users ORDER BY username").all().map(userOut);
  });

  route("POST", "/api/users", (ctx) => {
    requireUser(ctx, "admin");
    const b = ctx.body || {};
    const username = String(b.username || "").trim();
    if (!/^[\w.@-]{2,60}$/.test(username)) throw new HttpError(400, "Benutzername: 2–60 Zeichen (Buchstaben, Ziffern, . _ - @).");
    checkRole(b.role);
    validatePassword(b.password);
    if (db.prepare("SELECT id FROM users WHERE username = ?").get(username)) throw new HttpError(409, "Benutzername existiert bereits.");
    const info = db
      .prepare("INSERT INTO users (username, display_name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(username, String(b.displayName || "").slice(0, 100), hashPassword(b.password), b.role, new Date().toISOString());
    repo.audit(actorOf(ctx.identity), "user.create", null, null, { username, role: b.role });
    ctx.status = 201;
    return userOut(db.prepare("SELECT * FROM users WHERE id = ?").get(Number(info.lastInsertRowid)));
  });

  route("PUT", "/api/users/:id", (ctx) => {
    requireUser(ctx, "admin");
    const u = db.prepare("SELECT * FROM users WHERE id = ?").get(Number(ctx.params.id));
    if (!u) throw new HttpError(404, "Benutzer nicht gefunden.");
    const b = ctx.body || {};
    const role = b.role !== undefined ? b.role : u.role;
    const active = b.active !== undefined ? !!b.active : !!u.active;
    checkRole(role);
    if (u.role === "admin" && (role !== "admin" || !active)) ensureAnotherAdmin(u.id);
    db.prepare("UPDATE users SET display_name = ?, role = ?, active = ? WHERE id = ?").run(
      b.displayName !== undefined ? String(b.displayName).slice(0, 100) : u.display_name,
      role,
      active ? 1 : 0,
      u.id
    );
    if (b.password) {
      validatePassword(b.password);
      db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(b.password), u.id);
      db.prepare("DELETE FROM sessions WHERE user_id = ?").run(u.id);
    }
    if (!active) db.prepare("DELETE FROM sessions WHERE user_id = ?").run(u.id);
    repo.audit(actorOf(ctx.identity), "user.update", null, null, { username: u.username, role, active, passwordChanged: !!b.password });
    return userOut(db.prepare("SELECT * FROM users WHERE id = ?").get(u.id));
  });

  route("DELETE", "/api/users/:id", (ctx) => {
    requireUser(ctx, "admin");
    const u = db.prepare("SELECT * FROM users WHERE id = ?").get(Number(ctx.params.id));
    if (!u) throw new HttpError(404, "Benutzer nicht gefunden.");
    if (u.id === ctx.identity.id) throw new HttpError(400, "Das eigene Konto kann nicht gelöscht werden.");
    if (u.role === "admin") ensureAnotherAdmin(u.id);
    db.prepare("DELETE FROM users WHERE id = ?").run(u.id);
    repo.audit(actorOf(ctx.identity), "user.delete", null, null, { username: u.username });
    return { ok: true };
  });

  // ---------- API-Schlüssel ----------

  route("GET", "/api/apikeys", (ctx) => {
    requireUser(ctx, "admin");
    return db
      .prepare("SELECT id, name, prefix, can_propose, created_at, last_used_at FROM api_keys ORDER BY id")
      .all()
      .map((k) => ({ id: k.id, name: k.name, prefix: k.prefix, canPropose: !!k.can_propose, createdAt: k.created_at, lastUsedAt: k.last_used_at }));
  });

  route("POST", "/api/apikeys", (ctx) => {
    requireUser(ctx, "admin");
    const b = ctx.body || {};
    const name = String(b.name || "").trim();
    if (!name) throw new HttpError(400, "Name erforderlich.");
    const created = auth.createApiKey(name.slice(0, 100), b.canPropose !== false);
    repo.audit(actorOf(ctx.identity), "apikey.create", null, null, { name });
    ctx.status = 201;
    return { id: created.id, name, key: created.key };
  });

  route("DELETE", "/api/apikeys/:id", (ctx) => {
    requireUser(ctx, "admin");
    const k = db.prepare("SELECT * FROM api_keys WHERE id = ?").get(Number(ctx.params.id));
    if (!k) throw new HttpError(404, "Schlüssel nicht gefunden.");
    db.prepare("DELETE FROM api_keys WHERE id = ?").run(k.id);
    repo.audit(actorOf(ctx.identity), "apikey.delete", null, null, { name: k.name });
    return { ok: true };
  });

  // ---------- Anfragen verarbeiten ----------

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on("data", (c) => {
        size += c.length;
        if (size > MAX_BODY) {
          reject(new HttpError(413, "Anfrage zu groß."));
          req.destroy();
        } else chunks.push(c);
      });
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      req.on("error", reject);
    });
  }

  function corsHeaders(res) {
    // Das Plugin authentifiziert sich per Bearer-Token (keine Cookies) – „*“ ist daher unkritisch.
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, If-None-Match");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Expose-Headers", "ETag");
  }

  function securityHeaders(res) {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "same-origin");
  }

  function serveStatic(req, res, pathname) {
    const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const file = path.join(WEB_DIR, rel);
    if (!file.startsWith(WEB_DIR + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      // Single-Page-App: unbekannte Pfade → index.html
      if (!path.extname(rel)) return serveStatic(req, res, "/");
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Nicht gefunden");
      return;
    }
    res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none'");
    res.writeHead(200, { "Content-Type": (STATIC_TYPES[path.extname(file)] || "application/octet-stream") + "; charset=utf-8", "Cache-Control": "no-cache" });
    fs.createReadStream(file).pipe(res);
  }

  async function handle(req, res) {
    const url = new URL(req.url, "http://localhost");
    securityHeaders(res);
    if (!url.pathname.startsWith("/api/")) {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405).end();
        return;
      }
      serveStatic(req, res, url.pathname);
      return;
    }
    corsHeaders(res);
    if (req.method === "OPTIONS") {
      res.writeHead(204).end();
      return;
    }
    const ctx = { req, method: req.method, query: url.searchParams, params: {}, status: 200, headers: {}, identity: null, body: null };
    ctx.setHeader = (k, v) => (ctx.headers[k] = v);
    try {
      let matched = null;
      let methodMismatch = false;
      for (const r of routes) {
        const m = r.re.exec(url.pathname);
        if (!m) continue;
        if (r.method !== req.method) {
          methodMismatch = true;
          continue;
        }
        matched = r;
        r.keys.forEach((k, i) => (ctx.params[k] = decodeURIComponent(m[i + 1])));
        break;
      }
      if (!matched) throw new HttpError(methodMismatch ? 405 : 404, methodMismatch ? "Methode nicht erlaubt." : "Unbekannter Endpunkt.");
      ctx.identity = auth.identify(req);
      if (req.method === "POST" || req.method === "PUT") {
        const raw = await readBody(req);
        if (raw) {
          const type = String(req.headers["content-type"] || "");
          if (!type.includes("application/json")) throw new HttpError(415, "Bitte JSON senden (Content-Type: application/json).");
          try {
            ctx.body = JSON.parse(raw);
          } catch (e) {
            throw new HttpError(400, "Ungültiges JSON.");
          }
        }
      }
      const result = await matched.handler(ctx);
      Object.entries(ctx.headers).forEach(([k, v]) => res.setHeader(k, v));
      if (ctx.status === 304 || result === null) {
        res.writeHead(ctx.status === 200 ? 204 : ctx.status).end();
      } else if (result && result.raw !== undefined) {
        res.writeHead(ctx.status, { "Content-Type": result.type }).end(result.raw);
      } else {
        res.writeHead(ctx.status, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(result));
      }
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500 && log) log("Fehler: " + (e.stack || e));
      Object.entries(ctx.headers).forEach(([k, v]) => res.setHeader(k, v));
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify({ error: status === 500 ? "Interner Fehler." : e.message }));
    }
  }

  return { handle, auth, repo };
}

module.exports = { createApp };
