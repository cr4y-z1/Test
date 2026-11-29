"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createMockInDesign } = require("../dev/mock-indesign.js");
const { createInDesignAdapter } = require("../plugin/src/indesign/adapter.js");
const { Controller } = require("../plugin/src/controller.js");
const { mergeSettings } = require("../plugin/src/ui/storage.js");

const TERMS = JSON.stringify({
  terms: [
    { preferred: "Steuergerät", forbidden: ["Controller", "Steuereinheit"], compounds: true },
    { preferred: "E-Mail", forbidden: ["Email", "Mail"], caseSensitive: true },
  ],
  allowed: ["InDesign"],
});

/** Gefälschtes LanguageTool: meldet „Tesst“ als Tippfehler und „InDesign“ (soll gefiltert werden). */
function fakeLanguageTool(calls) {
  return async ({ text }) => {
    calls.push(text);
    const out = [];
    for (const [word, repl, cat, type] of [
      ["Tesst", "Test", "TYPOS", "misspelling"],
      ["InDesign", "Indes", "TYPOS", "misspelling"],
      ["einen Fehler", "einem Fehler", "GRAMMAR", "grammar"],
    ]) {
      let i = -1;
      while ((i = text.indexOf(word, i + 1)) >= 0) {
        out.push({ offset: i, length: word.length, message: "Meldung zu " + word, replacements: [repl], ruleId: cat + "_RULE", issueType: type, categoryId: cat });
      }
    }
    return out;
  };
}

function memoryStorage() {
  let settings = null;
  let tb = null;
  let ignored = new Set();
  let cache = null;
  return {
    loadSettings: () => mergeSettings(settings),
    saveSettings: (s) => (settings = JSON.parse(JSON.stringify(s))),
    loadTermBase: async () => tb,
    saveTermBase: async (text, fileName) => (tb = { text, fileName, linked: false }),
    loadBundledSample: async () => ({ text: TERMS, fileName: "test.json" }),
    loadIgnored: async () => new Set(ignored),
    saveIgnored: async (s) => (ignored = new Set(s)),
    loadServerCache: async () => cache,
    saveServerCache: async (text, meta) => (cache = { text, meta }),
  };
}

async function makeController(id, languageToolCheck) {
  const controller = new Controller({ adapter: createInDesignAdapter(id), storage: memoryStorage(), languageToolCheck });
  controller.settings.minRequestIntervalMs = 0;
  controller.throttle.minIntervalMs = 0;
  await controller.init();
  return controller;
}

async function setup() {
  const id = createMockInDesign();
  const doc = id.app.newDocument("Handbuch.indd");
  const story = doc.addStory("Der Con­troller sendet eine Email.\rDas ist ein Tesst mit InDesign.");
  const table = doc.addTable(story, [["Motorsteuereinheit", "ok"]]);
  const footnote = doc.addFootnote(story, "Siehe Mail vom Montag.");
  doc.modified = false;
  const calls = [];
  const controller = await makeController(id, fakeLanguageTool(calls));
  return { id, doc, story, table, footnote, controller, calls };
}

const writes = (id) => id.app.log.filter((l) => l[0] === "write");

test("Dokumentprüfung findet Terminologie und Rechtschreibung in Stories, Tabellen und Fußnoten", async () => {
  const { controller, calls } = await setup();
  await controller.checkDocument();
  const summary = controller.getIssues().map((i) => [i.type, i.original, i.replacements[0]]);
  assert.deepEqual(summary, [
    ["terminology", "Con­troller", "Steuergerät"],
    ["terminology", "Email", "E-Mail"],
    ["spelling", "Tesst", "Test"],
    ["terminology", "Motorsteuereinheit", "Motorsteuergerät"],
    ["terminology", "Mail", "E-Mail"],
  ]);
  assert.ok(!controller.getIssues().some((i) => i.word === "InDesign"), "erlaubtes Wort");
  assert.equal(calls.length, 1, "alle Abschnitte in einer LanguageTool-Anfrage");
  assert.equal(controller.status.state, "idle");
});

test("Prüfen verändert das Dokument nicht – weder manuell noch im Hintergrund", async () => {
  // Die Nachbildung wirft bei jedem Zugriff auf bedingten Text oder Formate einen Fehler.
  const { controller, doc, id } = await setup();
  await controller.tick();
  await controller.checkDocument();
  assert.equal(controller.getIssues().length, 5);
  assert.equal(doc.modified, false);
  assert.deepEqual(writes(id), []);
  assert.deepEqual(id.app.log.filter((l) => l[0] === "doScript"), [], "kein Rückgängig-Schritt durch die Prüfung");
});

