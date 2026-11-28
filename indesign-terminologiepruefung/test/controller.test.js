"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createMockInDesign } = require("../dev/mock-indesign.js");
const { createInDesignAdapter } = require("../plugin/src/indesign/adapter.js");
const { Controller } = require("../plugin/src/controller.js");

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
        out.push({
          offset: i,
          length: word.length,
          message: "Meldung zu " + word,
          replacements: [repl],
          ruleId: cat + "_RULE",
          issueType: type,
          categoryId: cat,
        });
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
    loadSettings: () => require("../plugin/src/ui/storage.js").mergeSettings(settings),
    saveSettings: (s) => (settings = JSON.parse(JSON.stringify(s))),
    loadTermBase: async () => tb,
    saveTermBase: async (text, fileName) => (tb = { text, fileName, linked: false }),
    loadBundledSample: async () => ({ text: TERMS, fileName: "test.json" }),
    loadIgnored: async () => new Set(ignored),
    saveIgnored: async (s) => (ignored = new Set(s)),
  };
}

async function setup() {
  const id = createMockInDesign();
  const doc = id.app.newDocument("Handbuch.indd");
  const story = doc.addStory("Der Con­troller sendet eine Email.\rDas ist ein Tesst mit InDesign.");
  const table = doc.addTable(story, [["Motorsteuereinheit", "ok"]]);
  const footnote = doc.addFootnote(story, "Siehe Mail vom Montag.");
  const calls = [];
  const controller = new Controller({
    adapter: createInDesignAdapter(id),
    storage: memoryStorage(),
    languageToolCheck: fakeLanguageTool(calls),
  });
  controller.settings.minRequestIntervalMs = 0;
  controller.throttle.minIntervalMs = 0;
  await controller.init();
  return { id, doc, story, table, footnote, controller, calls };
}

test("Dokumentprüfung findet Terminologie und Rechtschreibung in Stories, Tabellen und Fußnoten", async () => {
  const { controller, calls } = await setup();
  await controller.checkDocument();
  const issues = controller.getIssues();
  const summary = issues.map((i) => [i.type, i.original, i.replacements[0]]);
  assert.deepEqual(summary, [
    ["terminology", "Con­troller", "Steuergerät"],
    ["terminology", "Email", "E-Mail"],
    ["spelling", "Tesst", "Test"],
    ["terminology", "Motorsteuereinheit", "Motorsteuergerät"],
    ["terminology", "Mail", "E-Mail"],
  ]);
  // „InDesign“ ist ein erlaubtes Wort → kein Rechtschreibfehler
  assert.ok(!issues.some((i) => i.word === "InDesign"));
  // Alle Abschnitte in einer einzigen LanguageTool-Anfrage gebündelt
  assert.equal(calls.length, 1);
  assert.equal(controller.status.state, "idle");
});

test("Fundstellen werden als bedingter Text markiert und lassen sich entfernen", async () => {
  const { controller, doc, story, table } = await setup();
  await controller.checkDocument();
  const marks = story.markedRanges();
  assert.deepEqual(
    marks.map((m) => [m.text, m.conditions[0]]),
    [
      ["Con­troller", "TP Terminologie"],
      ["Email", "TP Terminologie"],
      ["Tesst", "TP Rechtschreibung"],
    ]
  );
  assert.equal(table.cellList[0].markedRanges()[0].text, "Motorsteuereinheit");
  assert.equal(doc.conditionalTextPreferences.showConditionIndicators, "SHOW_INDICATORS");
  assert.equal(doc.conditionList.length, 5);

  controller.removeMarkers();
  assert.equal(story.markedRanges().length, 0);
  assert.equal(doc.conditionList.length, 0);
  assert.equal(controller.settings.markInDocument, false);
  assert.equal(controller.getIssues().length, 5, "Hinweise bleiben im Panel");
});

test("Ersetzen korrigiert den Text, prüft neu und aktualisiert die Markierungen", async () => {
  const { controller, story } = await setup();
  await controller.checkDocument();
  const issue = controller.getIssues().find((i) => i.word === "Controller");
  await controller.applyReplacement(issue.id, issue.replacements[0]);
  assert.match(story.contents, /^Der Steuergerät sendet/);
  assert.ok(!controller.getIssues().some((i) => i.word === "Controller"));
  assert.ok(!story.markedRanges().some((m) => m.text.includes("Steuergerät")));
  assert.equal(story.markedRanges().length, 2);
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
  const controller = new Controller({ adapter: createInDesignAdapter(id), storage: memoryStorage(), languageToolCheck: async () => [] });
  await controller.init();
  await controller.checkDocument();
  const issue = controller.getIssues()[0];
  await controller.replaceAll(issue.id, "E-Mail");
  assert.equal(s1.contents, "E-Mail hier, E-Mail da.");
  assert.equal(s2.contents, "Noch eine E-Mail.");
  assert.equal(controller.getIssues().length, 0);
});

