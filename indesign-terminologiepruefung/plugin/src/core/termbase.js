"use strict";

/**
 * Terminologie-Datenbank laden und normalisieren.
 *
 * JSON-Format:
 * {
 *   "name": "Beispiel",
 *   "language": "de-DE",
 *   "allowed": ["InDesign", "UXP"],          // zusätzliche Good Words (Rechtschreibung ignoriert sie)
 *   "terms": [
 *     {
 *       "preferred": "Steuergerät",           // Good Word (optional – leer = nur verbieten)
 *       "forbidden": ["Steuereinheit", "Controller", { "regex": "...", "flags": "i" }],
 *       "note": "Hinweis für Redakteure",
 *       "caseSensitive": false,               // Groß-/Kleinschreibung (erster Buchstabe immer flexibel)
 *       "inflect": true,                      // Flexionsendungen (-e, -en, -s …) mit erfassen
 *       "compounds": false                    // auch in Komposita finden (Motorsteuereinheit)
 *     }
 *   ]
 * }
 *
 * CSV-Format (Trennzeichen ; , oder Tab, erste Zeile = Kopfzeile):
 *   bevorzugt;verboten;hinweis;kompositum;gross_klein
 *   Steuergerät;Steuereinheit|Controller;Einheitlich verwenden;ja;nein
 */

const TRUE_VALUES = new Set(["1", "ja", "j", "yes", "y", "true", "wahr", "x"]);

function toBool(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  return TRUE_VALUES.has(String(value).trim().toLowerCase());
}

function normalizeForbidden(item) {
  if (typeof item === "string") {
    const t = item.trim();
    return t ? { term: t } : null;
  }
  if (item && typeof item === "object") {
    if (typeof item.regex === "string" && item.regex) {
      return { regex: item.regex, flags: typeof item.flags === "string" ? item.flags : "", message: item.message };
    }
    if (typeof item.term === "string" && item.term.trim()) {
      return { term: item.term.trim(), message: item.message };
    }
  }
  return null;
}

function normalizeTermBase(raw) {
  if (!raw || typeof raw !== "object") throw new Error("Termliste ist leer oder ungültig.");
  const list = Array.isArray(raw) ? raw : raw.terms;
  if (!Array.isArray(list)) throw new Error("Termliste enthält kein Feld „terms“.");

  const entries = [];
  const warnings = [];
  list.forEach((t, idx) => {
    if (!t || typeof t !== "object") {
      warnings.push(`Eintrag ${idx + 1}: kein Objekt – übersprungen.`);
      return;
    }
    const preferred = typeof t.preferred === "string" ? t.preferred.trim() : "";
    const forbiddenRaw = Array.isArray(t.forbidden) ? t.forbidden : t.forbidden ? [t.forbidden] : [];
    const forbidden = forbiddenRaw.map(normalizeForbidden).filter(Boolean);
    if (!preferred && forbidden.length === 0) {
      warnings.push(`Eintrag ${idx + 1}: weder bevorzugter noch verbotener Begriff – übersprungen.`);
      return;
    }
    entries.push({
      id: t.id != null ? String(t.id) : `t${idx + 1}`,
      preferred,
      forbidden,
      note: typeof t.note === "string" ? t.note.trim() : "",
      category: typeof t.category === "string" ? t.category.trim() : "",
      caseSensitive: toBool(t.caseSensitive, false),
      inflect: toBool(t.inflect, true),
      compounds: toBool(t.compounds, false),
    });
  });

  const allowed = new Set();
  (Array.isArray(raw.allowed) ? raw.allowed : []).forEach((w) => {
    if (typeof w === "string" && w.trim()) allowed.add(w.trim());
  });
  // Bevorzugte Begriffe sind immer korrekt geschrieben.
  entries.forEach((e) => {
    if (!e.preferred) return;
    allowed.add(e.preferred);
    e.preferred.split(/[\s/]+/).forEach((w) => w && allowed.add(w));
  });

  return {
    name: typeof raw.name === "string" ? raw.name : "",
    language: typeof raw.language === "string" ? raw.language : "",
    entries,
    allowed,
    warnings,
  };
}

// ---------- CSV ----------

function detectDelimiter(firstLine) {
  const counts = { ";": 0, ",": 0, "\t": 0 };
  let inQuotes = false;
  for (const ch of firstLine) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch in counts) counts[ch]++;
  }
  return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
}

function parseCsvRows(text, delimiter) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

const HEADER_ALIASES = {
  preferred: ["bevorzugt", "preferred", "good", "goodword", "erlaubt", "zielbegriff", "benennung"],
  forbidden: ["verboten", "forbidden", "bad", "badword", "unerwünscht", "unerwuenscht", "abgelehnt", "synonyme"],
  note: ["hinweis", "note", "kommentar", "comment", "definition", "anmerkung"],
  compounds: ["kompositum", "komposita", "compounds", "compound"],
  caseSensitive: ["gross_klein", "groß_klein", "grossklein", "casesensitive", "case"],
  inflect: ["flexion", "inflect", "inflection"],
};

function parseTermCsv(text) {
  const clean = String(text).replace(/^﻿/, "");
  const firstLine = clean.split(/\r?\n/)[0] || "";
  const delimiter = detectDelimiter(firstLine);
  const rows = parseCsvRows(clean, delimiter);
  if (rows.length === 0) throw new Error("CSV-Datei ist leer.");

  const header = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
  const col = {};
  Object.keys(HEADER_ALIASES).forEach((key) => {
    const idx = header.findIndex((h) => HEADER_ALIASES[key].includes(h));
    if (idx >= 0) col[key] = idx;
  });
  let dataRows = rows.slice(1);
  if (col.preferred === undefined && col.forbidden === undefined) {
    // Keine erkennbare Kopfzeile: Spalte 1 = bevorzugt, Spalte 2 = verboten, Spalte 3 = Hinweis
    col.preferred = 0;
    col.forbidden = 1;
    col.note = 2;
    dataRows = rows;
  }

  const get = (r, key) => (col[key] !== undefined && r[col[key]] !== undefined ? r[col[key]].trim() : "");
  const terms = dataRows.map((r) => ({
    preferred: get(r, "preferred"),
    forbidden: get(r, "forbidden")
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean),
    note: get(r, "note"),
    compounds: get(r, "compounds") || undefined,
    caseSensitive: get(r, "caseSensitive") || undefined,
    inflect: get(r, "inflect") || undefined,
  }));
  return { terms };
}

/** Lädt eine Termliste aus JSON- oder CSV-Text. */
function parseTermBaseText(text, fileName) {
  const trimmed = String(text || "").replace(/^﻿/, "").trim();
  const isJson = /\.json$/i.test(fileName || "") || trimmed.startsWith("{") || trimmed.startsWith("[");
  const raw = isJson ? JSON.parse(trimmed) : parseTermCsv(trimmed);
  return normalizeTermBase(raw);
}

module.exports = { normalizeTermBase, parseTermCsv, parseTermBaseText };