test("Plugin-Code enthält keinen bedingten Text und keine Formatierungen", () => {
  const dir = path.join(__dirname, "../plugin/src");
  const files = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : files.push(path.join(d, e.name))));
  walk(dir);
  files.push(path.join(__dirname, "../plugin/main.js"));
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    assert.doesNotMatch(src, /applyConditions|appliedConditions|\.conditions\b|conditionalTextPreferences|textStyleRanges|appliedCharacterStyle|\.underline\b/, f);
  }
});

test("Anzeigen wählt die Fundstelle aus, ohne das Dokument zu ändern", async () => {
  const { controller, id, story, doc } = await setup();
  await controller.checkDocument();
  const issue = controller.getIssues().find((i) => i.word === "Email");
  controller.showIssue(issue.id);
  const sel = id.app.selection[0];
  assert.equal(sel.owner, story);
  assert.equal(sel.contents, "Email");
  assert.equal(controller.currentIssueId, issue.id);
  assert.equal(doc.modified, false);
});

test("Navigation: nächste/vorherige Fundstelle, mit Filter und Umlauf", async () => {
  const { controller, id } = await setup();
  await controller.checkDocument();
  const words = () => id.app.selection[0].contents;
  controller.showRelative(1);
  assert.equal(words(), "Con­troller");
  controller.showRelative(1);
  assert.equal(words(), "Email");
  controller.showRelative(-1);
  assert.equal(words(), "Con­troller");
  controller.showRelative(-1); // Umlauf ans Ende
  assert.equal(words(), "Mail");
  // nur Rechtschreibung
  controller.showRelative(1, (i) => i.type === "spelling");
  assert.equal(words(), "Tesst");
  controller.showRelative(1, (i) => i.type === "spelling");
  assert.equal(words(), "Tesst");
});

test("Ersetzen korrigiert den Text (ein Rückgängig-Schritt) und prüft neu", async () => {
  const { controller, story, id } = await setup();
  await controller.checkDocument();
  const issue = controller.getIssues().find((i) => i.word === "Controller");
  await controller.applyReplacement(issue.id, issue.replacements[0]);
  assert.match(story.contents, /^Der Steuergerät sendet/);
  assert.ok(!controller.getIssues().some((i) => i.word === "Controller"));
  assert.equal(writes(id).length, 1);
  assert.deepEqual(id.app.log.filter((l) => l[0] === "doScript").map((l) => l[1]), ["ENTIRE_SCRIPT"]);
});

test("Ersetzen trifft verschobenen Text, verweigert aber, wenn das Wort nicht mehr da ist", async () => {
  const { controller, story } = await setup();
  await controller.checkDocument();
  const issue = controller.getIssues().find((i) => i.word === "Email");
  story.contents = "Neuer Satz am Anfang. " + story.contents;
  await controller.applyReplacement(issue.id, "E-Mail");
  assert.match(story.contents, /^Neuer Satz am Anfang\. Der Con\u00ADtroller sendet eine E-Mail\./);

  const tesst = controller.getIssues().find((i) => i.word === "Tesst");
  story.contents = story.contents.replace("Tesst", "Test");
  await assert.rejects(() => controller.applyReplacement(tesst.id, "Test"), /nicht mehr im Text/);
});

test("Alle ersetzen", async () => {
  const id = createMockInDesign();
  const doc = id.app.newDocument("x");
  const s1 = doc.addStory("Email hier, Email da.");
  const s2 = doc.addStory("Noch eine Email.");
  const controller = await makeController(id, async () => []);
  await controller.checkDocument();
  await controller.replaceAll(controller.getIssues()[0].id, "E-Mail");
  assert.equal(s1.contents, "E-Mail hier, E-Mail da.");
  assert.equal(s2.contents, "Noch eine E-Mail.");
  assert.equal(controller.getIssues().length, 0);
  assert.equal(id.app.log.filter((l) => l[0] === "doScript").length, 1, "ein einziger Rückgängig-Schritt");
});

test("Ignorieren und „Zum Wörterbuch“", async () => {
  const { controller } = await setup();
  await controller.checkDocument();
  const tesst = controller.getIssues().find((i) => i.word === "Tesst");
  await controller.ignoreAlways(tesst.id);
  assert.ok(!controller.getIssues().some((i) => i.word === "Tesst"));
  await controller.checkDocument();
  assert.ok(!controller.getIssues().some((i) => i.word === "Tesst"), "bleibt nach erneuter Prüfung ignoriert");

  const email = controller.getIssues().find((i) => i.word === "Email");
  controller.ignoreIssue(email.id);
  assert.ok(!controller.getIssues().some((i) => i.word === "Email"));
});

