"use strict";

/**
 * Steuerung des Plugins – unabhängig von der Oberfläche (das Panel hört nur auf Änderungen).
 *
 *  - Dokument prüfen: alle Textabschnitte (Terminologie + LanguageTool), Liste mit Sprung zur Fundstelle
 *  - Live-Modus: überwacht den Textrahmen am Cursor und meldet Terminologie sofort (lokal, ohne Netz)
 *  - Suche: in der Termliste nachschlagen, Begriff einfügen, Vorkommen im Dokument finden
 *  - Termliste aus der zentralen Datenbank (Server) oder aus einer Datei
 *
 * Das Dokument wird nur gelesen. Geschrieben wird ausschließlich beim ausdrücklichen
 * „Ersetzen“ oder „Einfügen“ durch den Benutzer – keine Markierungen, keine Formatierungen.
 */

const { checkUnits } = require("./core/checker.js");
const { TermMatcher } = require("./core/termMatcher.js");
const { parseTermBaseText, normalizeTermBase } = require("./core/termbase.js");
const { checkText, Throttle } = require("./core/languageTool.js");
const { createTermServerClient } = require("./core/termServer.js");
const { hashString } = require("./core/hash.js");
const { ISSUE_TYPES, dedupeIssues } = require("./core/issues.js");
const { foldText } = require("./core/fold.js");

const LT_BACKOFF_MS = 60000;
const TERMS_ONLY = { terminology: true };

