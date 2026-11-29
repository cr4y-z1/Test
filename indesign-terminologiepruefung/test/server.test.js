"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { openDatabase } = require("../server/src/db.js");
const { createApp } = require("../server/src/app.js");

async function startServer(configOverrides) {
  const db = openDatabase(":memory:");
  const config = Object.assign({ adminPassword: "geheim123", publicRead: false, cookieSecure: false }, configOverrides || {});
  const app = createApp({ db, config, log: () => {} });
  app.auth.ensureAdmin();
  const server = http.createServer((req, res) => app.handle(req, res));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base, app, db };
}

/** Kleiner Client, der sich wie die Weboberfläche verhält (Cookie + X-Requested-With). */
function client(base) {
  let cookie = "";
  async function call(method, path, body, extraHeaders) {
    const headers = Object.assign({ "X-Requested-With": "tp-web" }, extraHeaders || {});
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(base + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (e) {
      data = text;
    }
    return { status: res.status, data, headers: res.headers };
  }
  return {
    call,
    login: (u, p) => call("POST", "/api/login", { username: u, password: p }),
    get: (p) => call("GET", p),
    post: (p, b) => call("POST", p, b),
    put: (p, b) => call("PUT", p, b),
    del: (p) => call("DELETE", p),
  };
}

test("Anmeldung, Sitzung und Abmeldung", async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  const c = client(base);
  assert.equal((await c.get("/api/me")).status, 401);
  assert.equal((await c.login("admin", "falsch")).status, 401);
  const ok = await c.login("admin", "geheim123");
  assert.equal(ok.status, 200);
  assert.equal(ok.data.role, "admin");
  assert.equal((await c.get("/api/me")).data.username, "admin");
  await c.post("/api/logout");
  assert.equal((await c.get("/api/me")).status, 401);
});

test("Termliste und Begriffe verwalten, Revision steigt bei jeder Änderung", async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  const c = client(base);
  await c.login("admin", "geheim123");
  const tb = (await c.post("/api/termbases", { name: "Handbuch", language: "de-DE" })).data;
  assert.equal(tb.revision, 1);

  const created = await c.post(`/api/termbases/${tb.id}/terms`, { preferred: "Steuergerät", forbidden: ["Controller", "Steuereinheit"], compounds: true, category: "Hardware" });
  assert.equal(created.status, 201);
  assert.deepEqual(created.data.forbidden, ["Controller", "Steuereinheit"]);
  assert.equal(created.data.createdBy, "admin");

  const rev1 = (await c.get(`/api/termbases/${tb.id}/revision`)).data.revision;
  const upd = await c.put(`/api/terms/${created.data.id}`, { note: "Einheitlich verwenden." });
  assert.equal(upd.data.note, "Einheitlich verwenden.");
  assert.deepEqual(upd.data.forbidden, ["Controller", "Steuereinheit"], "nicht übergebene Felder bleiben erhalten");
  const rev2 = (await c.get(`/api/termbases/${tb.id}/revision`)).data.revision;
  assert.ok(rev2 > rev1);

  // Suche unabhängig von Umlauten und Groß-/Kleinschreibung
  assert.equal((await c.get(`/api/termbases/${tb.id}/terms?q=steuergerat`)).data.length, 1);
  assert.equal((await c.get(`/api/termbases/${tb.id}/terms?q=CONTROLLER`)).data.length, 1);
  assert.equal((await c.get(`/api/termbases/${tb.id}/terms?q=xyz`)).data.length, 0);

  // Verlauf
  const audit = (await c.get(`/api/audit?termbase=${tb.id}`)).data;
  assert.deepEqual(audit.map((a) => a.action).slice(0, 3), ["term.update", "term.create", "termbase.create"]);

  assert.equal((await c.del(`/api/terms/${created.data.id}`)).status, 200);
  assert.equal((await c.get(`/api/termbases/${tb.id}/terms`)).data.length, 0);
});

test("Ungültige Begriffe werden abgelehnt", async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  const c = client(base);
  await c.login("admin", "geheim123");
  const tb = (await c.post("/api/termbases", { name: "X" })).data;
  const empty = await c.post(`/api/termbases/${tb.id}/terms`, { preferred: "", forbidden: [] });
  assert.equal(empty.status, 400);
  const badRegex = await c.post(`/api/termbases/${tb.id}/terms`, { forbidden: [{ regex: "(" }] });
  assert.equal(badRegex.status, 400);
  assert.match(badRegex.data.error, /regulärer Ausdruck/);
  const dup = await c.post("/api/termbases", { name: "x" });
  assert.equal(dup.status, 409);
});

