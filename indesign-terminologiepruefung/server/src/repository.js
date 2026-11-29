"use strict";

/**
 * Datenzugriff für Termlisten, Begriffe und erlaubte Wörter.
 * Validierung und Import nutzen dieselbe Logik wie das InDesign-Plugin
 * (plugin/src/core), damit Server und Plugin Begriffe identisch verstehen.
 */

const { transaction } = require("./db.js");
const { normalizeTermBase, parseTermCsv } = require("../../plugin/src/core/termbase.js");
const { TermMatcher } = require("../../plugin/src/core/termMatcher.js");
const { foldText } = require("../../plugin/src/core/fold.js");

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const STATUSES = ["approved", "proposed", "rejected"];
const nowIso = () => new Date().toISOString();

function serializeForbidden(list) {
  return list.map((f) => {
    if (f.regex) {
      const o = { regex: f.regex };
      if (f.flags) o.flags = f.flags;
      if (f.message) o.message = f.message;
      return o;
    }
    return f.message ? { term: f.term, message: f.message } : f.term;
  });
}

function rowToTerm(row) {
  return {
    id: row.id,
    termbaseId: row.termbase_id,
    preferred: row.preferred,
    forbidden: JSON.parse(row.forbidden || "[]"),
    note: row.note,
    category: row.category,
    caseSensitive: !!row.case_sensitive,
    inflect: !!row.inflect,
    compounds: !!row.compounds,
    status: row.status,
    createdAt: row.created_at,
    createdBy: row.created_by,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
  };
}

function rowToTermbase(row) {
  return {
    id: row.id,
    name: row.name,
    language: row.language,
    description: row.description,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    counts: row.approved_count !== undefined ? { approved: row.approved_count, proposed: row.proposed_count, rejected: row.rejected_count } : undefined,
  };
}

/** Prüft und normalisiert einen Begriff aus der API. Wirft HttpError 400. */
function validateTerm(input) {
  if (!input || typeof input !== "object") throw new HttpError(400, "Ungültige Daten.");
  let tb;
  try {
    tb = normalizeTermBase({ terms: [input] });
  } catch (e) {
    throw new HttpError(400, e.message);
  }
  if (!tb.entries.length) throw new HttpError(400, "Bevorzugter oder verbotener Begriff erforderlich.");
  const entry = tb.entries[0];
  const matcher = new TermMatcher(tb);
  if (matcher.errors.length) throw new HttpError(400, matcher.errors[0]);
  const status = input.status === undefined ? "approved" : input.status;
  if (!STATUSES.includes(status)) throw new HttpError(400, "Ungültiger Status.");
  return {
    preferred: entry.preferred,
    forbidden: serializeForbidden(entry.forbidden),
    note: entry.note,
    category: typeof input.category === "string" ? input.category.trim().slice(0, 100) : "",
    caseSensitive: entry.caseSensitive,
    inflect: entry.inflect,
    compounds: entry.compounds,
    status,
  };
}

