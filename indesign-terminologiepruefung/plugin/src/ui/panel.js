"use strict";

/**
 * Panel „Terminologieprüfung“ mit den Bereichen
 *   Dokument – alle Hinweise des Dokuments, Sprung zur Fundstelle mit dem Textwerkzeug
 *   Live     – Terminologie-Vorschläge für den Textrahmen am Cursor
 *   Suche    – in der Termliste nachschlagen, einfügen, im Dokument finden, Begriff vorschlagen
 *   Einstellungen
 */

const { ISSUE_TYPES } = require("../core/issues.js");

const MAX_RENDERED = 250;
const LANGUAGES = [
  ["de-DE", "Deutsch (Deutschland)"],
  ["de-AT", "Deutsch (Österreich)"],
  ["de-CH", "Deutsch (Schweiz)"],
  ["en-US", "Englisch (USA)"],
  ["en-GB", "Englisch (GB)"],
  ["fr", "Französisch"],
  ["it", "Italienisch"],
  ["es", "Spanisch"],
  ["nl", "Niederländisch"],
];

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function visibleChars(s) {
  // Leerzeichen sichtbar machen, damit z. B. doppelte Leerzeichen erkennbar sind
  return esc(s).replace(/ /g, "&nbsp;") || "&nbsp;";
}

function fmtTime(iso) {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    return d.toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  } catch (e) {
    return iso;
  }
}