test("Plugin-Zugriff: API-Schlüssel, Export mit ETag, Vorschläge", async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  const c = client(base);
  await c.login("admin", "geheim123");
  const tb = (await c.post("/api/termbases", { name: "Handbuch" })).data;
  await c.post(`/api/termbases/${tb.id}/terms`, { preferred: "E-Mail", forbidden: ["Email"], caseSensitive: true });
  await c.post(`/api/termbases/${tb.id}/terms`, { preferred: "Entwurf", forbidden: ["Draft"], status: "proposed" });
  await c.put(`/api/termbases/${tb.id}/allowed`, { words: ["InDesign", "UXP", "InDesign"] });

  // ohne Schlüssel kein Zugriff
  assert.equal((await fetch(`${base}/api/termbases/${tb.id}/export`)).status, 401);

  const key = (await c.post("/api/apikeys", { name: "InDesign-Plugin" })).data.key;
  assert.match(key, /^tpk_/);
  const auth = { Authorization: "Bearer " + key };

  const list = await fetch(`${base}/api/termbases`, { headers: auth });
  assert.equal(list.status, 200);
  assert.equal(list.headers.get("access-control-allow-origin"), "*");

  const res = await fetch(`${base}/api/termbases/${tb.id}/export`, { headers: auth });
  const data = await res.json();
  assert.equal(data.terms.length, 1, "nur freigegebene Begriffe");
  assert.deepEqual(data.terms[0], { id: data.terms[0].id, preferred: "E-Mail", forbidden: ["Email"], caseSensitive: true });
  assert.deepEqual(data.allowed, ["InDesign", "UXP"]);
  const etag = res.headers.get("etag");
  const again = await fetch(`${base}/api/termbases/${tb.id}/export`, { headers: Object.assign({ "If-None-Match": etag }, auth) });
  assert.equal(again.status, 304);

  // Vorschlag aus dem Plugin
  const prop = await fetch(`${base}/api/termbases/${tb.id}/proposals`, {
    method: "POST",
    headers: Object.assign({ "Content-Type": "application/json" }, auth),
    body: JSON.stringify({ preferred: "Schaltfläche", forbidden: ["Button"], proposedBy: "Anna", comment: "Kommt oft vor" }),
  });
  assert.equal(prop.status, 201);
  const p = await prop.json();
  assert.equal(p.status, "proposed");
  assert.equal(p.createdBy, "API: InDesign-Plugin (Anna)");
  assert.match(p.note, /Kommentar: Kommt oft vor/);

  // Schreibzugriff mit API-Schlüssel ist nicht erlaubt
  const write = await fetch(`${base}/api/termbases/${tb.id}/terms`, { method: "POST", headers: Object.assign({ "Content-Type": "application/json", "X-Requested-With": "tp-web" }, auth), body: "{}" });
  assert.equal(write.status, 401);

  // Freigabe in der Weboberfläche → erscheint im Export, ETag ändert sich
  await c.put(`/api/terms/${p.id}`, { status: "approved" });
  const res2 = await fetch(`${base}/api/termbases/${tb.id}/export`, { headers: Object.assign({ "If-None-Match": etag }, auth) });
  assert.equal(res2.status, 200);
  assert.equal((await res2.json()).terms.length, 2);

  // Schlüssel widerrufen
  const keys = (await c.get("/api/apikeys")).data;
  await c.del(`/api/apikeys/${keys[0].id}`);
  assert.equal((await fetch(`${base}/api/termbases`, { headers: auth })).status, 401);
});

