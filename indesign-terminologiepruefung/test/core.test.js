"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { sanitize, mapRange, createUtf16ToCharIndex } = require("../plugin/src/core/sanitize.js");
const { buildBatches, locateInBatch, splitText } = require("../plugin/src/core/batching.js");
const { parseTermCsv, parseTermBaseText } = require("../plugin/src/core/termbase.js");
const { classifyLtMatch, dedupeIssues } = require("../plugin/src/core/issues.js");
const { buildCheckUrl, encodeForm, Throttle } = require("../plugin/src/core/languageTool.js");
const fs = require("node:fs");
const path = require("node:path");

test("sanitize entfernt bedingte Trennstriche und rechnet Positionen zurück", () => {
  const raw = "Steuer­gerät\rZweiter\u0016Absatz";
  const s = sanitize(raw);
  assert.equal(s.text, "Steuergerät\nZweiter Absatz");
  const r = mapRange(s, 0, "Steuergerät".length);
  assert.equal(raw.slice(r.start, r.start + r.length), "Steuer­gerät");
  const i = s.text.indexOf("Absatz");
  const r2 = mapRange(s, i, 6);
  assert.equal(raw.slice(r2.start, r2.start + r2.length), "Absatz");
});

test("Surrogatpaare zählen als ein Zeichen", () => {
  const str = "a😀b";
  const toChar = createUtf16ToCharIndex(str);
  assert.equal(toChar(0), 0);
  assert.equal(toChar(1), 1);
  assert.equal(toChar(3), 2); // „b“
  assert.equal(createUtf16ToCharIndex("abc")(2), 2);
});

test("Batches: kleine Abschnitte werden gebündelt, Positionen bleiben korrekt", () => {
  const units = [
    { key: "a", text: "Erster Text." },
    { key: "b", text: "Zweiter Text mit Fehler." },
  ];
  const batches = buildBatches(units, 1000);
  assert.equal(batches.length, 1);
  const off = batches[0].text.indexOf("Fehler");
  assert.deepEqual(locateInBatch(batches[0], off, 6), { key: "b", offset: units[1].text.indexOf("Fehler"), length: 6 });
});

test("Batches: lange Abschnitte werden an Absatzgrenzen geteilt", () => {
  const para = "Satz eins ist hier. ".repeat(20).trim();
  const text = Array(10).fill(para).join("\n");
  const chunks = splitText(text, 1000);
  assert.ok(chunks.length > 1);
  assert.equal(chunks.map((c) => c.text).join(""), text);
  chunks.forEach((c) => assert.ok(c.text.length <= 1000));
  const batches = buildBatches([{ key: "x", text }], 1000);
  const last = batches[batches.length - 1];
  const seg = last.segments[last.segments.length - 1];
  const loc = locateInBatch(last, seg.batchStart + 5, 3);
  assert.equal(text.slice(loc.offset, loc.offset + 3), last.text.slice(seg.batchStart + 5, seg.batchStart + 8));
});

test("Treffer über Abschnittsgrenzen werden verworfen", () => {
  const batches = buildBatches([{ key: "a", text: "Ende" }, { key: "b", text: "Anfang" }], 1000);
  assert.equal(locateInBatch(batches[0], 2, 6), null);
});

test("CSV-Import mit Semikolon, Mehrfachwerten und Anführungszeichen", () => {
  const csv = '﻿bevorzugt;verboten;hinweis;kompositum\nSteuergerät;Steuereinheit|Controller;"Einheitlich; immer";ja\n;Füllwort;;\n';
  const raw = parseTermCsv(csv);
  assert.equal(raw.terms.length, 2);
  assert.deepEqual(raw.terms[0].forbidden, ["Steuereinheit", "Controller"]);
  assert.equal(raw.terms[0].note, "Einheitlich; immer");
  const tb = parseTermBaseText(csv, "liste.csv");
  assert.equal(tb.entries.length, 2);
  assert.equal(tb.entries[0].compounds, true);
  assert.ok(tb.allowed.has("Steuergerät"));
});

test("CSV ohne Kopfzeile", () => {
  const tb = parseTermBaseText("Schaltfläche,Button|Knopf\nE-Mail,Email", "x.csv");
  assert.equal(tb.entries.length, 2);
  assert.deepEqual(tb.entries[1].forbidden, [{ term: "Email" }]);
});

test("Beispiel-Termliste ist gültig", () => {
  const text = fs.readFileSync(path.join(__dirname, "../plugin/terms/beispiel.de.json"), "utf8");
  const tb = parseTermBaseText(text, "beispiel.de.json");
  assert.ok(tb.entries.length >= 8);
  assert.deepEqual(tb.warnings, []);
});

test("Manifest ist gültiges JSON und verweist auf vorhandene Dateien", () => {
  const dir = path.join(__dirname, "../plugin");
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
  assert.equal(manifest.host.app, "ID");
  assert.ok(fs.existsSync(path.join(dir, manifest.main)));
  const icons = [...manifest.icons, ...manifest.entrypoints.flatMap((e) => e.icons || [])];
  icons.forEach((icon) =>
    icon.scale.forEach((s) => {
      const p = icon.path.replace(/\.png$/, `@${s}x.png`);
      assert.ok(fs.existsSync(path.join(dir, p)), p);
    })
  );
});

test("LanguageTool-Kategorien werden zugeordnet", () => {
  assert.equal(classifyLtMatch({ categoryId: "TYPOS", issueType: "misspelling" }), "spelling");
  assert.equal(classifyLtMatch({ categoryId: "CASING", issueType: "misspelling" }), "spelling");
  assert.equal(classifyLtMatch({ categoryId: "TYPOGRAPHY", issueType: "typographical" }), "typography");
  assert.equal(classifyLtMatch({ categoryId: "REDUNDANCY", issueType: "style" }), "style");
  assert.equal(classifyLtMatch({ categoryId: "GRAMMAR", issueType: "grammar" }), "grammar");
  assert.equal(classifyLtMatch({ categoryId: "PUNCTUATION", issueType: "grammar" }), "grammar");
});

test("Rechtschreibtreffer an Terminologie-Stellen werden unterdrückt", () => {
  const issues = dedupeIssues([
    { type: "spelling", offset: 4, length: 5, ruleId: "S" },
    { type: "terminology", offset: 4, length: 5, ruleId: "T" },
    { type: "grammar", offset: 0, length: 9, ruleId: "G" },
  ]);
  assert.deepEqual(issues.map((i) => i.type), ["grammar", "terminology"]);
});

test("Server-URL wird normalisiert", () => {
  assert.equal(buildCheckUrl("https://api.languagetool.org"), "https://api.languagetool.org/v2/check");
  assert.equal(buildCheckUrl("http://localhost:8081/v2/"), "http://localhost:8081/v2/check");
  assert.equal(buildCheckUrl("http://x/v2/check"), "http://x/v2/check");
  assert.throws(() => buildCheckUrl(""));
});

test("Formular-Kodierung lässt leere Werte weg", () => {
  assert.equal(encodeForm({ text: "ä & ö", language: "de-DE", level: undefined, apiKey: "" }), "text=%C3%A4%20%26%20%C3%B6&language=de-DE");
});

test("Throttle hält Mindestabstand ein und serialisiert", async () => {
  const t = new Throttle(40);
  const times = [];
  await Promise.all([1, 2, 3].map(() => t.run(async () => times.push(Date.now()))));
  assert.equal(times.length, 3);
  assert.ok(times[1] - times[0] >= 35);
  assert.ok(times[2] - times[1] >= 35);
});
