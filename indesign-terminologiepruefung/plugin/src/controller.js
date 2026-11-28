"use strict";

/**
 * Steuerung: Hintergrundprüfung, manuelle Prüfung, Markierungen, Ersetzen, Ignorieren.
 * Unabhängig von der Oberfläche – das Panel hört nur auf Änderungen.
 */

const { checkUnits } = require("./core/checker.js");
const { TermMatcher } = require("./core/termMatcher.js");
const { parseTermBaseText } = require("./core/termbase.js");
const { checkText, Throttle } = require("./core/languageTool.js");
const { hashString } = require("./core/hash.js");
const { ISSUE_TYPES } = require("./core/issues.js");

const LT_BACKOFF_MS = 60000;

class Controller {
  constructor({ adapter, storage, languageToolCheck, now }) {
    this.adapter = adapter;
    this.storage = storage;
    this.ltCheck = languageToolCheck || checkText;
    this.now = now || (() => Date.now());
    this.settings = storage.loadSettings();
    this.termBase = null;
    this.termBaseInfo = { name: "", fileName: "", entries: 0, warnings: [], linked: false };
    this.matcher = null;
    this.ignoredKeys = new Set();
    this.docs = new Map();
    this.activeDocId = null;
    this.activeDocName = "";
    this.status = { state: "idle", message: "Bereit." };
    this.busy = null;
    this.timer = null;
    this.ltBackoffUntil = 0;
    this.listeners = new Set();
    this.throttle = new Throttle(this.settings.minRequestIntervalMs);
  }

  // ---------- Ereignisse ----------

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  _emit() {
    this.listeners.forEach((fn) => {
      try {
        fn(this);
      } catch (e) {
        /* UI-Fehler nicht durchreichen */
      }
    });
  }
  _setStatus(state, message) {
    this.status = { state, message };
    this._emit();
  }

  // ---------- Initialisierung ----------

  async init() {
    this.ignoredKeys = await this.storage.loadIgnored();
    let tb = null;
    try {
      tb = await this.storage.loadTermBase();
    } catch (e) {
      tb = null;
    }
    if (!tb) {
      try {
        tb = await this.storage.loadBundledSample();
        await this.storage.saveTermBase(tb.text, tb.fileName, null);
      } catch (e) {
        tb = null;
      }
    }
    if (tb) {
      try {
        this._setTermBase(tb.text, tb.fileName, tb.linked);
      } catch (e) {
        this._setStatus("error", "Termliste fehlerhaft: " + e.message);
      }
    }
    this._emit();
  }

  _setTermBase(text, fileName, linked) {
    const tb = parseTermBaseText(text, fileName);
    const matcher = new TermMatcher(tb);
    this.termBase = tb;
    this.matcher = matcher;
    this.termBaseInfo = {
      name: tb.name,
      fileName: fileName || "",
      entries: tb.entries.length,
      warnings: tb.warnings.concat(matcher.errors),
      linked: !!linked,
    };
    this._invalidateAll();
  }

  async importTermBase(text, fileName, token) {
    this._setTermBase(text, fileName, !!token); // wirft bei Fehlern – vor dem Speichern
    await this.storage.saveTermBase(text, fileName, token);
    this._emit();
    this.requestCheck();
  }

  async reloadTermBase() {
    const tb = await this.storage.loadTermBase();
    if (!tb) throw new Error("Keine Termliste gespeichert.");
    this._setTermBase(tb.text, tb.fileName, tb.linked);
    this._emit();
    this.requestCheck();
  }