class Controller {
  constructor({ adapter, storage, languageToolCheck, termServerFactory, now }) {
    this.adapter = adapter;
    this.storage = storage;
    this.ltCheck = languageToolCheck || checkText;
    this.termServerFactory = termServerFactory || createTermServerClient;
    this.now = now || (() => Date.now());
    this.settings = storage.loadSettings();
    this.termBase = null;
    this.termBaseInfo = { source: "", name: "", fileName: "", entries: 0, warnings: [], linked: false, revision: null, termbaseId: null, syncedAt: null, serverError: "" };
    this.matcher = null;
    this.matcherVersion = 0;
    this.ignoredKeys = new Set();
    this.docs = new Map();
    this.activeDocId = null;
    this.activeDocName = "";
    this.status = { state: "idle", message: "Bereit." };
    this.currentIssueId = null;
    this.live = emptyLive();
    this.searchHits = null;
    this.busy = null;
    this.liveBusy = false;
    this.timers = {};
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

  // ---------- Termliste ----------

  async init() {
    this.ignoredKeys = await this.storage.loadIgnored();
    const s = this.settings;
    if (s.termSource === "server" && s.termServerUrl && s.termbaseId) {
      const cache = await this.storage.loadServerCache().catch(() => null);
      if (cache && String(cache.meta.termbaseId) === String(s.termbaseId)) {
        try {
          this._setTermBase(cache.text, cache.meta.name, Object.assign({ source: "server" }, cache.meta));
        } catch (e) {
          /* defekter Zwischenspeicher – wird gleich neu geladen */
        }
      }
      await this.syncTermBase({ quiet: true });
    }
    if (!this.termBase) await this._loadLocalTermBase();
    this._emit();
  }

  async _loadLocalTermBase() {
    let tb = null;
    if (this.settings.termSource === "file") tb = await this.storage.loadTermBase().catch(() => null);
    let source = "file";
    if (!tb) {
      tb = await this.storage.loadBundledSample().catch(() => null);
      source = "sample";
    }
    if (!tb) return;
    try {
      this._setTermBase(tb.text, tb.fileName, { source, linked: tb.linked });
    } catch (e) {
      this._setStatus("error", "Termliste fehlerhaft: " + e.message);
    }
  }

  _setTermBase(text, fileName, meta) {
    const tb = parseTermBaseText(text, fileName);
    const matcher = new TermMatcher(tb);
    this.termBase = tb;
    this.matcher = matcher;
    this.matcherVersion++;
    const m = meta || {};
    this.termBaseInfo = Object.assign({}, this.termBaseInfo, {
      source: m.source || "file",
      name: tb.name || m.name || "",
      fileName: fileName || "",
      entries: tb.entries.length,
      warnings: tb.warnings.concat(matcher.errors),
      linked: !!m.linked,
      revision: m.revision != null ? m.revision : null,
      termbaseId: m.termbaseId != null ? m.termbaseId : null,
      syncedAt: m.syncedAt || null,
      serverError: "",
    });
    this.searchHits = null;
    this._refreshTerminology().catch(() => {});
    this._liveTick(true).catch(() => {});
  }

  /** Termliste aus einer Datei übernehmen (Quelle „Datei“). */
  async importTermBase(text, fileName, token) {
    this._setTermBase(text, fileName, { source: "file", linked: !!token }); // wirft bei Fehlern – vor dem Speichern
    await this.storage.saveTermBase(text, fileName, token);
    if (this.settings.termSource !== "file") this.updateSettings({ termSource: "file" });
    this._emit();
  }

  async reloadTermBase() {
    if (this.settings.termSource === "server") return this.syncTermBase({ force: true });
    const tb = await this.storage.loadTermBase();
    if (!tb) throw new Error("Keine Termliste gespeichert.");
    this._setTermBase(tb.text, tb.fileName, { source: "file", linked: tb.linked });
    this._emit();
    return undefined;
  }

  _termClient() {
    const s = this.settings;
    return this.termServerFactory({ url: s.termServerUrl, apiKey: s.termApiKey });
  }

  /** Termlisten des Servers (für die Auswahl in den Einstellungen). */
  async listServerTermbases() {
    return this._termClient().listTermbases();
  }

  /**
   * Lädt die Termliste vom zentralen Server, wenn sich ihre Revision geändert hat.
   * Bei Netzproblemen bleibt die zwischengespeicherte Liste aktiv.
   */
  async syncTermBase({ force, quiet } = {}) {
    const s = this.settings;
    if (s.termSource !== "server") return false;
    if (!s.termServerUrl || !s.termbaseId) {
      this.termBaseInfo.serverError = "Zentrale Datenbank noch nicht eingerichtet (Einstellungen).";
      this._emit();
      return false;
    }
    try {
      const client = this._termClient();
      const rev = await client.getRevision(s.termbaseId);
      const info = this.termBaseInfo;
      if (!force && info.source === "server" && String(info.termbaseId) === String(s.termbaseId) && info.revision === rev) {
        info.syncedAt = new Date(this.now()).toISOString();
        info.serverError = "";
        this._emit();
        return false;
      }
      const data = await client.exportTermbase(s.termbaseId);
      const text = JSON.stringify(data);
      const meta = { source: "server", name: data.name, revision: data.revision, termbaseId: s.termbaseId, syncedAt: new Date(this.now()).toISOString() };
      this._setTermBase(text, data.name, meta);
      await this.storage.saveServerCache(text, meta);
      this._emit();
      return true;
    } catch (e) {
      this.termBaseInfo.serverError = e.message || String(e);
      this._emit();
      if (!quiet) throw e;
      return false;
    }
  }

  /** Schlägt einen Begriff für die zentrale Termliste vor (erscheint in der Weboberfläche unter „Vorschläge“). */
  async proposeTerm({ preferred, forbidden, comment }) {
    const s = this.settings;
    if (s.termSource !== "server" || !s.termServerUrl || !s.termbaseId) throw new Error("Vorschläge sind nur mit zentraler Datenbank möglich (Einstellungen).");
    const list = (Array.isArray(forbidden) ? forbidden : String(forbidden || "").split(/[,;|\n]/))
      .map((x) => String(x).trim())
      .filter(Boolean);
    if (!String(preferred || "").trim() && !list.length) throw new Error("Bitte einen bevorzugten oder verbotenen Begriff angeben.");
    return this._termClient().propose(s.termbaseId, { preferred: String(preferred || "").trim(), forbidden: list, comment: comment || "", proposedBy: s.proposerName || "" });
  }

  // ---------- Einstellungen ----------

  updateSettings(partial) {
    const next = Object.assign({}, this.settings, partial);
    if (partial.types) next.types = Object.assign({}, this.settings.types, partial.types);
    const changed = (k) => JSON.stringify(this.settings[k]) !== JSON.stringify(next[k]);
    const needsRecheck = ["serverUrl", "language", "picky", "disabledRules", "types", "includeTables", "includeFootnotes", "username", "apiKey"].some(changed);
    const termSourceChanged = ["termSource", "termServerUrl", "termApiKey", "termbaseId"].some(changed);
    this.settings = next;
    this.storage.saveSettings(next);
    this.throttle.minIntervalMs = Number(next.minRequestIntervalMs) || 0;
    if (needsRecheck) {
      this.ltBackoffUntil = 0;
      this._invalidateAll();
    }
    if (changed("live") && !next.live) this.live = emptyLive();
    this._restartTimers();
    this._emit();
    if (needsRecheck) this.requestCheck();
    if (termSourceChanged) {
      if (next.termSource === "server") this.syncTermBase({ force: true, quiet: true });
      else this._loadLocalTermBase().then(() => this._emit());
    }
  }

  // ---------- Dokumentzustand ----------

  _docState(docId) {
    let st = this.docs.get(docId);
    if (!st) {
      st = { units: new Map(), checkedHash: new Map(), pendingHash: new Map(), issues: new Map(), ignoredIds: new Set(), manualChecked: false };
      this.docs.set(docId, st);
    }
    return st;
  }

  _invalidateAll() {
    this.docs.forEach((st) => {
      st.checkedHash.clear();
      st.pendingHash.clear();
    });
  }

  _collectOptions() {
    return { tables: !!this.settings.includeTables, footnotes: !!this.settings.includeFootnotes };
  }

  _checkContext(types) {
    return {
      termMatcher: this.matcher,
      allowed: this.termBase ? this.termBase.allowed : new Set(),
      ignoredKeys: this.ignoredKeys,
      types,
      maxChars: Number(this.settings.maxChars) || 10000,
    };
  }

  /** Nach einer neuen Termliste: Terminologie-Treffer neu berechnen, Sprachprüfungs-Treffer behalten (kein erneuter LanguageTool-Aufruf). */
  async _refreshTerminology() {
    for (const st of this.docs.values()) {
      const units = [...st.units.values()].filter((u) => st.issues.has(u.key));
      if (!units.length) continue;
      const { issuesByUnit } = await checkUnits(units.map((u) => ({ key: u.key, contents: u.contents })), this._checkContext(TERMS_ONLY));
      issuesByUnit.forEach((termIssues, key) => {
        const rest = (st.issues.get(key) || []).filter((i) => i.type !== "terminology");
        st.issues.set(key, dedupeIssues(rest.concat(termIssues)));
      });
    }
    this._emit();
  }

  // ---------- Zeitsteuerung ----------

  start() {
    this.started = true;
    this._restartTimers();
  }

  stop() {
    this.started = false;
    this._clearTimers();
  }

  _clearTimers() {
    Object.values(this.timers).forEach((t) => clearTimeout(t));
    this.timers = {};
  }

  _restartTimers() {
    this._clearTimers();
    if (!this.started) return;
    const loop = (name, ms, fn) => {
      const run = async () => {
        try {
          await fn();
        } catch (e) {
          /* Fehler werden im Status angezeigt */
        }
        if (this.started) this.timers[name] = setTimeout(run, ms());
      };
      this.timers[name] = setTimeout(run, ms());
    };
    loop("live", () => Math.max(300, Number(this.settings.liveIntervalMs) || 1000), () => (this.settings.live ? this._liveTick(false) : null));
    loop("background", () => Math.max(1, Number(this.settings.intervalSec) || 4) * 1000, () => (this.settings.background ? this.tick() : null));
    loop("sync", () => Math.max(1, Number(this.settings.syncMinutes) || 5) * 60000, () => this.syncTermBase({ quiet: true }));
  }

  // ---------- Dokument prüfen ----------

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
    st.manualChecked = true;
    await this._run(doc, info, st, units, "manual");
  }