test("Dokumentliste aktuell halten: erst nach manueller Prüfung, nur geänderte Abschnitte, sobald der Text stabil ist", async () => {
  const { controller, story, calls } = await setup();
  await controller.tick(); // ohne manuelle Prüfung passiert nichts
  assert.equal(calls.length, 0);
  assert.equal(controller.hasDocumentResults(), false);
  await controller.checkDocument();
  assert.equal(calls.length, 1);
  assert.equal(controller.getIssues().length, 5);

  await controller.tick(); // nichts geändert
  assert.equal(calls.length, 1);

  story.contents = story.contents.replace("Email", "E-Mail");
  await controller.tick(); // Änderung bemerkt, Benutzer tippt evtl. noch
  assert.equal(calls.length, 1);
  await controller.tick(); // seit letzter Runde unverändert → prüfen
  assert.equal(calls.length, 2);
  assert.ok(!calls[1].includes("Motorsteuereinheit"), "nur die geänderte Story wird geschickt");
  assert.ok(!controller.getIssues().some((i) => i.word === "Email"));
});

test("Änderung während der Prüfung: Abschnitt wird erneut geprüft", async () => {
  const id = createMockInDesign();
  const doc = id.app.newDocument("x");
  const story = doc.addStory("Ein Tesst.");
  let first = true;
  const controller = await makeController(id, async (opts) => {
    if (first) story.contents = "XXXX " + story.contents; // Benutzer tippt, während LanguageTool antwortet
    first = false;
    return fakeLanguageTool([])(opts);
  });
  await controller.checkDocument();
  assert.match(controller.status.message, /erneut geprüft/);
  await controller.tick();
  await controller.tick();
  const tesst = controller.getIssues().find((i) => i.word === "Tesst");
  assert.equal(tesst.offset, "XXXX Ein ".length, "Position stimmt nach Neuprüfung");
});

test("LanguageTool-Fehler: Terminologie wird trotzdem gemeldet", async () => {
  const id = createMockInDesign();
  id.app.newDocument("x").addStory("Eine Email.");
  const controller = await makeController(id, async () => {
    throw new Error("LanguageTool: Anfragelimit erreicht (HTTP 429).");
  });
  await controller.checkDocument();
  assert.equal(controller.getIssues().length, 1);
  assert.equal(controller.status.state, "error");
  assert.match(controller.status.message, /429/);
});

test("Kein Dokument geöffnet", async () => {
  const controller = await makeController(createMockInDesign(), async () => []);
  await controller.checkDocument();
  assert.equal(controller.getIssues().length, 0);
  assert.match(controller.status.message, /Kein Dokument/);
});

// ---------- Live-Modus ----------

test("Live-Modus: prüft den Textrahmen am Cursor sofort auf Terminologie (ohne LanguageTool)", async () => {
  const { controller, id, story, calls } = await setup();
  id.app.setCursor(story, 5);
  await controller._liveTick(false);
  const live = controller.getLive();
  assert.equal(live.unitKey, "s" + story.id);
  assert.deepEqual(live.visibleIssues.map((i) => i.word), ["Controller", "Email"]);
  assert.equal(calls.length, 0, "Live-Modus ruft LanguageTool nicht auf");
  // Cursor steht im Wort „Con-troller“ → Treffer am Cursor
  assert.equal(live.atCursor.kind, "issue");
  assert.equal(live.atCursor.issue.word, "Controller");
  // Absatz-Markierung: beide Treffer im ersten Absatz
  assert.ok(live.visibleIssues.every((i) => i.inParagraph));

  // Tippen: neuer verbotener Begriff erscheint sofort
  story.contents = story.contents + " Die Steuereinheit.";
  await controller._liveTick(false);
  assert.ok(controller.getLive().visibleIssues.some((i) => i.word === "Steuereinheit"));
});

test("Live-Modus: bevorzugter Begriff am Cursor wird erkannt, Tabellenzelle als eigener Rahmen", async () => {
  const id = createMockInDesign();
  const doc = id.app.newDocument("x");
  const story = doc.addStory("Das Steuergerät ist eingebaut.");
  const table = doc.addTable(story, [["Motorsteuereinheit"]]);
  const controller = await makeController(id, async () => []);
  id.app.setCursor(story, 7);
  await controller._liveTick(false);
  assert.equal(controller.getLive().atCursor.kind, "preferred");
  assert.equal(controller.getLive().atCursor.entry.preferred, "Steuergerät");

  id.app.setCursor(table.cellList[0], 3);
  await controller._liveTick(false);
  assert.match(controller.getLive().label, /Tabelle .* Zelle 0:0/);
  assert.equal(controller.getLive().visibleIssues[0].replacements[0], "Motorsteuergerät");
});

