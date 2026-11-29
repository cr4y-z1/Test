"use strict";

/** Plugin ↔ echter Terminologie-Server (In-Memory-Datenbank). */

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { openDatabase } = require("../server/src/db.js");
const { createApp } = require("../server/src/app.js");
const { createTermServerClient } = require("../plugin/src/core/termServer.js");
const { createMockInDesign } = require("../dev/mock-indesign.js");
const { createInDesignAdapter } = require("../plugin/src/indesign/adapter.js");
const { Controller } = require("../plugin/src/controller.js");
const { mergeSettings } = require("../plugin/src/ui/storage.js");

async function startServer() {
  const db = openDatabase(":memory:");
  const app = createApp({ db, config: { adminPassword: "x", publicRead: false }, log: () => {} });
  app.auth.ensureAdmin();
  const server = http.createServer((req, res) => app.handle(req, res));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { server, app, url: `http://127.0.0.1:${server.address().port}` };
}

function memoryStorage(settings) {
  let s = mergeSettings(settings);
  let cache = null;
  return {
    loadSettings: () => s,
    saveSettings: (n) => (s = n),
    loadTermBase: async () => null,
    saveTermBase: async () => {},
    loadBundledSample: async () => null,
    loadIgnored: async () => new Set(),
    saveIgnored: async () => {},
    loadServerCache: async () => cache,
    saveServerCache: async (text, meta) => (cache = { text, meta }),
  };
}

test("Plugin lädt Termliste vom Server, erkennt Änderungen und sendet Vorschläge", async (t) => {
  const { server, app, url } = await startServer();
  t.after(() => server.close());
  const tb = app.repo.createTermbase({ name: "Handbuch" }, "test");
  app.repo.createTerm(tb.id, { preferred: "Steuergerät", forbidden: ["Controller"], compounds: true }, "test");
  const { key } = app.auth.createApiKey("Plugin", true);

  // Client direkt
  const bad = createTermServerClient({ url, apiKey: "falsch" });
  await assert.rejects(() => bad.listTermbases(), /API-Schlüssel/);
  const client = createTermServerClient({ url, apiKey: key });
  assert.deepEqual((await client.listTermbases()).map((x) => x.name), ["Handbuch"]);
  const rev = await client.getRevision(tb.id);

  // Plugin-Steuerung
  const id = createMockInDesign();
  const doc = id.app.newDocument("Handbuch.indd");
  const story = doc.addStory("Der Controller und der Monitor.");
  const controller = new Controller({
    adapter: createInDesignAdapter(id),
    storage: memoryStorage({ termSource: "server", termServerUrl: url, termApiKey: key, termbaseId: tb.id, proposerName: "Anna" }),
    languageToolCheck: async () => [],
  });
  await controller.init();
  assert.equal(controller.termBaseInfo.revision, rev);
  id.app.setCursor(story, 0);
  await controller._liveTick(false);
  assert.deepEqual(controller.getLive().visibleIssues.map((i) => i.word), ["Controller"]);

  // Redaktion ergänzt einen Begriff in der Weboberfläche
  app.repo.createTerm(tb.id, { preferred: "Bildschirm", forbidden: ["Monitor"] }, "admin");
  assert.equal(await controller.syncTermBase(), true);
  await controller._liveTick(false);
  assert.deepEqual(controller.getLive().visibleIssues.map((i) => i.word), ["Controller", "Monitor"]);

  // Vorschlag aus dem Plugin landet als „vorgeschlagen“ in der Datenbank – nicht im Export
  await controller.proposeTerm({ preferred: "Netzteil", forbidden: "Ladegerät", comment: "Kapitel 3" });
  const proposed = app.repo.listTerms(tb.id, { status: "proposed" });
  assert.equal(proposed.length, 1);
  assert.equal(proposed[0].createdBy, "API: Plugin (Anna)");
  assert.equal(app.repo.exportTermbase(tb.id).terms.length, 2);

  // Nicht erreichbarer Server: verständliche Meldung, Termliste bleibt aktiv
  controller.updateSettings({ termServerUrl: "http://127.0.0.1:1" });
  await controller.syncTermBase({ quiet: true });
  assert.match(controller.termBaseInfo.serverError, /nicht erreichbar/);
  assert.equal(controller.termBaseInfo.entries, 2);
});