  updateSettings(partial) {
    const next = Object.assign({}, this.settings, partial);
    if (partial.types) next.types = Object.assign({}, this.settings.types, partial.types);
    const relevant = ["serverUrl", "language", "picky", "disabledRules", "types", "includeTables", "includeFootnotes", "username", "apiKey"];
    const needsRecheck = relevant.some((k) => JSON.stringify(this.settings[k]) !== JSON.stringify(next[k]));
    const markChanged = this.settings.markInDocument !== next.markInDocument;
    this.settings = next;
    this.storage.saveSettings(next);
    this.throttle.minIntervalMs = Number(next.minRequestIntervalMs) || 0;
    if (needsRecheck) {
      this.ltBackoffUntil = 0;
      this._invalidateAll();
    }
    if (markChanged && !next.markInDocument) this._removeMarkersInternal();
    if (markChanged && next.markInDocument) {
      this._invalidateAll();
      this.docs.forEach((st) => (st.cleaned = false));
    }
    this._restartTimer();
    this._emit();
    if (needsRecheck || markChanged) this.requestCheck();
  }

  // ---------- Dokumentzustand ----------

  _docState(docId) {
    let st = this.docs.get(docId);
    if (!st) {
      st = {
        units: new Map(),
        checkedHash: new Map(),
        pendingHash: new Map(),
        issues: new Map(),
        marked: new Set(),
        ignoredIds: new Set(),
        everChecked: false,
        cleaned: false,
      };
      this.docs.set(docId, st);
    }
    return st;
  }

  _invalidateAll() {
    this.docs.forEach((st) => {
      st.checkedHash.clear();
      st.pendingHash.clear();
      st.everChecked = false;
    });
  }

  _collectOptions() {
    return { tables: !!this.settings.includeTables, footnotes: !!this.settings.includeFootnotes };
  }

  // ---------- Hintergrundprüfung ----------

