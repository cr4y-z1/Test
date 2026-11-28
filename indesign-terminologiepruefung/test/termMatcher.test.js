"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { TermMatcher } = require("../plugin/src/core/termMatcher.js");
const { normalizeTermBase } = require("../plugin/src/core/termbase.js");

function matcher(terms, allowed) {
  return new TermMatcher(normalizeTermBase({ terms, allowed }));
}
const found = (m, text) => m.find(text).map((r) => [r.matched, r.replacement]);

test("findet verbotene Begriffe und schlägt den bevorzugten vor", () => {
  const m = matcher([{ preferred: "Steuergerät", forbidden: ["Steuereinheit"] }]);
  assert.deepEqual(found(m, "Die Steuereinheit ist defekt."), [["Steuereinheit", "Steuergerät"]]);
});

test("erfasst Flexionsendungen, hängt sie aber nicht an den Vorschlag", () => {
  const m = matcher([{ preferred: "Steuergerät", forbidden: ["Controller"] }]);
  const r = m.find("Die Controllern fehlt Strom. Des Controllers Gehäuse.");
  assert.equal(r.length, 2);
  assert.equal(r[0].matched, "Controllern");
  assert.equal(r[0].replacement, "Steuergerät");
  assert.match(r[0].message, /Endung ggf\. anpassen/);
  assert.equal(r[1].matched, "Controllers");
});

test("findet keine Teilwörter ohne Kompositum-Option", () => {
  const m = matcher([{ preferred: "Steuergerät", forbidden: ["Controller"] }]);
  assert.deepEqual(found(m, "Der Gamecontroller und der Controllerbaustein"), []);
});

test("Komposita: Begriff am Anfang, in der Mitte und mit Bindestrich", () => {
  const m = matcher([{ preferred: "Steuergerät", forbidden: ["Steuereinheit"], compounds: true }]);
  assert.deepEqual(found(m, "Die Motorsteuereinheit"), [["Motorsteuereinheit", "Motorsteuergerät"]]);
  assert.deepEqual(found(m, "Das Steuereinheitsgehäuse"), [["Steuereinheitsgehäuse", "Steuergerätsgehäuse"]]);
  assert.deepEqual(found(m, "Die Motor-Steuereinheit"), [["Motor-Steuereinheit", "Motor-Steuergerät"]]);
  // reine Flexion wird nicht angehängt
  assert.deepEqual(found(m, "Zwei Steuereinheiten"), [["Steuereinheiten", "Steuergerät"]]);
});

test("Satzanfang: Vorschlag wird großgeschrieben", () => {
  const m = matcher([{ preferred: "herunterladen", forbidden: ["downloaden"] }]);
  assert.deepEqual(found(m, "Downloaden Sie die Datei."), [["Downloaden", "Herunterladen"]]);
  assert.deepEqual(found(m, "Sie können die Datei downloaden."), [["downloaden", "herunterladen"]]);
});

test("Versalien bleiben Versalien", () => {
  const m = matcher([{ preferred: "Schaltfläche", forbidden: ["Button"] }]);
  assert.deepEqual(found(m, "BUTTON DRÜCKEN"), [["BUTTON", "SCHALTFLÄCHE"]]);
});

test("Groß-/Kleinschreibung: E-mail falsch, E-Mail richtig", () => {
  const m = matcher([{ preferred: "E-Mail", forbidden: ["E-mail", "Email", "Mail"], caseSensitive: true }]);
  assert.deepEqual(found(m, "Schreiben Sie eine E-mail."), [["E-mail", "E-Mail"]]);
  assert.deepEqual(found(m, "Schreiben Sie eine E-Mail."), []);
  // „Mail“ innerhalb des bevorzugten Begriffs wird nicht gemeldet
  assert.deepEqual(found(m, "Ihre E-Mail-Adresse"), []);
  assert.deepEqual(found(m, "Eine Mail senden"), [["Mail", "E-Mail"]]);
});

test("Mehrwortbegriffe mit beliebigem Leerraum", () => {
  const m = matcher([{ forbidden: ["einfach nur"], inflect: false, note: "Füllwort." }]);
  const r = m.find("Das ist einfach  nur gut.");
  assert.equal(r.length, 1);
  assert.equal(r[0].replacement, null);
  assert.match(r[0].message, /vermeiden\. Füllwort\./);
});

test("Abkürzungen mit Punkt", () => {
  const m = matcher([{ preferred: "etwa", forbidden: ["ca."], inflect: false }]);
  assert.deepEqual(found(m, "Das dauert ca. 5 Minuten."), [["ca.", "etwa"]]);
  assert.deepEqual(found(m, "Circa"), []);
});

test("reguläre Ausdrücke mit eigener Meldung", () => {
  const m = matcher([{ forbidden: [{ regex: "(?<=\\d)%", message: "Leerzeichen vor %." }] }]);
  const r = m.find("Rabatt 50% und 20 % extra");
  assert.equal(r.length, 1);
  assert.equal(r[0].offset, 9);
  assert.equal(r[0].message, "Leerzeichen vor %.");
});

test("ungültige reguläre Ausdrücke werden gemeldet statt abzustürzen", () => {
  const m = matcher([{ forbidden: [{ regex: "(" }, "ok"] }]);
  assert.equal(m.errors.length, 1);
  assert.equal(m.find("ok").length, 1);
});

test("Umlaute und Wortgrenzen", () => {
  const m = matcher([{ preferred: "Schaltfläche", forbidden: ["Knopf"] }]);
  assert.deepEqual(found(m, "Knöpfe Knopf Knopfe ÜberKnopf"), [
    ["Knopf", "Schaltfläche"],
    ["Knopfe", "Schaltfläche"],
  ]);
});