function createPanel(root, controller, storage) {
  const ui = { tab: "doc", filter: {}, error: "", query: "", proposal: null, serverTermbases: null };
  Object.keys(ISSUE_TYPES).forEach((t) => (ui.filter[t] = true));

  root.innerHTML = `
    <div class="tabs" id="tp-tabs">
      <button class="tab" data-action="tab" data-tab="doc">Dokument</button>
      <button class="tab" data-action="tab" data-tab="live">Live <span id="tp-live-count" class="count"></span></button>
      <button class="tab" data-action="tab" data-tab="search">Suche</button>
      <span class="spacer"></span>
      <button class="tab icon" data-action="tab" data-tab="settings" title="Einstellungen">⚙</button>
    </div>
    <div class="banner hidden" id="tp-banner"></div>

    <section id="tp-doc">
      <div class="toolbar">
        <button class="primary" data-action="check">Dokument prüfen</button>
        <button data-action="prev" title="Vorherige Fundstelle im Dokument auswählen">◀</button>
        <button data-action="next" title="Nächste Fundstelle im Dokument auswählen">▶</button>
      </div>
      <label class="check"><input type="checkbox" id="tp-bg"> Liste automatisch aktualisieren</label>
      <div class="status" id="tp-status"></div>
      <div class="filters" id="tp-filters"></div>
      <div class="list" id="tp-list"></div>
    </section>

    <section id="tp-live" class="hidden">
      <label class="check"><input type="checkbox" id="tp-live-on"> Live-Modus: Textrahmen am Cursor überwachen</label>
      <div class="live-head" id="tp-live-head"></div>
      <div id="tp-live-cursor"></div>
      <div class="list" id="tp-live-list"></div>
    </section>

    <section id="tp-search" class="hidden">
      <input type="text" id="tp-query" class="search" placeholder="Begriff suchen (bevorzugt, verboten, Hinweis) …">
      <div class="list" id="tp-search-results"></div>
      <div id="tp-search-hits"></div>
      <div id="tp-propose"></div>
    </section>

    <section id="tp-settings" class="settings hidden"></section>
  `;
  const $ = (id) => root.querySelector("#" + id);

  // ---------- Bausteine ----------

  function issueHtml(i, opts) {
    const o = opts || {};
    const type = ISSUE_TYPES[i.type];
    const repl = i.replacements
      .slice(0, 4)
      .map((r) => `<button class="repl" data-action="replace" data-id="${i.id}" data-value="${esc(r)}" title="Ersetzen durch „${esc(r)}“">${visibleChars(r)}</button>`)
      .join("");
    const all =
      o.replaceAll !== false && i.replacements.length && (i.type === "terminology" || i.type === "spelling")
        ? `<button class="link" data-action="replace-all" data-id="${i.id}" data-value="${esc(i.replacements[0])}" title="Alle gleichen Stellen dieser Liste ersetzen">Alle ersetzen</button>`
        : "";
    const always = i.type === "spelling" ? "Zum Wörterbuch" : "Immer ignorieren";
    const ignore = o.ignore === false ? "" : `<button class="link" data-action="ignore" data-id="${i.id}">Ignorieren</button><button class="link" data-action="ignore-always" data-id="${i.id}">${always}</button>`;
    const current = i.id === controller.currentIssueId ? " current" : "";
    const para = i.inParagraph ? `<span class="para">im Absatz</span>` : "";
    return `<div class="issue type-${i.type}${current}" data-id="${i.id}">
      <div class="head"><span class="badge">${esc(type.label)}</span>${para}<span class="where">${esc(o.where === false ? "" : i.unitLabel || "")}</span></div>
      <div class="ctx" data-action="show" data-id="${i.id}" title="Im Dokument anzeigen und auswählen">${esc(i.context.before)}<span class="hit">${visibleChars(i.context.text)}</span>${esc(i.context.after)}</div>
      <div class="msg">${esc(i.message)}</div>
      <div class="actions">${repl}${all}<span class="spacer"></span>${ignore}</div>
    </div>`;
  }

  function forbiddenChips(entry) {
    return entry.forbidden.map((f) => `<span class="chip bad">${esc(f.term || "/" + f.regex + "/")}</span>`).join("");
  }

  // ---------- Dokument ----------

  function renderDoc() {
    const s = controller.status;
    const doc = controller.activeDocName ? `<span class="doc">${esc(controller.activeDocName)}</span> · ` : "";
    $("tp-status").className = "status " + s.state;
    $("tp-status").innerHTML = doc + esc(ui.error || s.message);
    $("tp-bg").checked = !!controller.settings.background;

    const counts = controller.countsByType();
    $("tp-filters").innerHTML = Object.keys(ISSUE_TYPES)
      .filter((t) => controller.settings.types[t])
      .map(
        (t) => `<label class="chip-filter type-${t} ${ui.filter[t] ? "on" : ""}">
          <input type="checkbox" data-filter="${t}" ${ui.filter[t] ? "checked" : ""}>${esc(ISSUE_TYPES[t].label)} <b>${counts[t]}</b></label>`
      )
      .join("");

    const issues = controller.getIssues().filter((i) => ui.filter[i.type]);
    if (!issues.length) {
      const msg = controller.activeDocId == null && !controller.hasDocumentResults() ? "Öffne ein Dokument und klicke auf „Dokument prüfen“." : controller.hasDocumentResults() ? "Keine offenen Hinweise." : "Noch nicht geprüft – „Dokument prüfen“ klicken.";
      $("tp-list").innerHTML = `<div class="empty">${msg}</div>`;
      return;
    }
    const more = issues.length > MAX_RENDERED ? `<div class="empty">… und ${issues.length - MAX_RENDERED} weitere. Filter verwenden.</div>` : "";
    $("tp-list").innerHTML = issues.slice(0, MAX_RENDERED).map((i) => issueHtml(i)).join("") + more;
  }

  // ---------- Live ----------

  function renderLive() {
    const live = controller.getLive();
    const on = !!controller.settings.live;
    $("tp-live-on").checked = on;
    const n = live.visibleIssues.length;
    $("tp-live-count").textContent = on && n ? String(n) : "";
    if (!on) {
      $("tp-live-head").innerHTML = `<div class="empty">Live-Modus ist ausgeschaltet.</div>`;
      $("tp-live-cursor").innerHTML = "";
      $("tp-live-list").innerHTML = "";
      return;
    }
    if (!live.unitKey) {
      $("tp-live-head").innerHTML = `<div class="empty">Setze den Textcursor in einen Textrahmen – Terminologie-Vorschläge erscheinen hier sofort beim Schreiben.</div>`;
      $("tp-live-cursor").innerHTML = "";
      $("tp-live-list").innerHTML = "";
      return;
    }
    $("tp-live-head").innerHTML = `<b>${esc(live.label)}</b> · ${n ? `${n} Terminologie-Hinweis(e)` : "keine Terminologie-Hinweise ✓"}`;

    const at = live.atCursor;
    if (at && at.kind === "issue") {
      $("tp-live-cursor").innerHTML = `<div class="section-title">Am Cursor</div>` + issueHtml(at.issue, { where: false, replaceAll: false });
    } else if (at && at.kind === "preferred") {
      const e = at.entry;
      $("tp-live-cursor").innerHTML = `<div class="section-title">Am Cursor</div>
        <div class="term-card ok"><div><span class="good">✓ ${esc(e.preferred)}</span> ist der bevorzugte Begriff.</div>
        ${e.forbidden.length ? `<div class="small">Nicht verwenden: ${forbiddenChips(e)}</div>` : ""}
        ${e.note ? `<div class="msg">${esc(e.note)}</div>` : ""}</div>`;
    } else {
      $("tp-live-cursor").innerHTML = "";
    }
    const atId = at && at.kind === "issue" ? at.issue.id : null;
    const rest = live.visibleIssues.filter((i) => i.id !== atId);
    const inPara = rest.filter((i) => i.inParagraph);
    const others = rest.filter((i) => !i.inParagraph);
    let html = "";
    if (inPara.length) html += `<div class="section-title">Im aktuellen Absatz</div>` + inPara.map((i) => issueHtml(i, { where: false })).join("");
    if (others.length) html += `<div class="section-title">Weitere in diesem Textrahmen</div>` + others.slice(0, MAX_RENDERED).map((i) => issueHtml(i, { where: false })).join("");
    $("tp-live-list").innerHTML = html;
  }

  // ---------- Suche ----------

  function renderSearchResults() {
    const results = controller.searchTerms(ui.query, 60);
    const info = controller.termBaseInfo;
    if (!info.entries) {
      $("tp-search-results").innerHTML = `<div class="empty">Keine Termliste geladen – siehe Einstellungen.</div>`;
      return;
    }
    const head = `<div class="small muted">${ui.query ? `${results.length} Treffer` : `${info.entries} Einträge`} in „${esc(info.name || info.fileName || "Termliste")}“</div>`;
    $("tp-search-results").innerHTML =
      head +
      (results.length
        ? results
            .map(
              (e) => `<div class="term-card">
            <div class="term-head">${e.preferred ? `<span class="good">${esc(e.preferred)}</span>` : `<span class="muted">(nur verbieten)</span>`}
              <span class="spacer"></span>
              ${e.preferred ? `<button class="small" data-action="insert" data-value="${esc(e.preferred)}" title="Am Cursor einfügen bzw. Auswahl ersetzen">Einfügen</button>` : ""}
              ${e.forbidden.length ? `<button class="small" data-action="find-in-doc" data-entry="${esc(e.id)}" title="Verbotene Varianten im Dokument suchen">Im Dokument</button>` : ""}
            </div>
            ${e.forbidden.length ? `<div>${forbiddenChips(e)}</div>` : ""}
            ${e.note ? `<div class="msg">${esc(e.note)}</div>` : ""}
            ${e.category ? `<div class="small muted">${esc(e.category)}</div>` : ""}
          </div>`
            )
            .join("")
        : `<div class="empty">Kein Eintrag gefunden.${controller.settings.termSource === "server" ? " Fehlt der Begriff? Unten vorschlagen." : ""}</div>`);
  }

  function renderSearchHits() {
    const sh = controller.searchHits;
    if (!sh) {
      $("tp-search-hits").innerHTML = "";
      return;
    }
    const entry = controller.termBase && controller.termBase.entries.find((e) => e.id === sh.entryId);
    const name = entry ? entry.preferred || (entry.forbidden[0] && entry.forbidden[0].term) : "";
    $("tp-search-hits").innerHTML =
      `<div class="section-title">Im Dokument: ${sh.issues.length} Fundstelle(n) für „${esc(name)}“ <button class="link" data-action="close-hits">schließen</button></div>` +
      (sh.issues.length ? sh.issues.map((i) => issueHtml(i, { ignore: false })).join("") : `<div class="empty">Keine verbotenen Varianten im Dokument ✓</div>`);
  }

  function renderPropose() {
    const canPropose = controller.settings.termSource === "server" && controller.settings.termServerUrl && controller.settings.termbaseId;
    if (!canPropose) {
      $("tp-propose").innerHTML = "";
      return;
    }
    if (!ui.proposal) {
      $("tp-propose").innerHTML = `<div class="toolbar"><button data-action="propose-open">Begriff vorschlagen …</button></div>`;
      return;
    }
    const p = ui.proposal;
    $("tp-propose").innerHTML = `<div class="term-card">
      <div class="section-title">Begriff für die zentrale Termliste vorschlagen</div>
      <label class="field">Bevorzugter Begriff<input type="text" id="tp-p-pref" value="${esc(p.preferred)}"></label>
      <label class="field">Verbotene Begriffe (mit Komma trennen)<input type="text" id="tp-p-forb" value="${esc(p.forbidden)}"></label>
      <label class="field">Kommentar<input type="text" id="tp-p-comment" value="${esc(p.comment)}"></label>
      <div class="toolbar"><button class="primary" data-action="propose-send">Senden</button><button data-action="propose-cancel">Abbrechen</button></div>
      <div class="small muted">Der Vorschlag erscheint in der Weboberfläche unter „Vorschläge“ und wird nach der Freigabe für alle aktiv.</div>
    </div>`;
  }

  // ---------- Einstellungen ----------

  function renderSettings() {
    const s = controller.settings;
    const tb = controller.termBaseInfo;
    const typeBoxes = Object.keys(ISSUE_TYPES)
      .map((t) => `<label class="check"><input type="checkbox" data-type="${t}" ${s.types[t] ? "checked" : ""}> ${esc(ISSUE_TYPES[t].label)}</label>`)
      .join("");
    const langs = LANGUAGES.map(([v, l]) => `<option value="${v}" ${s.language === v ? "selected" : ""}>${esc(l)}</option>`).join("");
    const warnings = tb.warnings.length ? `<div class="warn">${tb.warnings.slice(0, 5).map(esc).join("<br>")}</div>` : "";
    const tbOptions = (ui.serverTermbases || []).map((t) => `<option value="${t.id}" ${String(t.id) === String(s.termbaseId) ? "selected" : ""}>${esc(t.name)} (${esc(t.language)})</option>`);
    if (s.termbaseId && !(ui.serverTermbases || []).some((t) => String(t.id) === String(s.termbaseId))) {
      tbOptions.unshift(`<option value="${esc(s.termbaseId)}" selected>${esc(tb.source === "server" && tb.name ? tb.name : "Termliste " + s.termbaseId)}</option>`);
    }
    const sourceInfo =
      tb.source === "server"
        ? `${tb.entries} Begriffe aus „${esc(tb.name)}“ · Revision ${esc(tb.revision)}${tb.syncedAt ? ` · geprüft ${fmtTime(tb.syncedAt)}` : ""}`
        : tb.source === "sample"
          ? `Beispiel-Termliste (${tb.entries} Einträge)`
          : tb.entries
            ? `${tb.entries} Einträge${tb.fileName ? " aus „" + esc(tb.fileName) + "“" : ""}${tb.linked ? " (verknüpft)" : ""}`
            : "Keine Termliste geladen.";

    $("tp-settings").innerHTML = `
      <h3>Termliste</h3>
      <label class="field">Quelle<select data-setting="termSource">
        <option value="server" ${s.termSource === "server" ? "selected" : ""}>Zentrale Datenbank (Server)</option>
        <option value="file" ${s.termSource === "file" ? "selected" : ""}>Datei (JSON/CSV)</option>
      </select></label>
      <div class="info">${sourceInfo}</div>
      ${tb.serverError && s.termSource === "server" ? `<div class="warn">${esc(tb.serverError)}</div>` : ""}
      ${warnings}
      ${
        s.termSource === "server"
          ? `<label class="field">Server-Adresse<input type="text" data-setting="termServerUrl" value="${esc(s.termServerUrl)}" placeholder="https://terminologie.firma.de"></label>
        <label class="field">API-Schlüssel<input type="password" data-setting="termApiKey" value="${esc(s.termApiKey)}" placeholder="tpk_…"></label>
        <div class="row"><button data-action="load-termbases">Termlisten laden</button></div>
        <label class="field">Termliste<select data-setting="termbaseId" data-number="1">${tbOptions.length ? tbOptions.join("") : `<option value="">– erst „Termlisten laden“ –</option>`}</select></label>
        <div class="row">
          <label class="field small">Abgleich alle (Min.)<input type="text" data-setting="syncMinutes" data-number="1" value="${esc(s.syncMinutes)}"></label>
          <label class="field grow">Ihr Name (für Vorschläge)<input type="text" data-setting="proposerName" value="${esc(s.proposerName)}"></label>
        </div>
        <div class="row"><button data-action="sync-now">Jetzt abgleichen</button></div>`
          : `<div class="row">
          <button data-action="import-terms">Importieren (JSON/CSV) …</button>
          <button data-action="reload-terms">Neu laden</button>
          <button data-action="sample-terms">Beispiel</button>
        </div>`
      }

      <h3>Dokumentprüfung</h3>
      <div class="grid">${typeBoxes}</div>
      <div class="grid">
        <label class="check"><input type="checkbox" data-setting="includeTables" ${s.includeTables ? "checked" : ""}> Tabellen</label>
        <label class="check"><input type="checkbox" data-setting="includeFootnotes" ${s.includeFootnotes ? "checked" : ""}> Fußnoten</label>
        <label class="check"><input type="checkbox" data-setting="picky" ${s.picky ? "checked" : ""}> Strenger Modus</label>
      </div>

      <h3>Sprachprüfung (LanguageTool)</h3>
      <label class="field">Sprache<select data-setting="language">${langs}</select></label>
      <label class="field">Server<input type="text" data-setting="serverUrl" value="${esc(s.serverUrl)}" placeholder="http://localhost:8081"></label>
      <label class="field">Benutzer (Premium)<input type="text" data-setting="username" value="${esc(s.username)}"></label>
      <label class="field">API-Key (Premium)<input type="password" data-setting="apiKey" value="${esc(s.apiKey)}"></label>
      <label class="field">Deaktivierte Regeln<input type="text" data-setting="disabledRules" value="${esc(s.disabledRules)}" placeholder="REGEL_ID,REGEL_ID"></label>
      <div class="row">
        <label class="field small">Intervall (s)<input type="text" data-setting="intervalSec" data-number="1" value="${esc(s.intervalSec)}"></label>
        <label class="field small">Pause (ms)<input type="text" data-setting="minRequestIntervalMs" data-number="1" value="${esc(s.minRequestIntervalMs)}"></label>
        <label class="field small">Zeichen/Anfrage<input type="text" data-setting="maxChars" data-number="1" value="${esc(s.maxChars)}"></label>
      </div>

      <h3>Wörterbuch</h3>
      <div class="info">${controller.ignoredKeys.size} ignorierte Wörter/Regeln (nur auf diesem Rechner).</div>
      <div class="row"><button data-action="clear-ignored">Ignorierliste leeren</button></div>
    `;
  }

  // ---------- Gesamt ----------

  function renderBanner() {
    const tb = controller.termBaseInfo;
    if (ui.flash && Date.now() < ui.flash.until) {
      $("tp-banner").textContent = ui.flash.text;
      $("tp-banner").className = "banner" + (ui.flash.isError ? " error" : " ok");
      return;
    }
    let msg = "";
    if (controller.settings.termSource === "server" && tb.serverError) {
      msg = tb.source === "server" ? `Server nicht erreichbar – zwischengespeicherte Termliste (Rev. ${tb.revision}) aktiv.` : tb.serverError + (tb.source === "sample" ? " Es wird die Beispiel-Termliste verwendet." : "");
    }
    $("tp-banner").textContent = msg;
    $("tp-banner").className = "banner" + (msg ? "" : " hidden");
  }

  function showTab(tab) {
    ui.tab = tab;
    ["doc", "live", "search", "settings"].forEach((t) => {
      $("tp-" + t).className = (t === "settings" ? "settings" : "") + (t === tab ? "" : " hidden");
    });
    root.querySelectorAll(".tab").forEach((b) => {
      b.className = "tab" + (b.getAttribute("data-tab") === "settings" ? " icon" : "") + (b.getAttribute("data-tab") === tab ? " active" : "");
    });
  }

  /**
   * Teilbereiche werden gezielt aktualisiert – die Einstellungen und das Suchfeld nur
   * bei Bedarf, damit laufende Eingaben nicht überschrieben werden.
   */
  function render(includeSettings) {
    renderBanner();
    renderDoc();
    renderLive();
    if (ui.tab === "search") {
      renderSearchResults();
      renderSearchHits();
      // Offenes Vorschlagsformular nicht neu zeichnen – sonst gingen Eingaben verloren
      if (!ui.proposal) renderPropose();
    }
    if (includeSettings && ui.tab === "settings") renderSettings();
  }

  // ---------- Ereignisse ----------

  async function guarded(fn) {
    ui.error = "";
    try {
      await fn();
    } catch (e) {
      ui.error = e && e.message ? e.message : String(e);
      if (ui.tab !== "doc") showMessage(ui.error, true);
    }
    render(true);
  }

  let messageTimer = null;
  /** Kurze Rückmeldung oben im Panel (bleibt einige Sekunden stehen). */
  function showMessage(text, isError) {
    const ms = isError ? 6000 : 3500;
    ui.flash = { text, isError, until: Date.now() + ms };
    renderBanner();
    clearTimeout(messageTimer);
    messageTimer = setTimeout(() => renderBanner(), ms + 50);
  }

  function closestAction(node) {
    let el = node;
    while (el && el !== root) {
      if (el.getAttribute && el.getAttribute("data-action")) return el;
      el = el.parentNode;
    }
    return null;
  }

  function scrollToCurrent() {
    const el = [...root.querySelectorAll("#tp-list .issue")].find((n) => n.getAttribute("data-id") === controller.currentIssueId);
    if (el && el.scrollIntoView) {
      try {
        el.scrollIntoView({ block: "nearest" });
      } catch (e) {
        /* ältere UXP-Versionen */
      }
    }
  }

  root.addEventListener("click", (ev) => {
    const el = closestAction(ev.target);
    if (!el) return;
    const action = el.getAttribute("data-action");
    const id = el.getAttribute("data-id");
    const value = el.getAttribute("data-value");
    switch (action) {
      case "tab":
        showTab(el.getAttribute("data-tab"));
        render(true);
        if (ui.tab === "search") $("tp-query").focus();
        break;
      case "check":
        guarded(() => controller.checkDocument());
        break;
      case "next":
      case "prev":
        guarded(() => controller.showRelative(action === "next" ? 1 : -1, (i) => ui.filter[i.type])).then(scrollToCurrent);
        break;
      case "show":
        guarded(() => controller.showIssue(id));
        break;
      case "replace":
        guarded(() => controller.applyReplacement(id, value));
        break;
      case "replace-all":
        guarded(() => controller.replaceAll(id, value));
        break;
      case "ignore":
        guarded(() => controller.ignoreIssue(id));
        break;
      case "ignore-always":
        guarded(() => controller.ignoreAlways(id));
        break;
      case "insert":
        guarded(async () => {
          await controller.insertTerm(value);
          showMessage(`„${value}“ eingefügt.`);
        });
        break;
      case "find-in-doc":
        guarded(() => controller.findTermInDocument(el.getAttribute("data-entry")));
        break;
      case "close-hits":
        controller.searchHits = null;
        render(false);
        break;
      case "propose-open": {
        const selected = controller.getSelectedText();
        ui.proposal = { preferred: "", forbidden: selected, comment: "" };
        renderPropose();
        break;
      }
      case "propose-cancel":
        ui.proposal = null;
        renderPropose();
        break;
      case "propose-send":
        guarded(async () => {
          ui.proposal = { preferred: $("tp-p-pref").value, forbidden: $("tp-p-forb").value, comment: $("tp-p-comment").value };
          await controller.proposeTerm(ui.proposal);
          ui.proposal = null;
          renderPropose();
          showMessage("Vorschlag gesendet – danke!");
        });
        break;
      case "load-termbases":
        guarded(async () => {
          ui.serverTermbases = await controller.listServerTermbases();
          if (!controller.settings.termbaseId && ui.serverTermbases.length) controller.updateSettings({ termbaseId: ui.serverTermbases[0].id });
          showMessage(`${ui.serverTermbases.length} Termliste(n) gefunden.`);
        });
        break;
      case "sync-now":
        guarded(async () => {
          const changed = await controller.syncTermBase({ force: true });
          showMessage(changed ? "Termliste aktualisiert." : "Termliste ist aktuell.");
        });
        break;
      case "import-terms":
        guarded(async () => {
          const picked = await storage.pickTermBaseFile();
          if (picked) await controller.importTermBase(picked.text, picked.fileName, picked.token);
        });
        break;
      case "reload-terms":
        guarded(() => controller.reloadTermBase());
        break;
      case "sample-terms":
        guarded(async () => {
          const s = await storage.loadBundledSample();
          await controller.importTermBase(s.text, s.fileName, null);
        });
        break;
      case "clear-ignored":
        guarded(() => controller.clearIgnored());
        break;
      default:
        break;
    }
  });

  let searchTimer = null;
  root.addEventListener("input", (ev) => {
    if (ev.target && ev.target.id === "tp-query") {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        ui.query = ev.target.value;
        renderSearchResults();
      }, 150);
    }
  });

  root.addEventListener("change", (ev) => {
    const el = ev.target;
    if (!el || !el.getAttribute) return;
    if (el.id === "tp-bg") return controller.updateSettings({ background: !!el.checked });
    if (el.id === "tp-live-on") return controller.updateSettings({ live: !!el.checked });
    const filter = el.getAttribute("data-filter");
    if (filter) {
      ui.filter[filter] = !!el.checked;
      return render(false);
    }
    const type = el.getAttribute("data-type");
    if (type) {
      controller.updateSettings({ types: { [type]: !!el.checked } });
      return render(true);
    }
    const setting = el.getAttribute("data-setting");
    if (setting) {
      let value = el.type === "checkbox" ? !!el.checked : el.value;
      if (el.getAttribute("data-number")) {
        if (value === "") return undefined;
        const n = Number(String(value).replace(",", "."));
        if (!isFinite(n) || n < 0) return render(true);
        value = n;
      }
      if (typeof value === "string") value = value.trim();
      controller.updateSettings({ [setting]: value });
      if (setting === "termSource") render(true);
    }
    return undefined;
  });

  controller.onChange(() => render(false));
  showTab("doc");
  render(true);
  return { render, showTab };
}

module.exports = { createPanel };