  /**
   * Hält die Dokumentliste aktuell (nach einer manuellen Prüfung): geänderte Abschnitte
   * werden erneut geprüft, sobald sie sich eine Runde lang nicht mehr verändert haben.
   */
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
    const st = this._docState(info.id);
    if (!st.manualChecked || this.now() < this.ltBackoffUntil) return;

    const units = this.adapter.collectUnits(doc, this._collectOptions());
    const dirty = [];
    const present = new Set();
    for (const u of units) {
      present.add(u.key);
      const h = hashString(u.contents);
      u.hash = h;
      if (st.checkedHash.get(u.key) === h) {
        st.pendingHash.delete(u.key);
        st.units.set(u.key, u);
        continue;
      }
      if (st.pendingHash.get(u.key) === h) {
        st.units.set(u.key, u);
        dirty.push(u);
      } else st.pendingHash.set(u.key, h);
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
      if (st.issues.delete(k)) changed = true;
    });
    return changed;
  }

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
    const p = this._check(st, units, mode);
    this.busy = p;
    return p.finally(() => {
      if (this.busy === p) this.busy = null;
    });
  }

  async _check(st, units, mode) {
    const total = units.length;
    this._setStatus("checking", mode === "manual" ? `Prüfe ${total} Textabschnitt(e) …` : `Prüfe ${total} geänderte(n) Abschnitt(e) …`);
    const ctx = Object.assign(this._checkContext(this.settings.types), {
      languageTool: this._languageToolFn(),
      onProgress: (done, n) => {
        if (n > 1) this._setStatus("checking", `Sprachprüfung ${done}/${n} …`);
      },
    });
    const { issuesByUnit, errors } = await checkUnits(
      units.map((u) => ({ key: u.key, contents: u.contents })),
      ctx
    );

    const ltFailed = errors.length > 0;
    if (ltFailed) this.ltBackoffUntil = this.now() + LT_BACKOFF_MS;
    issuesByUnit.forEach((issues, key) => {
      st.issues.set(key, issues);
      const unit = units.find((u) => u.key === key);
      if (unit && !ltFailed) st.checkedHash.set(key, unit.hash);
      st.pendingHash.delete(key);
    });

    const stale = this._detectStale(st, units);
    const count = this.getIssues().length;
    let msg = count === 0 ? "Keine Hinweise." : `${count} Hinweis(e).`;
    if (stale) msg += ` ${stale} Abschnitt(e) wurden währenddessen geändert und werden erneut geprüft.`;
    if (ltFailed) this._setStatus("error", errors[0] + " – Terminologie wurde trotzdem geprüft. Neuer Versuch in 60 s.");
    else this._setStatus("idle", msg);
  }

  /** Text während der LanguageTool-Prüfung geändert? Dann bei der nächsten Runde erneut prüfen. */
  _detectStale(st, units) {
    let stale = 0;
    for (const u of units) {
      let current;
      try {
        current = u.read();
      } catch (e) {
        continue;
      }
      if (hashString(current) !== u.hash) {
        st.checkedHash.delete(u.key);
        stale++;
      }
    }
    return stale;
  }

  _visibleIssues(st, key) {
    return (st.issues.get(key) || []).filter((i) => !st.ignoredIds.has(i.id));
  }

  // ---------- Live-Modus ----------

  /**
   * Prüft den Textrahmen am Cursor auf Terminologie – lokal und sofort.
   * Wird jede Sekunde aufgerufen; gerechnet wird nur, wenn sich Text oder Cursor geändert haben.
   */
  async _liveTick(force) {
    if (!this.settings.live || this.liveBusy) return;
    this.liveBusy = true;
    try {
      const doc = this.adapter.getActiveDocument();
      const ctx = doc ? this.adapter.getActiveUnit(doc) : null;
      if (!ctx) {
        if (this.live.unitKey !== null || this.live.docId !== null) {
          this.live = emptyLive();
          this._emit();
        }
        return;
      }
      const docId = this.adapter.documentInfo(doc).id;
      const unit = ctx.unit;
      const hash = hashString(unit.contents);
      const textChanged = force || hash !== this.live.hash || unit.key !== this.live.unitKey || docId !== this.live.docId || this.live.matcherVersion !== this.matcherVersion;
      const cursorChanged = ctx.cursor !== this.live.cursor || ctx.selectedText !== this.live.selectedText;
      if (!textChanged && !cursorChanged) return;

      let issues = this.live.issues;
      if (textChanged) {
        const { issuesByUnit } = await checkUnits([{ key: unit.key, contents: unit.contents }], this._checkContext(TERMS_ONLY));
        issues = issuesByUnit.get(unit.key) || [];
      }
      const st = this._docState(docId);
      const visible = issues.filter((i) => !st.ignoredIds.has(i.id));
      this.live = {
        docId,
        unitKey: unit.key,
        unit,
        label: unit.label,
        hash,
        cursor: ctx.cursor,
        selectedText: ctx.selectedText,
        matcherVersion: this.matcherVersion,
        issues,
        visibleIssues: markParagraph(visible, unit.contents, ctx.cursor),
        atCursor: this._atCursor(visible, unit.contents, ctx),
      };
      this._emit();
    } finally {
      this.liveBusy = false;
    }
  }

  /** Was steht am Cursor? Ein Terminologie-Treffer, ein bevorzugter Begriff – oder nichts. */
  _atCursor(issues, contents, ctx) {
    if (ctx.cursor == null) return null;
    const c = ctx.cursor;
    const hit = issues.find((i) => c >= i.offset && c <= i.offset + i.length);
    if (hit) return { kind: "issue", issue: hit };
    const word = (ctx.selectedText || wordAt(contents, c)).trim();
    if (!word || !this.termBase) return null;
    const folded = foldText(word);
    const entry = this.termBase.entries.find((e) => e.preferred && foldText(e.preferred) === folded);
    return entry ? { kind: "preferred", entry, word } : null;
  }

  getLive() {
    return this.live;
  }

  // ---------- Suche in der Termliste ----------

  searchTerms(query, limit) {
    if (!this.termBase) return [];
    const max = limit || 100;
    const entries = this.termBase.entries;
    const q = foldText(query).trim();
    const label = (e) => e.preferred || (e.forbidden[0] && (e.forbidden[0].term || e.forbidden[0].regex)) || "";
    if (!q) return entries.slice().sort((a, b) => label(a).localeCompare(label(b), "de")).slice(0, max);
    const scored = [];
    entries.forEach((e) => {
      const pref = foldText(e.preferred);
      const forb = e.forbidden.map((f) => foldText(f.term || f.regex || ""));
      const rest = foldText([e.note, e.category].join(" "));
      let score = -1;
      if (pref === q || forb.includes(q)) score = 0;
      else if (pref.startsWith(q) || forb.some((f) => f.startsWith(q))) score = 1;
      else if (pref.includes(q) || forb.some((f) => f.includes(q))) score = 2;
      else if (rest.includes(q)) score = 3;
      if (score >= 0) scored.push({ e, score });
    });
    return scored
      .sort((a, b) => a.score - b.score || label(a.e).localeCompare(label(b.e), "de"))
      .slice(0, max)
      .map((x) => x.e);
  }

  /** Sucht alle Vorkommen der verbotenen Begriffe eines Eintrags im aktiven Dokument. */
  async findTermInDocument(entryId) {
    const entry = this.termBase && this.termBase.entries.find((e) => e.id === entryId);
    if (!entry) throw new Error("Eintrag nicht gefunden.");
    const doc = this.adapter.getActiveDocument();
    if (!doc) throw new Error("Kein Dokument geöffnet.");
    const units = this.adapter.collectUnits(doc, this._collectOptions());
    const matcher = new TermMatcher(normalizeTermBase({ terms: [entry] }));
    const { issuesByUnit } = await checkUnits(
      units.map((u) => ({ key: u.key, contents: u.contents })),
      { termMatcher: matcher, allowed: new Set(), ignoredKeys: new Set(), types: TERMS_ONLY }
    );
    const unitMap = new Map(units.map((u) => [u.key, u]));
    const issues = [];
    issuesByUnit.forEach((list, key) => list.forEach((i) => issues.push(Object.assign({ unitLabel: unitMap.get(key).label }, i))));
    this.searchHits = { entryId, docId: this.adapter.documentInfo(doc).id, units: unitMap, issues };
    this._emit();
    return issues;
  }

  /** Fügt einen Begriff am Cursor ein bzw. ersetzt die Auswahl. */
  async insertTerm(text) {
    this.adapter.runUndoable(`Begriff einfügen: ${text}`, () => this.adapter.insertAtSelection(text));
    await this._liveTick(true);
  }

  getSelectedText() {
    return this.adapter.getSelectedText();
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

  hasDocumentResults() {
    const st = this.activeDocId != null ? this.docs.get(this.activeDocId) : null;
    return !!(st && st.manualChecked);
  }

  countsByType() {
    const counts = {};
    Object.keys(ISSUE_TYPES).forEach((t) => (counts[t] = 0));
    this.getIssues().forEach((i) => counts[i.type]++);
    return counts;
  }

  /** Sucht einen Hinweis in Dokumentliste, Live-Liste und Suchtreffern. */
  _findIssue(issueId) {
    const st = this.docs.get(this.activeDocId);
    if (st) {
      for (const [key, issues] of st.issues) {
        const issue = issues.find((i) => i.id === issueId);
        if (issue) return { origin: "doc", st, key, issue, unit: st.units.get(key) };
      }
    }
    const live = this.live.issues.find((i) => i.id === issueId);
    if (live) return { origin: "live", st: this._docState(this.live.docId), key: this.live.unitKey, issue: live, unit: this.live.unit };
    if (this.searchHits) {
      const hit = this.searchHits.issues.find((i) => i.id === issueId);
      if (hit) return { origin: "search", st: this._docState(this.searchHits.docId), key: hit.unitKey, issue: hit, unit: this.searchHits.units.get(hit.unitKey) };
    }
    return null;
  }

  // ---------- Aktionen ----------

  /** Springt zur Fundstelle und wählt sie mit dem Textwerkzeug aus (verändert das Dokument nicht). */
  showIssue(issueId) {
    const f = this._findIssue(issueId);
    if (!f || !f.unit) return;
    this.currentIssueId = issueId;
    try {
      const pos = this.adapter.showIssue(f.unit, f.issue);
      if (pos && (pos.offset !== f.issue.offset || pos.length !== f.issue.length)) {
        // Text hat sich verschoben – Position merken, damit „Ersetzen“ die richtige Stelle trifft
        f.issue.offset = pos.offset;
        f.issue.length = pos.length;
      }
      this._emit();
    } catch (e) {
      this._setStatus("error", e.message || "Stelle nicht gefunden.");
    }
  }

  /**
   * Springt zur nächsten (+1) oder vorherigen (-1) Fundstelle der Dokumentliste.
   * @param {Function} [filter] optionaler Filter der Oberfläche (z. B. nur Terminologie)
   */
  showRelative(direction, filter) {
    const list = this.getIssues().filter(filter || (() => true));
    if (!list.length) return null;
    const idx = list.findIndex((i) => i.id === this.currentIssueId);
    const next = idx < 0 ? (direction < 0 ? list.length - 1 : 0) : (idx + direction + list.length) % list.length;
    this.showIssue(list[next].id);
    return list[next].id;
  }

  ignoreIssue(issueId) {
    const f = this._findIssue(issueId);
    if (!f) return;
    f.st.ignoredIds.add(issueId);
    if (f.origin === "live" || this.live.issues.some((i) => i.id === issueId)) this._liveTick(true).catch(() => {});
    this._emit();
  }

  /** „Immer ignorieren“ bzw. „Zum Wörterbuch hinzufügen“ – gilt dokumentübergreifend. */
  async ignoreAlways(issueId) {
    const f = this._findIssue(issueId);
    if (!f) return;
    const key = f.issue.ignoreKey;
    this.ignoredKeys.add(key);
    await this.storage.saveIgnored(this.ignoredKeys);
    this.docs.forEach((st) => {
      st.issues.forEach((issues, unitKey) => {
        const rest = issues.filter((i) => i.ignoreKey !== key);
        if (rest.length !== issues.length) st.issues.set(unitKey, rest);
      });
    });
    await this._liveTick(true);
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
    this.adapter.runUndoable(`Ersetzen: ${f.issue.word} → ${replacement}`, () => this.adapter.replaceIssue(f.unit, f.issue, replacement));
    if (f.origin === "search") f.issue.done = true;
    await this._afterEdit([f.key]);
  }

  /** Ersetzt alle gleichartigen Treffer (gleiche Regel, gleiches Wort) der Liste, aus der der Treffer stammt. */
  async replaceAll(issueId, replacement) {
    const f = this._findIssue(issueId);
    if (!f) return;
    const { st, issue } = f;
    const same = (i) => i.ruleId === issue.ruleId && i.word === issue.word && !st.ignoredIds.has(i.id) && !i.done;
    const jobs = [];
    if (f.origin === "doc") {
      st.issues.forEach((issues, key) => issues.filter(same).forEach((i) => jobs.push({ key, unit: st.units.get(key), issue: i })));
    } else if (f.origin === "live") {
      this.live.issues.filter(same).forEach((i) => jobs.push({ key: this.live.unitKey, unit: this.live.unit, issue: i }));
    } else {
      this.searchHits.issues.filter(same).forEach((i) => jobs.push({ key: i.unitKey, unit: this.searchHits.units.get(i.unitKey), issue: i }));
    }
    jobs.forEach((j) => (j.repl = j.issue.type === "terminology" && j.issue.replacements[0] ? j.issue.replacements[0] : replacement));
    // Pro Abschnitt von hinten nach vorne, damit sich Positionen nicht verschieben
    jobs.sort((a, b) => (a.key === b.key ? b.issue.offset - a.issue.offset : a.key < b.key ? -1 : 1));
    let failed = 0;
    this.adapter.runUndoable(`Alle ersetzen: ${issue.word} → ${replacement}`, () => {
      for (const j of jobs) {
        try {
          this.adapter.replaceIssue(j.unit, j.issue, j.repl);
          j.issue.done = true;
        } catch (e) {
          failed++;
        }
      }
    });
    await this._afterEdit([...new Set(jobs.map((j) => j.key))]);
    if (failed) this._setStatus("error", `${jobs.length - failed} ersetzt, ${failed} übersprungen (Text geändert).`);
  }

  /** Nach einer Änderung: betroffene Abschnitte der Dokumentliste und den Live-Rahmen neu prüfen. */
  async _afterEdit(keys) {
    await this._liveTick(true);
    if (this.searchHits) {
      this.searchHits.issues = this.searchHits.issues.filter((i) => !i.done);
    }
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
    } else {
      this._emit();
    }
  }
}

function emptyLive() {
  return { docId: null, unitKey: null, unit: null, label: "", hash: null, cursor: null, selectedText: "", matcherVersion: -1, issues: [], visibleIssues: [], atCursor: null };
}

/** Wort am Cursor (Buchstaben, Ziffern, Bindestrich). */
function wordAt(text, index) {
  const isWord = (ch) => !!ch && /[\p{L}\p{N}\-‑]/u.test(ch);
  let s = Math.min(index, text.length);
  let e = s;
  while (s > 0 && isWord(text[s - 1])) s--;
  while (e < text.length && isWord(text[e])) e++;
  return text.slice(s, e).replace(/^-+|-+$/g, "");
}

/** Markiert Treffer im Absatz des Cursors (InDesign: Absatzende = \r). */
function markParagraph(issues, contents, cursor) {
  if (cursor == null) return issues.map((i) => Object.assign({}, i, { inParagraph: false }));
  const start = contents.lastIndexOf("\r", Math.max(0, cursor - 1)) + 1;
  let end = contents.indexOf("\r", cursor);
  if (end < 0) end = contents.length;
  return issues.map((i) => Object.assign({}, i, { inParagraph: i.offset >= start && i.offset <= end }));
}

module.exports = { Controller, wordAt };
