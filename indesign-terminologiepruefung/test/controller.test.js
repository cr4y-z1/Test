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
  return {
    loadSettings: () => mergeSettings(settings),
    saveSettings: (s) => (settings = JSON.parse(JSON.stringify(s))),
    loadTermBase: async () => tb,
    saveTermBase: async (text, fileName) => (tb = { text, fileName, linked: false }),
    loadBundledSample: async () => ({ text: TERMS, fileName: "test.json" }),
    loadIgnored: async () => new Set(ignored),
    saveIgnored: async (s) => (ignored = new Set(s)),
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

test("Ersetzen verweigert, wenn sich der Text inzwischen geändert hat", async () => {
  const { controller, story } = await setup();
  await controller.checkDocument();
  const issue = controller.getIssues().find((i) => i.word === "Email");
  story.contents = "Neuer Text ohne Fehler am Anfang. " + story.contents;
  await assert.rejects(() => controller.applyReplacement(issue.id, "E-Mail"), /geändert/);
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

test("Hintergrundprüfung: prüft nur geänderte Abschnitte, sobald der Text stabil ist", async () => {
  const { controller, story, calls } = await setup();
  await controller.tick(); // Erstprüfung des Dokuments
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