function createRepository(db) {
  function audit(actor, action, termbaseId, termId, details) {
    db.prepare("INSERT INTO audit_log (at, actor, action, termbase_id, term_id, details) VALUES (?, ?, ?, ?, ?, ?)").run(
      nowIso(),
      actor,
      action,
      termbaseId == null ? null : termbaseId,
      termId == null ? null : termId,
      JSON.stringify(details || {})
    );
  }

  /** Erhöht die Revisionsnummer – daran erkennt das Plugin Änderungen. */
  function touch(termbaseId) {
    db.prepare("UPDATE termbases SET revision = revision + 1, updated_at = ? WHERE id = ?").run(nowIso(), termbaseId);
  }

  // ---------- Termlisten ----------

  function listTermbases() {
    return db
      .prepare(
        `SELECT t.*,
           (SELECT COUNT(*) FROM terms WHERE termbase_id = t.id AND status = 'approved') AS approved_count,
           (SELECT COUNT(*) FROM terms WHERE termbase_id = t.id AND status = 'proposed') AS proposed_count,
           (SELECT COUNT(*) FROM terms WHERE termbase_id = t.id AND status = 'rejected') AS rejected_count
         FROM termbases t ORDER BY t.name`
      )
      .all()
      .map(rowToTermbase);
  }

  function getTermbase(id) {
    const row = db.prepare("SELECT * FROM termbases WHERE id = ?").get(Number(id));
    if (!row) throw new HttpError(404, "Termliste nicht gefunden.");
    return rowToTermbase(row);
  }

  function validateTermbase(input) {
    const name = String((input && input.name) || "").trim();
    if (!name) throw new HttpError(400, "Name erforderlich.");
    const language = String((input && input.language) || "de-DE").trim();
    if (!/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(language)) throw new HttpError(400, "Ungültiger Sprachcode (z. B. de-DE).");
    return { name: name.slice(0, 200), language, description: String((input && input.description) || "").slice(0, 2000) };
  }

  function createTermbase(input, actor) {
    const v = validateTermbase(input);
    if (db.prepare("SELECT id FROM termbases WHERE name = ?").get(v.name)) throw new HttpError(409, "Eine Termliste mit diesem Namen existiert bereits.");
    const t = nowIso();
    const info = db.prepare("INSERT INTO termbases (name, language, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(v.name, v.language, v.description, t, t);
    const id = Number(info.lastInsertRowid);
    audit(actor, "termbase.create", id, null, v);
    return getTermbase(id);
  }

  function updateTermbase(id, input, actor) {
    getTermbase(id);
    const v = validateTermbase(input);
    const clash = db.prepare("SELECT id FROM termbases WHERE name = ? AND id != ?").get(v.name, Number(id));
    if (clash) throw new HttpError(409, "Eine Termliste mit diesem Namen existiert bereits.");
    db.prepare("UPDATE termbases SET name = ?, language = ?, description = ? WHERE id = ?").run(v.name, v.language, v.description, Number(id));
    touch(Number(id));
    audit(actor, "termbase.update", Number(id), null, v);
    return getTermbase(id);
  }

  function deleteTermbase(id, actor) {
    const tb = getTermbase(id);
    db.prepare("DELETE FROM termbases WHERE id = ?").run(Number(id));
    audit(actor, "termbase.delete", null, null, { id: tb.id, name: tb.name });
  }

  // ---------- Begriffe ----------

  function listTerms(termbaseId, { q, status, category } = {}) {
    getTermbase(termbaseId);
    const where = ["termbase_id = ?"];
    const params = [Number(termbaseId)];
    if (status && status !== "all") {
      where.push("status = ?");
      params.push(status);
    }
    if (category) {
      where.push("category = ?");
      params.push(category);
    }
    let rows = db.prepare(`SELECT * FROM terms WHERE ${where.join(" AND ")} ORDER BY preferred COLLATE NOCASE, id`).all(...params);
    if (q && String(q).trim()) {
      // Suche in JS: unabhängig von Groß-/Kleinschreibung und Umlauten
      const needle = foldText(q);
      rows = rows.filter((r) => foldText([r.preferred, r.forbidden, r.note, r.category].join(" ")).includes(needle));
    }
    return rows.map(rowToTerm);
  }

  function getTerm(id) {
    const row = db.prepare("SELECT * FROM terms WHERE id = ?").get(Number(id));
    if (!row) throw new HttpError(404, "Begriff nicht gefunden.");
    return rowToTerm(row);
  }

  function insertTerm(termbaseId, v, actor) {
    const t = nowIso();
    const info = db
      .prepare(
        `INSERT INTO terms (termbase_id, preferred, forbidden, note, category, case_sensitive, inflect, compounds, status, created_at, created_by, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(Number(termbaseId), v.preferred, JSON.stringify(v.forbidden), v.note, v.category, v.caseSensitive ? 1 : 0, v.inflect ? 1 : 0, v.compounds ? 1 : 0, v.status, t, actor, t, actor);
    return Number(info.lastInsertRowid);
  }

  function writeTerm(id, v, actor) {
    db.prepare(
      `UPDATE terms SET preferred = ?, forbidden = ?, note = ?, category = ?, case_sensitive = ?, inflect = ?, compounds = ?, status = ?, updated_at = ?, updated_by = ?
       WHERE id = ?`
    ).run(v.preferred, JSON.stringify(v.forbidden), v.note, v.category, v.caseSensitive ? 1 : 0, v.inflect ? 1 : 0, v.compounds ? 1 : 0, v.status, nowIso(), actor, Number(id));
  }

  function createTerm(termbaseId, input, actor) {
    getTermbase(termbaseId);
    const v = validateTerm(input);
    const id = transaction(db, () => {
      const newId = insertTerm(termbaseId, v, actor);
      touch(Number(termbaseId));
      audit(actor, v.status === "proposed" ? "term.propose" : "term.create", Number(termbaseId), newId, v);
      return newId;
    });
    return getTerm(id);
  }

  function updateTerm(id, input, actor) {
    const before = getTerm(id);
    const v = validateTerm(Object.assign({}, before, input));
    transaction(db, () => {
      writeTerm(id, v, actor);
      touch(before.termbaseId);
      audit(actor, before.status !== v.status ? `term.status.${v.status}` : "term.update", before.termbaseId, before.id, { before: pickTerm(before), after: v });
    });
    return getTerm(id);
  }

  function deleteTerm(id, actor) {
    const before = getTerm(id);
    transaction(db, () => {
      db.prepare("DELETE FROM terms WHERE id = ?").run(Number(id));
      touch(before.termbaseId);
      audit(actor, "term.delete", before.termbaseId, before.id, pickTerm(before));
    });
  }

  // ---------- Erlaubte Wörter ----------

  function listAllowed(termbaseId) {
    getTermbase(termbaseId);
    return db
      .prepare("SELECT word FROM allowed_words WHERE termbase_id = ? ORDER BY word COLLATE NOCASE")
      .all(Number(termbaseId))
      .map((r) => r.word);
  }

  function cleanWords(words) {
    const out = new Set();
    (Array.isArray(words) ? words : []).forEach((w) => {
      const t = String(w || "").trim();
      if (t && t.length <= 200) out.add(t);
    });
    return [...out];
  }

  function setAllowed(termbaseId, words, actor) {
    getTermbase(termbaseId);
    const list = cleanWords(words);
    transaction(db, () => {
      db.prepare("DELETE FROM allowed_words WHERE termbase_id = ?").run(Number(termbaseId));
      const ins = db.prepare("INSERT OR IGNORE INTO allowed_words (termbase_id, word) VALUES (?, ?)");
      list.forEach((w) => ins.run(Number(termbaseId), w));
      touch(Number(termbaseId));
      audit(actor, "allowed.update", Number(termbaseId), null, { count: list.length });
    });
    return listAllowed(termbaseId);
  }

  // ---------- Export / Import ----------

  /** Termliste im Plugin-Format – nur freigegebene Begriffe. */
  function exportTermbase(termbaseId) {
    const tb = getTermbase(termbaseId);
    const terms = db
      .prepare("SELECT * FROM terms WHERE termbase_id = ? AND status = 'approved' ORDER BY preferred COLLATE NOCASE, id")
      .all(Number(termbaseId))
      .map(rowToTerm)
      .map((t) => {
        const o = { id: t.id, preferred: t.preferred, forbidden: t.forbidden };
        if (t.note) o.note = t.note;
        if (t.category) o.category = t.category;
        if (t.caseSensitive) o.caseSensitive = true;
        if (!t.inflect) o.inflect = false;
        if (t.compounds) o.compounds = true;
        return o;
      });
    return { name: tb.name, language: tb.language, termbaseId: tb.id, revision: tb.revision, exportedAt: nowIso(), allowed: listAllowed(termbaseId), terms };
  }

  function exportCsv(termbaseId) {
    const data = exportTermbase(termbaseId);
    const esc = (v) => {
      const s = String(v == null ? "" : v);
      return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = ["bevorzugt;verboten;hinweis;kompositum;gross_klein;flexion;kategorie"];
    data.terms.forEach((t) => {
      const plain = t.forbidden.filter((f) => typeof f === "string" || f.term).map((f) => (typeof f === "string" ? f : f.term));
      lines.push([t.preferred, plain.join("|"), t.note || "", t.compounds ? "ja" : "nein", t.caseSensitive ? "ja" : "nein", t.inflect === false ? "nein" : "ja", t.category || ""].map(esc).join(";"));
    });
    data.allowed.forEach((w) => lines.push([w, "", "", "nein", "nein", "ja", ""].map(esc).join(";")));
    return "﻿" + lines.join("\r\n") + "\r\n";
  }

  function parseImport(text, fileName) {
    const clean = String(text || "").replace(/^﻿/, "").trim();
    if (!clean) throw new HttpError(400, "Die Datei ist leer.");
    let raw;
    try {
      const isJson = /\.json$/i.test(fileName || "") || clean.startsWith("{") || clean.startsWith("[");
      raw = isJson ? JSON.parse(clean) : parseTermCsv(clean);
    } catch (e) {
      throw new HttpError(400, "Datei konnte nicht gelesen werden: " + e.message);
    }
    const list = Array.isArray(raw) ? raw : raw.terms;
    if (!Array.isArray(list)) throw new HttpError(400, "Die Datei enthält keine Begriffe.");
    const valid = [];
    const warnings = [];
    const allowed = new Set(Array.isArray(raw.allowed) ? raw.allowed : []);
    list.forEach((item, idx) => {
      // Zeilen nur mit bevorzugtem Begriff = erlaubtes Wort (CSV-Konvention)
      if (item && item.preferred && (!item.forbidden || !item.forbidden.length) && !item.note) {
        allowed.add(String(item.preferred).trim());
        return;
      }
      try {
        valid.push(validateTerm(Object.assign({}, item, { status: "approved" })));
      } catch (e) {
        warnings.push(`Eintrag ${idx + 1}: ${e.message}`);
      }
    });
    return { terms: valid, allowed: cleanWords([...allowed]), warnings };
  }

  /**
   * @param {"merge"|"replace"} mode  merge: vorhandene Begriffe (gleicher bevorzugter Begriff) aktualisieren
   */
  function importTerms(termbaseId, text, fileName, mode, actor) {
    getTermbase(termbaseId);
    const parsed = parseImport(text, fileName);
    const result = { added: 0, updated: 0, allowedAdded: 0, warnings: parsed.warnings };
    transaction(db, () => {
      if (mode === "replace") {
        db.prepare("DELETE FROM terms WHERE termbase_id = ?").run(Number(termbaseId));
        db.prepare("DELETE FROM allowed_words WHERE termbase_id = ?").run(Number(termbaseId));
      }
      const existing = db.prepare("SELECT * FROM terms WHERE termbase_id = ?").all(Number(termbaseId)).map(rowToTerm);
      const keyOf = (t) => (t.preferred ? "p:" + t.preferred.toLowerCase() : "f:" + JSON.stringify(t.forbidden).toLowerCase());
      const byKey = new Map(existing.map((t) => [keyOf(t), t]));
      for (const v of parsed.terms) {
        const hit = byKey.get(keyOf(v));
        if (hit) {
          writeTerm(hit.id, v, actor);
          result.updated++;
        } else {
          const id = insertTerm(termbaseId, v, actor);
          byKey.set(keyOf(v), Object.assign({ id }, v));
          result.added++;
        }
      }
      const ins = db.prepare("INSERT OR IGNORE INTO allowed_words (termbase_id, word) VALUES (?, ?)");
      parsed.allowed.forEach((w) => {
        if (ins.run(Number(termbaseId), w).changes) result.allowedAdded++;
      });
      touch(Number(termbaseId));
      audit(actor, "termbase.import", Number(termbaseId), null, { fileName, mode, added: result.added, updated: result.updated, allowedAdded: result.allowedAdded, warnings: parsed.warnings.length });
    });
    return result;
  }

  /** Prüft einen Beispieltext gegen die freigegebenen Begriffe (für das Testfeld der Weboberfläche). */
  function testText(termbaseId, text) {
    const data = exportTermbase(termbaseId);
    const matcher = new TermMatcher(normalizeTermBase(data));
    return matcher.find(String(text || "").slice(0, 100000)).map((m) => ({
      offset: m.offset,
      length: m.length,
      matched: m.matched,
      replacement: m.replacement,
      message: m.message,
      termId: Number(m.entry.id) || null,
    }));
  }

  function listAudit({ termbaseId, limit }) {
    const n = Math.min(Math.max(Number(limit) || 100, 1), 1000);
    const rows = termbaseId
      ? db.prepare("SELECT * FROM audit_log WHERE termbase_id = ? ORDER BY id DESC LIMIT ?").all(Number(termbaseId), n)
      : db.prepare("SELECT * FROM audit_log ORDER BY id DESC LIMIT ?").all(n);
    return rows.map((r) => ({ id: r.id, at: r.at, actor: r.actor, action: r.action, termbaseId: r.termbase_id, termId: r.term_id, details: JSON.parse(r.details || "{}") }));
  }

  function categories(termbaseId) {
    return db
      .prepare("SELECT DISTINCT category FROM terms WHERE termbase_id = ? AND category != '' ORDER BY category COLLATE NOCASE")
      .all(Number(termbaseId))
      .map((r) => r.category);
  }

  return {
    audit,
    listTermbases,
    getTermbase,
    createTermbase,
    updateTermbase,
    deleteTermbase,
    listTerms,
    getTerm,
    createTerm,
    updateTerm,
    deleteTerm,
    listAllowed,
    setAllowed,
    exportTermbase,
    exportCsv,
    importTerms,
    testText,
    listAudit,
    categories,
  };
}

function pickTerm(t) {
  return { preferred: t.preferred, forbidden: t.forbidden, note: t.note, category: t.category, status: t.status };
}

module.exports = { createRepository, validateTerm, HttpError, foldText };
