"use strict";

/**
 * InDesign-Texte enthalten Sonderzeichen, die für eine linguistische Prüfung
 * störend sind (bedingte Trennstriche, Verankerungszeichen, Tabellen-Platzhalter …).
 *
 * sanitize() erzeugt einen prüfbaren Text und eine Positionstabelle, mit der
 * jede Position im bereinigten Text auf die Position im Originaltext
 * (UTF-16-Index) zurückgerechnet werden kann.
 */

// Zeichen, die vollständig entfernt werden (sie trennen keine Wörter).
const REMOVE = new Set([
  0x00ad, // bedingter Trennstrich
  0xfeff, // Zero Width No-Break Space / BOM
  0x200b, // Zero Width Space
  0x200c, // Zero Width Non-Joiner (z. B. Ligaturtrennung „Auf‌lage“)
  0x200d, // Zero Width Joiner
  0x2060, // Word Joiner
]);

function sanitize(input) {
  const str = typeof input === "string" ? input : String(input == null ? "" : input);
  const out = [];
  const map = [];
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (REMOVE.has(c)) continue;
    let ch = str[i];
    if (c === 0x0d || c === 0x2028 || c === 0x2029) {
      // Absatzende (InDesign: \r) und Zeilenumbrüche → \n
      ch = "\n";
    } else if (c === 0x09 || c === 0x0a) {
      // Tabulator und erzwungener Zeilenumbruch bleiben erhalten
    } else if (c < 0x20 || c === 0xfffc || (c >= 0xe000 && c <= 0xf8ff)) {
      // Steuer-/Platzhalterzeichen (Tabellen, verankerte Objekte, Fußnotenzeichen,
      // Seitenzahlen, Textvariablen, Private-Use-Zeichen) → Leerzeichen
      ch = " ";
    }
    out.push(ch);
    map.push(i);
  }
  map.push(str.length);
  return { text: out.join(""), map };
}

/** Rechnet einen Bereich im bereinigten Text auf den Originaltext (UTF-16) um. */
function mapRange(sanitized, start, length) {
  const map = sanitized.map;
  const s = Math.max(0, Math.min(start, map.length - 1));
  const lastIdx = Math.max(s, Math.min(start + length - 1, map.length - 2));
  const origStart = map[s];
  const origEnd = length > 0 ? map[lastIdx] + 1 : origStart;
  return { start: origStart, length: origEnd - origStart };
}

/**
 * Liefert eine Funktion, die einen UTF-16-Index in einen Zeichenindex
 * umrechnet (Surrogatpaare = 1 Zeichen, wie bei InDesigns characters-Sammlung).
 */
function createUtf16ToCharIndex(str) {
  if (!/[\uD800-\uDBFF]/.test(str)) return (i) => i;
  const table = new Array(str.length + 1);
  let ci = 0;
  for (let i = 0; i < str.length; i++) {
    table[i] = ci;
    const c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
      const d = str.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        table[i + 1] = ci;
        i++;
      }
    }
    ci++;
  }
  table[str.length] = ci;
  return (i) => table[Math.max(0, Math.min(i, str.length))];
}

module.exports = { sanitize, mapRange, createUtf16ToCharIndex };
