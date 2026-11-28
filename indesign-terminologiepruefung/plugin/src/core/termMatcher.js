"use strict";

/**
 * Findet verbotene Begriffe (Bad Words) in einem Text und schlägt den
 * bevorzugten Begriff (Good Word) vor.
 *
 * Deutsch-spezifisch:
 *  - Flexion: „Controller“ findet auch „Controllers“, „Controllern“.
 *  - Komposita (optional): „Steuereinheit“ findet auch „Motorsteuereinheit“,
 *    „Steuereinheitenfehler“, „Motor-Steuereinheit“.
 *  - Der erste Buchstabe ist immer flexibel (Satzanfang, Kompositum-Inneres).
 */

const W = "[\\p{L}\\p{N}]";
const HYPHEN = "[-\\u2011]";
const INFLECTIONS = ["e", "en", "n", "s", "es", "er", "ern", "em", "ens", "ns"];
const INFLECTION_RE = "(?:" + INFLECTIONS.slice().sort((a, b) => b.length - a.length).join("|") + ")?";

function escapeRe(s) {
  // „-“ wird bewusst nicht maskiert (im u-Modus wäre „\-“ außerhalb von Klassen ungültig).
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function flexibleFirstLetter(ch) {
  const lo = ch.toLowerCase();
  const up = ch.toUpperCase();
  if (lo === up) return escapeRe(ch);
  return `[${up}${lo}]`;
}

function buildCore(term) {
  const parts = term.trim().split(/\s+/).map((w) => escapeRe(w).replace(/-/g, HYPHEN));
  let core = parts.join("\\s+");
  const first = term.trim()[0];
  if (/\p{L}/u.test(first)) {
    // Ersten (bereits maskierten) Buchstaben durch flexible Klasse ersetzen
    core = flexibleFirstLetter(first) + core.slice(first.length);
  }
  return core;
}

function compileForbidden(entry, forbidden) {
  if (forbidden.regex) {
    let flags = forbidden.flags || "";
    if (!flags.includes("g")) flags += "g";
    let re;
    try {
      re = new RegExp(forbidden.regex, flags);
    } catch (e) {
      return { error: `Ungültiger regulärer Ausdruck „${forbidden.regex}“: ${e.message}` };
    }
    return { re, isRegex: true, label: forbidden.regex, message: forbidden.message };
  }
  const core = buildCore(forbidden.term);
  const prefix = entry.compounds ? `((?:${W}+${HYPHEN}?)?)` : "()";
  const suffix = entry.compounds ? `(${W}*)` : entry.inflect ? `(${INFLECTION_RE})` : "()";
  const source = `(?<!${W})${prefix}(${core})${suffix}(?!${W})`;
  const flags = "gu" + (entry.caseSensitive ? "" : "i");
  return { re: new RegExp(source, flags), isRegex: false, label: forbidden.term, message: forbidden.message };
}

function lowerFirst(s) {
  return s ? s[0].toLowerCase() + s.slice(1) : s;
}
function upperFirst(s) {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}
function isUpper(ch) {
  return !!ch && ch !== ch.toLowerCase() && ch === ch.toUpperCase();
}

/** Baut den Ersetzungsvorschlag unter Beibehaltung von Kompositum-Teilen und Schreibung. */
function buildReplacement(match, entry) {
  const preferred = entry.preferred;
  if (!preferred) return null;
  if (match.isRegex) return preferred;

  const { prefix, core, suffix } = match;
  let p = preferred;
  const insideCompound = prefix && !new RegExp(HYPHEN + "$", "u").test(prefix);
  if (insideCompound) {
    p = lowerFirst(p);
  } else if (isUpper(core[0]) && !isUpper(preferred[0]) && /\p{L}/u.test(preferred[0])) {
    // Satzanfang: „Downloaden Sie …“ → „Herunterladen Sie …“
    p = upperFirst(p);
  }
  const letters = core.replace(/[^\p{L}]/gu, "");
  if (letters.length > 1 && letters === letters.toUpperCase() && letters !== letters.toLowerCase()) {
    p = p.toUpperCase();
  }
  // Reine Flexionsendungen nicht an den Vorschlag hängen (würde z. B. „Steuergerätn“ erzeugen).
  const keepSuffix = entry.compounds && suffix && !INFLECTIONS.includes(suffix.toLowerCase()) ? suffix : "";
  return prefix + p + keepSuffix;
}

class TermMatcher {
  constructor(termBase) {
    this.errors = [];
    this.entries = [];
    const protectedSources = { sensitive: [], insensitive: [] };
    (termBase && termBase.entries ? termBase.entries : []).forEach((entry) => {
      const patterns = [];
      entry.forbidden.forEach((f) => {
        const compiled = compileForbidden(entry, f);
        if (compiled.error) this.errors.push(compiled.error);
        else patterns.push(compiled);
      });
      if (entry.preferred) {
        const src = escapeRe(entry.preferred).replace(/-/g, HYPHEN);
        protectedSources[entry.caseSensitive ? "sensitive" : "insensitive"].push(src);
      }
      if (patterns.length) this.entries.push({ entry, patterns });
    });
    // Bevorzugte Begriffe schützen ihre Bestandteile:
    // „Mail“ ist verboten, aber nicht innerhalb von „E-Mail“ (bei „E-mail“ aber schon).
    const build = (list, flags) => (list.length ? new RegExp(list.sort((a, b) => b.length - a.length).join("|"), flags) : null);
    this.protectedRes = [build(protectedSources.sensitive, "gu"), build(protectedSources.insensitive, "giu")].filter(Boolean);
  }

  get size() {
    return this.entries.length;
  }

  _protectedRanges(text) {
    const ranges = [];
    for (const re of this.protectedRes) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text))) {
        if (m[0].length === 0) {
          re.lastIndex++;
          continue;
        }
        ranges.push([m.index, m.index + m[0].length]);
      }
    }
    return ranges;
  }

  /**
   * @returns {Array<{offset:number,length:number,matched:string,entry:object,replacement:string|null,message:string}>}
   */
  find(text) {
    const results = [];
    const seen = new Set();
    const protectedRanges = this._protectedRanges(text);
    const isProtected = (s, e) => protectedRanges.some(([ps, pe]) => s >= ps && e <= pe);

    for (const { entry, patterns } of this.entries) {
      for (const pat of patterns) {
        pat.re.lastIndex = 0;
        let m;
        while ((m = pat.re.exec(text))) {
          if (m[0].length === 0) {
            pat.re.lastIndex++;
            continue;
          }
          const offset = m.index;
          const length = m[0].length;
          const key = offset + ":" + length;
          if (seen.has(key) || isProtected(offset, offset + length)) continue;
          // Treffer ist bereits der bevorzugte Begriff (z. B. bei ähnlicher Schreibung)
          if (entry.preferred && m[0] === entry.preferred) continue;
          seen.add(key);
          const match = pat.isRegex
            ? { isRegex: true, prefix: "", core: m[0], suffix: "" }
            : { isRegex: false, prefix: m[1] || "", core: m[2] || m[0], suffix: m[3] || "" };
          const replacement = buildReplacement(match, entry);
          results.push({
            offset,
            length,
            matched: m[0],
            entry,
            replacement,
            message: buildMessage(m[0], entry, pat, match),
          });
        }
      }
    }
    results.sort((a, b) => a.offset - b.offset || b.length - a.length);
    // Treffer, die vollständig in einem längeren Treffer liegen, weglassen
    // („mail“ in „E-mail“ – gemeldet wird nur „E-mail“).
    return results.filter(
      (r) => !results.some((o) => o !== r && o.length > r.length && r.offset >= o.offset && r.offset + r.length <= o.offset + o.length)
    );
  }
}

function buildMessage(matched, entry, pat, match) {
  let msg;
  if (pat.message) msg = pat.message;
  else if (entry.preferred) msg = `„${matched}“ ist nicht zulässig. Bevorzugt: „${entry.preferred}“.`;
  else msg = `„${matched}“ vermeiden.`;
  if (!match.isRegex && entry.preferred && match.suffix && !entry.compounds) {
    msg += " Endung ggf. anpassen.";
  }
  if (entry.note) msg += " " + entry.note;
  return msg;
}

module.exports = { TermMatcher, buildReplacement, escapeRe, INFLECTIONS };