test("Ignorieren und „Zum Wörterbuch“", async () => {
  const { controller, story } = await setup();
  await controller.checkDocument();
  const tesst = controller.getIssues().find((i) => i.word === "Tesst");
  await controller.ignoreAlways(tesst.id);
  assert.ok(!controller.getIssues().some((i) => i.word === "Tesst"));
  assert.ok(!story.markedRanges().some((m) => m.text === "Tesst"));
  // bleibt auch nach erneuter Prüfung ignoriert
  await controller.checkDocument();
  assert.ok(!controller.getIssues().some((i) => i.word === "Tesst"));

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
  await controller.tick(); // Änderung bemerkt, aber Benutzer tippt evtl. noch
  assert.equal(calls.length, 1);
  await controller.tick(); // unverändert seit letzter Runde → prüfen
  assert.equal(calls.length, 2);
  assert.ok(!calls[1].includes("Motorsteuereinheit"), "nur die geänderte Story wird geschickt");
  assert.ok(!controller.getIssues().some((i) => i.word === "Email"));
});

test("Hintergrund-Markierungen nutzen AUTO_UNDO, manuelle Aktionen einen eigenen Schritt", async () => {
  const { controller, id } = await setup();
  await controller.tick();
  assert.deepEqual(id.app.log.filter((l) => l[0] === "doScript").pop(), ["doScript", "AUTO_UNDO", "Terminologieprüfung"]);
  await controller.checkDocument();
  assert.deepEqual(id.app.log.filter((l) => l[0] === "doScript").pop(), ["doScript", "ENTIRE_SCRIPT", "Terminologieprüfung"]);
});

test("Änderung während der Prüfung: keine Markierung an falscher Stelle", async () => {
  const id = createMockInDesign();
  const doc = id.app.newDocument("x");
  const story = doc.addStory("Ein Tesst.");
  const controller = new Controller({
    adapter: createInDesignAdapter(id),
    storage: memoryStorage(),
    languageToolCheck: async (opts) => {
      story.contents = "XXXX " + story.contents; // Benutzer tippt, während LanguageTool antwortet
      return fakeLanguageTool([])(opts);
    },
  });
  await controller.init();
  await controller.checkDocument();
  assert.equal(story.markedRanges().length, 0);
  assert.match(controller.status.message, /erneut geprüft/);
});

test("LanguageTool-Fehler: Terminologie wird trotzdem gemeldet", async () => {
  const id = createMockInDesign();
  const doc = id.app.newDocument("x");
  doc.addStory("Eine Email.");
  const controller = new Controller({
    adapter: createInDesignAdapter(id),
    storage: memoryStorage(),
    languageToolCheck: async () => {
      throw new Error("LanguageTool: Anfragelimit erreicht (HTTP 429).");
    },
  });
  await controller.init();
  await controller.checkDocument();
  assert.equal(controller.getIssues().length, 1);
  assert.equal(controller.status.state, "error");
  assert.match(controller.status.message, /429/);
});

test("Fehlerfreies Dokument wird nicht verändert", async () => {
  const id = createMockInDesign();
  const doc = id.app.newDocument("x");
  doc.addStory("Alles korrekt geschrieben.");
  doc.modified = false;
  const controller = new Controller({ adapter: createInDesignAdapter(id), storage: memoryStorage(), languageToolCheck: async () => [] });
  await controller.init();
  await controller.checkDocument();
  assert.equal(doc.conditionList.length, 0);
  assert.equal(doc.modified, false);
});

test("Kein Dokument geöffnet", async () => {
  const id = createMockInDesign();
  const controller = new Controller({ adapter: createInDesignAdapter(id), storage: memoryStorage(), languageToolCheck: async () => [] });
  await controller.init();
  await controller.checkDocument();
  assert.equal(controller.getIssues().length, 0);
  assert.match(controller.status.message, /Kein Dokument/);
});