  start() {
    this._restartTimer();
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  _restartTimer() {
    this.stop();
    const ms = Math.max(1, Number(this.settings.intervalSec) || 4) * 1000;
    const loop = async () => {
      try {
        if (this.settings.background) await this.tick();
      } catch (e) {
        this._setStatus("error", "Hintergrundprüfung: " + (e.message || e));
      }
      this.timer = setTimeout(loop, ms);
    };
    this.timer = setTimeout(loop, ms);
  }

  /** Prüft geänderte Textabschnitte, sobald sie sich eine Runde lang nicht mehr verändert haben. */
  async tick() {
    if (this.busy) return;
    const doc = this.adapter.getActiveDocument();
    if (!doc) {
      if (this.activeDocId !== null) {
        this.activeDocId = null;
        this.activeDocName = "";
        this._setStatus("idle", "Kein Dokument geöffnet.");
      }
      return;
    }
    const info = this.adapter.documentInfo(doc);
    if (info.id !== this.activeDocId) {
      this.activeDocId = info.id;
      this.activeDocName = info.name;
      this._emit();
    }
    if (this.now() < this.ltBackoffUntil) return;

    const st = this._docState(info.id);
    const units = this.adapter.collectUnits(doc, this._collectOptions());
    const dirty = [];
    const present = new Set();
    for (const u of units) {
      present.add(u.key);
      st.units.set(u.key, u);
      const h = hashString(u.contents);
      u.hash = h;
      if (st.checkedHash.get(u.key) === h) {
        st.pendingHash.delete(u.key);
        continue;
      }
      if (!st.everChecked || st.pendingHash.get(u.key) === h) dirty.push(u);
      else st.pendingHash.set(u.key, h);
    }
    const vanished = this._dropVanished(st, present);
    if (dirty.length) await this._run(doc, info, st, dirty, "background");
    else if (vanished) this._emit();
  }

  _dropVanished(st, present) {
    let changed = false;
    [...st.units.keys()].forEach((k) => {
      if (present.has(k)) return;
      st.units.delete(k);
      st.checkedHash.delete(k);
      st.pendingHash.delete(k);
      st.marked.delete(k);
      if (st.issues.delete(k)) changed = true;
    });
    return changed;
  }

  /** Manuelle Prüfung des gesamten Dokuments. */
  async checkDocument() {
    if (this.busy) await this.busy.catch(() => {});
    const doc = this.adapter.getActiveDocument();
    if (!doc) {
      this._setStatus("idle", "Kein Dokument geöffnet.");
      return;
    }
    const info = this.adapter.documentInfo(doc);
    this.activeDocId = info.id;
    this.activeDocName = info.name;
    this.ltBackoffUntil = 0;
    const st = this._docState(info.id);
    const units = this.adapter.collectUnits(doc, this._collectOptions());
    units.forEach((u) => {
      u.hash = hashString(u.contents);
      st.units.set(u.key, u);
    });
    this._dropVanished(st, new Set(units.map((u) => u.key)));
    st.ignoredIds.clear();
    await this._run(doc, info, st, units, "manual");
  }

  /** Stößt eine baldige Prüfung an (z. B. nach geänderten Einstellungen). */
  requestCheck() {
    if (!this.settings.background) return;
    setTimeout(() => this.tick().catch(() => {}), 50);
  }

  _languageToolFn() {
    const s = this.settings;
    if (!s.serverUrl) return null;
    return (text) =>
      this.throttle.run(() =>
        this.ltCheck({
          serverUrl: s.serverUrl,
          text,
          language: s.language,
          picky: !!s.picky,
          disabledRules: s.disabledRules,
          username: s.username || undefined,
          apiKey: s.apiKey || undefined,
        })
      );
  }

  _run(doc, info, st, units, mode) {
    const p = this._check(doc, info, st, units, mode);
    this.busy = p;
    return p.finally(() => {
      if (this.busy === p) this.busy = null;
    });
  }

  async _check(doc, info, st, units, mode) {
    const total = units.length;
    this._setStatus("checking", mode === "manual" ? `Prüfe ${total} Textabschnitt(e) …` : `Prüfe ${total} geänderte(n) Abschnitt(e) …`);

    const { issuesByUnit, errors } = await checkUnits(
      units.map((u) => ({ key: u.key, contents: u.contents })),
      {
        termMatcher: this.matcher,
        allowed: this.termBase ? this.termBase.allowed : new Set(),
        ignoredKeys: this.ignoredKeys,
        languageTool: this._languageToolFn(),
        types: this.settings.types,
        maxChars: Number(this.settings.maxChars) || 10000,
        onProgress: (done, n) => {
          if (n > 1) this._setStatus("checking", `Sprachprüfung ${done}/${n} …`);
        },
      }
    );

    const ltFailed = errors.length > 0;
    if (ltFailed) this.ltBackoffUntil = this.now() + LT_BACKOFF_MS;

    issuesByUnit.forEach((issues, key) => {
      st.issues.set(key, issues);
      const unit = units.find((u) => u.key === key);
      // Bei LanguageTool-Fehlern nicht als geprüft merken → später erneut versuchen
      if (unit && !ltFailed) st.checkedHash.set(key, unit.hash);
      st.pendingHash.delete(key);
    });
    st.everChecked = true;

    let markInfo = { failed: 0, stale: 0 };
    if (this.settings.markInDocument) {
      markInfo = this._mark(doc, st, units, mode === "background" ? "auto" : "entire");
    }

    const count = this.getIssues().length;
    let msg = count === 0 ? "Keine Hinweise." : `${count} Hinweis(e).`;
    if (markInfo.stale) msg += ` ${markInfo.stale} Abschnitt(e) wurden währenddessen geändert und werden erneut geprüft.`;
    if (markInfo.failed) msg += ` ${markInfo.failed} Stelle(n) konnten nicht markiert werden (gesperrt?).`;
    if (ltFailed) this._setStatus("error", errors[0] + " – Terminologie wurde trotzdem geprüft. Neuer Versuch in 60 s.");
    else this._setStatus("idle", msg);
  }

  _visibleIssues(st, key) {
    return (st.issues.get(key) || []).filter((i) => !st.ignoredIds.has(i.id));
  }

  _mark(doc, st, units, undoMode) {
    const prefix = this.settings.conditionPrefix || "TP ";
    let failed = 0;
    let stale = 0;
    try {
      this.adapter.runUndoable(
        "Terminologieprüfung",
        () => {
          if (!st.cleaned) {
            // Alte Markierungen aus früheren Sitzungen (im Dokument gespeichert) entfernen
            this.adapter.removeAllMarkers(doc, prefix);
            st.marked.clear();
            st.cleaned = true;
          }
          // Bedingungen erst anlegen, wenn wirklich etwas zu markieren ist –
          // sonst gilt ein fehlerfreies Dokument schon beim Öffnen als „geändert“.
          let conditions = null;
          for (const u of units) {
            // Hat sich der Text während der Prüfung geändert? Dann stimmen die Positionen nicht mehr.
            let current;
            try {
              current = u.read();
            } catch (e) {
              continue;
            }
            if (hashString(current) !== u.hash) {
              st.checkedHash.delete(u.key);
              stale++;
              continue;
            }
            const issues = this._visibleIssues(st, u.key);
            if (!issues.length && !st.marked.has(u.key)) continue;
            if (!conditions) conditions = this.adapter.ensureConditions(doc, prefix);
            const r = this.adapter.markUnit(u, issues, conditions, prefix, st.marked.has(u.key));
            failed += r.failed;
            if (issues.length) st.marked.add(u.key);
            else st.marked.delete(u.key);
          }
        },
        undoMode
      );
    } catch (e) {
      this._setStatus("error", "Markieren fehlgeschlagen: " + (e.message || e));
    }
    return { failed, stale };
  }

  _remarkUnits(keys) {
    if (!this.settings.markInDocument) return;
    const doc = this.adapter.getActiveDocument();
    if (!doc) return;
    const st = this._docState(this.adapter.documentInfo(doc).id);
    const units = keys.map((k) => st.units.get(k)).filter(Boolean);
    if (units.length) this._mark(doc, st, units, "entire");
  }

  // ---------- Abfragen für die Oberfläche ----------

  /** Alle offenen Hinweise des aktiven Dokuments in Dokumentreihenfolge. */
  getIssues() {
    const st = this.activeDocId != null ? this.docs.get(this.activeDocId) : null;
    if (!st) return [];
    const out = [];
    st.units.forEach((unit, key) => {
      this._visibleIssues(st, key).forEach((i) => out.push(Object.assign({ unitLabel: unit.label }, i)));
    });
    return out;
  }

  countsByType() {
    const counts = {};
    Object.keys(ISSUE_TYPES).forEach((t) => (counts[t] = 0));
    this.getIssues().forEach((i) => counts[i.type]++);
    return counts;
  }

  _findIssue(issueId) {
    const st = this.docs.get(this.activeDocId);
    if (!st) return null;
    for (const [key, issues] of st.issues) {
      const issue = issues.find((i) => i.id === issueId);
      if (issue) return { st, key, issue, unit: st.units.get(key) };
    }
    return null;
  }

  // ---------- Aktionen ----------

  showIssue(issueId) {
    const f = this._findIssue(issueId);
    if (!f || !f.unit) return;
    try {
      this.adapter.showIssue(f.unit, f.issue);
    } catch (e) {
      this._setStatus("error", "Stelle nicht gefunden (Übersatz oder geändert?).");
    }
  }

  ignoreIssue(issueId) {
    const f = this._findIssue(issueId);
    if (!f) return;
    f.st.ignoredIds.add(issueId);
    this._remarkUnits([f.key]);
    this._emit();
  }

  /** „Immer ignorieren“ bzw. „Zum Wörterbuch hinzufügen“ – gilt dokumentübergreifend. */
  async ignoreAlways(issueId) {
    const f = this._findIssue(issueId);
    if (!f) return;
    const key = f.issue.ignoreKey;
    this.ignoredKeys.add(key);
    await this.storage.saveIgnored(this.ignoredKeys);
    const affected = [];
    this.docs.forEach((st, docId) => {
      st.issues.forEach((issues, unitKey) => {
        const rest = issues.filter((i) => i.ignoreKey !== key);
        if (rest.length !== issues.length) {
          st.issues.set(unitKey, rest);
          if (docId === this.activeDocId) affected.push(unitKey);
        }
      });
    });
    this._remarkUnits(affected);
    this._emit();
  }

  async clearIgnored() {
    this.ignoredKeys = new Set();
    await this.storage.saveIgnored(this.ignoredKeys);
    this._invalidateAll();
    this._emit();
    this.requestCheck();
  }

  async applyReplacement(issueId, replacement) {
    const f = this._findIssue(issueId);
    if (!f || !f.unit) return;
    this.adapter.runUndoable(`Ersetzen: ${f.issue.word} → ${replacement}`, () => this.adapter.replaceIssue(f.unit, f.issue, replacement), "entire");
    await this._recheckUnits([f.key]);
  }

  /** Ersetzt alle gleichartigen Hinweise im Dokument (gleiche Regel, gleiches Wort). */
  async replaceAll(issueId, replacement) {
    const f = this._findIssue(issueId);
    if (!f) return;
    const { st, issue } = f;
    const jobs = [];
    st.issues.forEach((issues, key) => {
      issues
        .filter((i) => i.ruleId === issue.ruleId && i.word === issue.word && !st.ignoredIds.has(i.id))
        .forEach((i) => {
          const repl = i.type === "terminology" && i.replacements[0] ? i.replacements[0] : replacement;
          jobs.push({ key, issue: i, repl });
        });
    });
    // Pro Abschnitt von hinten nach vorne, damit sich Positionen nicht verschieben
    jobs.sort((a, b) => (a.key === b.key ? b.issue.offset - a.issue.offset : a.key < b.key ? -1 : 1));
    let failed = 0;
    this.adapter.runUndoable(
      `Alle ersetzen: ${issue.word} → ${replacement}`,
      () => {
        for (const j of jobs) {
          try {
            this.adapter.replaceIssue(st.units.get(j.key), j.issue, j.repl);
          } catch (e) {
            failed++;
          }
        }
      },
      "entire"
    );
    await this._recheckUnits([...new Set(jobs.map((j) => j.key))]);
    if (failed) this._setStatus("error", `${jobs.length - failed} ersetzt, ${failed} übersprungen (Text geändert).`);
  }

  async _recheckUnits(keys) {
    const doc = this.adapter.getActiveDocument();
    if (!doc) return;
    const info = this.adapter.documentInfo(doc);
    const st = this._docState(info.id);
    const units = [];
    keys.forEach((k) => {
      const u = st.units.get(k);
      if (!u) return;
      try {
        u.contents = u.read();
        u.hash = hashString(u.contents);
        units.push(u);
      } catch (e) {
        /* Abschnitt existiert nicht mehr */
      }
    });
    if (units.length) {
      if (this.busy) await this.busy.catch(() => {});
      await this._run(doc, info, st, units, "manual");
    }
  }

  /**
   * Entfernt alle Markierungen aus dem aktiven Dokument und schaltet das
   * Markieren aus (sonst kämen sie bei der nächsten Hintergrundprüfung zurück).
   * Die Hinweise im Panel bleiben erhalten.
   */
  removeMarkers() {
    if (this.settings.markInDocument) {
      this.settings = Object.assign({}, this.settings, { markInDocument: false });
      this.storage.saveSettings(this.settings);
    }
    this._removeMarkersInternal();
  }

  _removeMarkersInternal() {
    const doc = this.adapter.getActiveDocument();
    if (!doc) return;
    const prefix = this.settings.conditionPrefix || "TP ";
    const n = this.adapter.runUndoable("Markierungen entfernen", () => this.adapter.removeAllMarkers(doc, prefix), "entire");
    const st = this.docs.get(this.adapter.documentInfo(doc).id);
    if (st) {
      st.marked.clear();
      st.cleaned = true;
    }
    this._setStatus("idle", n ? "Markierungen entfernt. Markieren ist jetzt ausgeschaltet." : "Keine Markierungen vorhanden.");
  }
}

module.exports = { Controller };