test("PUBLIC_READ erlaubt Lesen ohne Schlüssel, aber kein Schreiben", async (t) => {
  const { server, base, app } = await startServer({ publicRead: true });
  t.after(() => server.close());
  const tb = app.repo.createTermbase({ name: "Offen" }, "test");
  assert.equal((await fetch(`${base}/api/termbases/${tb.id}/export`)).status, 200);
  assert.equal((await fetch(`${base}/api/termbases/${tb.id}/proposals`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 401);
});

test("Rollen: Leser darf nicht schreiben, Redakteur keine Benutzer verwalten", async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  const admin = client(base);
  await admin.login("admin", "geheim123");
  const tb = (await admin.post("/api/termbases", { name: "Handbuch" })).data;
  assert.equal((await admin.post("/api/users", { username: "leser", password: "passwort1", role: "viewer" })).status, 201);
  assert.equal((await admin.post("/api/users", { username: "red", password: "passwort1", role: "editor" })).status, 201);
  assert.equal((await admin.post("/api/users", { username: "kurz", password: "123", role: "viewer" })).status, 400);

  const leser = client(base);
  await leser.login("leser", "passwort1");
  assert.equal((await leser.get(`/api/termbases/${tb.id}/terms`)).status, 200);
  assert.equal((await leser.post(`/api/termbases/${tb.id}/terms`, { preferred: "A", forbidden: ["B"] })).status, 403);

  const red = client(base);
  await red.login("red", "passwort1");
  assert.equal((await red.post(`/api/termbases/${tb.id}/terms`, { preferred: "A", forbidden: ["B"] })).status, 201);
  assert.equal((await red.get("/api/users")).status, 403);
  assert.equal((await red.post(`/api/termbases/${tb.id}/import`, { text: "a;b", fileName: "x.csv", mode: "replace" })).status, 403);

  // letzter Admin kann sich nicht entmachten
  const users = (await admin.get("/api/users")).data;
  const me = users.find((u) => u.username === "admin");
  assert.equal((await admin.put(`/api/users/${me.id}`, { role: "editor" })).status, 400);

  // Deaktivierter Benutzer verliert sofort den Zugang
  const redUser = users.find((u) => u.username === "red");
  await admin.put(`/api/users/${redUser.id}`, { active: false });
  assert.equal((await red.get("/api/me")).status, 401);
});

test("CSRF-Schutz: Änderungen ohne X-Requested-With werden abgelehnt", async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  const c = client(base);
  await c.login("admin", "geheim123");
  const r = await c.call("POST", "/api/termbases", { name: "X" }, { "X-Requested-With": "" });
  assert.equal(r.status, 403);
});

test("Import (CSV und JSON), Zusammenführen und CSV-Export", async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  const c = client(base);
  await c.login("admin", "geheim123");
  const tb = (await c.post("/api/termbases", { name: "Import" })).data;
  const csv = "bevorzugt;verboten;hinweis;kompositum\nSteuergerät;Steuereinheit|Controller;Einheitlich;ja\nInDesign;;;\n;Füllwort;;\n";
  const r1 = (await c.post(`/api/termbases/${tb.id}/import`, { text: csv, fileName: "liste.csv", mode: "merge" })).data;
  assert.deepEqual([r1.added, r1.updated, r1.allowedAdded], [2, 0, 1]);

  const json = JSON.stringify({ terms: [{ preferred: "Steuergerät", forbidden: ["ECU"] }, { preferred: "E-Mail", forbidden: ["Email"] }, { forbidden: [{ regex: "(" }] }] });
  const r2 = (await c.post(`/api/termbases/${tb.id}/import`, { text: json, fileName: "liste.json", mode: "merge" })).data;
  assert.deepEqual([r2.added, r2.updated], [1, 1]);
  assert.equal(r2.warnings.length, 1);
  const terms = (await c.get(`/api/termbases/${tb.id}/terms`)).data;
  assert.deepEqual(terms.find((t) => t.preferred === "Steuergerät").forbidden, ["ECU"]);

  const res = await c.get(`/api/termbases/${tb.id}/export?format=csv`);
  assert.match(res.headers.get("content-type"), /text\/csv/);
  assert.match(res.data, /Steuergerät;ECU/);
  assert.match(res.data, /InDesign;/);
});

test("Testfeld prüft Text gegen die Termliste", async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  const c = client(base);
  await c.login("admin", "geheim123");
  const tb = (await c.post("/api/termbases", { name: "T" })).data;
  await c.post(`/api/termbases/${tb.id}/terms`, { preferred: "Steuergerät", forbidden: ["Steuereinheit"], compounds: true });
  const hits = (await c.post(`/api/termbases/${tb.id}/test`, { text: "Die Motorsteuereinheit ist defekt." })).data;
  assert.deepEqual(hits.map((h) => [h.matched, h.replacement]), [["Motorsteuereinheit", "Motorsteuergerät"]]);
});

test("Weboberfläche wird ausgeliefert, Pfade außerhalb sind gesperrt", async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  const res = await fetch(base + "/");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-security-policy"), /default-src 'self'/);
  assert.match(await res.text(), /Terminologie/);
  const evil = await fetch(base + "/..%2f..%2fsrc%2fdb.js");
  assert.notEqual(evil.status, 200);
  assert.equal((await fetch(base + "/api/unbekannt")).status, 404);
});
