"use strict";

const { sanitize, mapRange, createUtf16ToCharIndex } = require("./sanitize.js");
const { buildBatches, locateInBatch } = require("./batching.js");
const { classifyLtMatch, ignoreKeyFor, dedupeIssues, isAllowedWord } = require("./issues.js");
const { hashString } = require("./hash.js");

const CONTEXT_CHARS = 45;

function contextOf(text, offset, length) {
  let before = text.slice(Math.max(0, offset - CONTEXT_CHARS), offset);
  let after = text.slice(offset + length, offset + length + CONTEXT_CHARS);
  const nl = before.lastIndexOf("\n");
  if (nl >= 0) before = before.slice(nl + 1);
  const nl2 = after.indexOf("\n");
  if (nl2 >= 0) after = after.slice(0, nl2);
  return {
    before: (offset - CONTEXT_CHARS > 0 && nl < 0 ? "…" : "") + before.replace(/\s+/g, " "),
    text: text.slice(offset, offset + length),
    after: after.replace(/\s+/g, " ") + (nl2 < 0 && offset + length + CONTEXT_CHARS < text.length ? "…" : ""),
  };
}

/**
 * Prüft Textabschnitte (Stories, Tabellenzellen, Fußnoten).
 *
 * @param {Array<{key:string, contents:string}>} units  Rohtexte aus InDesign
 * @param {object} ctx
 * @param {import("./termMatcher").TermMatcher} [ctx.termMatcher]
 * @param {Set<string>} [ctx.allowed]       Good Words / eigenes Wörterbuch
 * @param {Set<string>} [ctx.ignoredKeys]   „Immer ignorieren“
 * @param {Function} [ctx.languageTool]     async (text) => normalisierte Treffer
 * @param {object} ctx.types                { terminology, spelling, grammar, typography, style }: boolean
 * @param {number} [ctx.maxChars]
 * @param {Function} [ctx.onProgress]       (done, total) => void
 * @returns {Promise<{issuesByUnit: Map<string, Array>, errors: string[]}>}
 */
async function checkUnits(units, ctx) {
  const types = ctx.types || {};
  const allowed = ctx.allowed || new Set();
  const allowedLower = new Set([...allowed].map((w) => w.toLowerCase()));
  const ignoredKeys = ctx.ignoredKeys || new Set();
  const errors = [];

  const prepared = units.map((u) => ({ key: u.key, contents: u.contents || "", s: sanitize(u.contents || "") }));
  const raw = new Map(prepared.map((p) => [p.key, []]));

  // 1) Terminologie (lokal, sofort)
  if (types.terminology && ctx.termMatcher) {
    for (const p of prepared) {
      for (const m of ctx.termMatcher.find(p.s.text)) {
        raw.get(p.key).push({
          type: "terminology",
          source: "terminology",
          offset: m.offset,
          length: m.length,
          message: m.message,
          replacements: m.replacement && m.replacement !== m.matched ? [m.replacement] : [],
          ruleId: "TERM:" + m.entry.id,
        });
      }
    }
  }

  // 2) Rechtschreibung, Grammatik, Typografie, Stil (LanguageTool)
  const wantsLt = types.spelling || types.grammar || types.typography || types.style;
  if (wantsLt && ctx.languageTool) {
    const batches = buildBatches(
      prepared.map((p) => ({ key: p.key, text: p.s.text })),
      ctx.maxChars
    );
    let done = 0;
    for (const batch of batches) {
      let matches;
      try {
        matches = await ctx.languageTool(batch.text);
      } catch (e) {
        errors.push(e && e.message ? e.message : String(e));
        break;
      }
      for (const m of matches) {
        const type = classifyLtMatch(m);
        if (!types[type]) continue;
        const loc = locateInBatch(batch, m.offset, m.length);
        if (!loc) continue;
        raw.get(loc.key).push({
          type,
          source: "languagetool",
          offset: loc.offset,
          length: loc.length,
          message: m.message,
          shortMessage: m.shortMessage,
          replacements: m.replacements,
          ruleId: m.ruleId,
          ruleDescription: m.ruleDescription,
        });
      }
      done++;
      if (ctx.onProgress) ctx.onProgress(done, batches.length);
    }
  }

  // 3) Filtern, Doppelungen entfernen, auf InDesign-Zeichenpositionen umrechnen
  const issuesByUnit = new Map();
  for (const p of prepared) {
    const text = p.s.text;
    const filtered = raw.get(p.key).filter((i) => {
      const word = text.slice(i.offset, i.offset + i.length);
      if (i.type === "spelling" && isAllowedWord(word, allowed, allowedLower)) return false;
      return !ignoredKeys.has(ignoreKeyFor(i.type, i.ruleId, word));
    });
    const toChar = createUtf16ToCharIndex(p.contents);
    const result = dedupeIssues(filtered).map((i) => {
      const word = text.slice(i.offset, i.offset + i.length);
      const orig = mapRange(p.s, i.offset, i.length);
      const charStart = toChar(orig.start);
      const charEnd = toChar(orig.start + orig.length);
      const original = p.contents.slice(orig.start, orig.start + orig.length);
      return {
        id: hashString([p.key, i.type, i.ruleId, charStart, original].join("|")),
        unitKey: p.key,
        type: i.type,
        source: i.source,
        offset: charStart,
        length: charEnd - charStart,
        original,
        word,
        message: i.message,
        shortMessage: i.shortMessage || "",
        replacements: (i.replacements || []).filter((r) => r !== word),
        ruleId: i.ruleId,
        ruleDescription: i.ruleDescription || "",
        ignoreKey: ignoreKeyFor(i.type, i.ruleId, word),
        context: contextOf(text, i.offset, i.length),
      };
    });
    issuesByUnit.set(p.key, result);
  }

  return { issuesByUnit, errors };
}

module.exports = { checkUnits, contextOf };