test("Live-Modus: ohne Textcursor leer, Ersetzen aus der Live-Liste", async () => {
  const { controller, id, story } = await setup();
  id.app.selection = [];
  await controller._liveTick(false);
  assert.equal(controller.getLive().unitKey, null);

  id.app.setCursor(story, 0);
  await controller._liveTick(false);
  const email = controller.getLive().visibleIssues.find((i) => i.word === "Email");
  await controller.applyReplacement(email.id, "E-Mail");
  assert.match(story.contents, /eine E-Mail\./);
  assert.ok(!controller.getLive().visibleIssues.some((i) => i.word === "Email"));
});

test("Sprung zur Fundstelle aktiviert das Textwerkzeug und findet verschobenen Text", async () => {
  const { controller, id, story } = await setup();
  await controller.checkDocument();
  const issue = controller.getIssues().find((i) => i.word === "Email");
  story.contents = "Eingefügt. " + story.contents;
  controller.showIssue(issue.id);
  assert.equal(id.app.toolBoxTools.currentTool, "TYPE_TOOL");
  assert.deepEqual(id.app.log.filter((l) => l[0] === "tool").pop(), ["tool", "TYPE_TOOL"], "Werkzeug vor der Auswahl gewechselt");
  assert.equal(id.app.selection[0].contents, "Email");
  assert.equal(id.app.selection[0].start, story.contents.indexOf("Email"));
});

test("Sprung zu bereits korrigiertem Treffer meldet das verständlich", async () => {
  const { controller, story } = await setup();
  await controller.checkDocument();
  const issue = controller.getIssues().find((i) => i.word === "Email");
  story.contents = story.contents.replace("Email", "E-Mail");
  controller.showIssue(issue.id);
  assert.equal(controller.status.state, "error");
  assert.match(controller.status.message, /bereits korrigiert/);
});

// ---------- Suche ----------

test("Suche in der Termliste: unabhängig von Umlauten, beste Treffer zuerst", async () => {
  const { controller } = await setup();
  assert.deepEqual(controller.searchTerms("steuergerat").map((e) => e.preferred), ["Steuergerät"]);
  assert.deepEqual(controller.searchTerms("contr").map((e) => e.preferred), ["Steuergerät"]);
  assert.deepEqual(controller.searchTerms("mail").map((e) => e.preferred), ["E-Mail"]);
  assert.equal(controller.searchTerms("").length, 2);
  assert.equal(controller.searchTerms("xyz").length, 0);
});

test("Suche: Vorkommen im Dokument finden, anspringen und ersetzen; Begriff einfügen", async () => {
  const { controller, id, story, table } = await setup();
  const entry = controller.searchTerms("Steuergerät")[0];
  const hits = await controller.findTermInDocument(entry.id);
  assert.deepEqual(hits.map((h) => h.word), ["Controller", "Motorsteuereinheit"]);
  controller.showIssue(hits[1].id);
  assert.equal(id.app.selection[0].owner, table.cellList[0]);
  await controller.applyReplacement(hits[1].id, hits[1].replacements[0]);
  assert.equal(table.cellList[0].contents, "Motorsteuergerät");
  assert.equal(controller.searchHits.issues.length, 1);

  id.app.setCursor(story, 4);
  await controller.insertTerm("neue ");
  assert.match(story.contents, /^Der neue Con/);
});

// ---------- Zentrale Datenbank ----------

function fakeTermServer(state) {
  return () => ({
    listTermbases: async () => [{ id: 7, name: "Zentral", language: "de-DE", revision: state.revision }],
    getRevision: async () => {
      if (state.offline) throw new Error("Terminologie-Server nicht erreichbar: offline");
      state.revisionCalls++;
      return state.revision;
    },
    exportTermbase: async () => {
      state.exportCalls++;
      return { name: "Zentral", language: "de-DE", termbaseId: 7, revision: state.revision, allowed: [], terms: state.terms };
    },
    propose: async (tbId, p) => {
      state.proposals.push({ tbId, p });
      return Object.assign({ id: 99, status: "proposed" }, p);
    },
  });
}

test("Zentrale Datenbank: lädt bei neuer Revision, nutzt sonst den Stand, offline den Zwischenspeicher", async () => {
  const id = createMockInDesign();
  const doc = id.app.newDocument("x");
  const story = doc.addStory("Bitte den Monitor einschalten und die Email lesen.");
  const state = { revision: 3, terms: [{ id: 1, preferred: "Bildschirm", forbidden: ["Monitor"] }], revisionCalls: 0, exportCalls: 0, proposals: [], offline: false };
  const storage = memoryStorage();
  storage.saveSettings(Object.assign(storage.loadSettings(), { termSource: "server", termServerUrl: "http://srv", termApiKey: "k", termbaseId: 7 }));
  const make = async () => {
    const c = new Controller({ adapter: createInDesignAdapter(id), storage, languageToolCheck: async () => [], termServerFactory: fakeTermServer(state) });
    await c.init();
    return c;
  };
  const c1 = await make();
  assert.equal(c1.termBaseInfo.source, "server");
  assert.equal(c1.termBaseInfo.revision, 3);
  assert.equal(state.exportCalls, 1);
  id.app.setCursor(story, 0);
  await c1._liveTick(false);
  assert.deepEqual(c1.getLive().visibleIssues.map((i) => i.word), ["Monitor"]);

  // gleiche Revision → kein erneuter Download
  await c1.syncTermBase();
  assert.equal(state.exportCalls, 1);

  // neue Revision in der Weboberfläche → Plugin lädt neu, Live-Liste aktualisiert sich
  state.revision = 4;
  state.terms = state.terms.concat([{ id: 2, preferred: "E-Mail", forbidden: ["Email"] }]);
  assert.equal(await c1.syncTermBase(), true);
  assert.equal(state.exportCalls, 2);
  await c1._liveTick(false);
  assert.deepEqual(c1.getLive().visibleIssues.map((i) => i.word), ["Monitor", "Email"]);

  // Neustart ohne Netz: zwischengespeicherte Liste wird verwendet
  state.offline = true;
  const c2 = await make();
  assert.equal(c2.termBaseInfo.entries, 2);
  assert.equal(c2.termBaseInfo.revision, 4);
  assert.match(c2.termBaseInfo.serverError, /nicht erreichbar/);
});

test("Zentrale Datenbank: neue Termliste aktualisiert Terminologie-Treffer ohne neue LanguageTool-Anfrage", async () => {
  const id = createMockInDesign();
  const doc = id.app.newDocument("x");
  doc.addStory("Ein Tesst mit Monitor.");
  const state = { revision: 1, terms: [], revisionCalls: 0, exportCalls: 0, proposals: [], offline: false };
  const storage = memoryStorage();
  storage.saveSettings(Object.assign(storage.loadSettings(), { termSource: "server", termServerUrl: "http://srv", termbaseId: 7, minRequestIntervalMs: 0 }));
  const calls = [];
  const c = new Controller({ adapter: createInDesignAdapter(id), storage, languageToolCheck: fakeLanguageTool(calls), termServerFactory: fakeTermServer(state) });
  await c.init();
  await c.checkDocument();
  assert.deepEqual(c.getIssues().map((i) => i.word), ["Tesst"]);
  state.revision = 2;
  state.terms = [{ id: 1, preferred: "Bildschirm", forbidden: ["Monitor"] }];
  await c.syncTermBase();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(c.getIssues().map((i) => i.word), ["Tesst", "Monitor"]);
  assert.equal(calls.length, 1, "kein zweiter LanguageTool-Aufruf");
});

test("Begriff vorschlagen", async () => {
  const id = createMockInDesign();
  id.app.newDocument("x").addStory("Text");
  const state = { revision: 1, terms: [], revisionCalls: 0, exportCalls: 0, proposals: [], offline: false };
  const storage = memoryStorage();
  storage.saveSettings(Object.assign(storage.loadSettings(), { termSource: "server", termServerUrl: "http://srv", termbaseId: 7, proposerName: "Anna" }));
  const c = new Controller({ adapter: createInDesignAdapter(id), storage, languageToolCheck: async () => [], termServerFactory: fakeTermServer(state) });
  await c.init();
  await c.proposeTerm({ preferred: "Netzteil", forbidden: "Ladegerät, Adapter", comment: "häufig" });
  assert.deepEqual(state.proposals[0], { tbId: 7, p: { preferred: "Netzteil", forbidden: ["Ladegerät", "Adapter"], comment: "häufig", proposedBy: "Anna" } });
  await assert.rejects(() => c.proposeTerm({ preferred: "", forbidden: "" }), /angeben/);
});
