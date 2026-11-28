"use strict";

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

function createPanel(root, controller, storage) {
  const ui = { filter: {}, showSettings: false, error: "" };
  Object.keys(ISSUE_TYPES).forEach((t) => (ui.filter[t] = true));

  root.innerHTML = `
    <div class="toolbar">
      <button class="primary" data-action="check">Dokument prüfen</button>
      <button data-action="prev" title="Vorherige Fundstelle im Dokument auswählen">◀</button>
      <button data-action="next" title="Nächste Fundstelle im Dokument auswählen">▶</button>
      <span class="spacer"></span>
      <button data-action="toggle-settings" id="tp-settings-btn">Einstellungen</button>
    </div>
    <div class="row">
      <label class="check"><input type="checkbox" id="tp-bg"> Im Hintergrund prüfen</label>
    </div>
    <div class="status" id="tp-status"></div>
    <div class="filters" id="tp-filters"></div>
    <div class="list" id="tp-list"></div>
    <div class="settings hidden" id="tp-settings"></div>
  `;
  const $ = (id) => root.querySelector("#" + id);

  // ---------- Rendering ----------

  function renderStatus() {
    const s = controller.status;
    const doc = controller.activeDocName ? `<span class="doc">${esc(controller.activeDocName)}</span> · ` : "";
    $("tp-status").className = "status " + s.state;
    $("tp-status").innerHTML = doc + esc(ui.error || s.message);
    $("tp-bg").checked = !!controller.settings.background;
  }

  function renderFilters() {
    const counts = controller.countsByType();
    $("tp-filters").innerHTML = Object.keys(ISSUE_TYPES)
      .filter((t) => controller.settings.types[t])
      .map(
        (t) => `<label class="chip type-${t} ${ui.filter[t] ? "on" : ""}">
          <input type="checkbox" data-filter="${t}" ${ui.filter[t] ? "checked" : ""}>
          ${esc(ISSUE_TYPES[t].label)} <b>${counts[t]}</b></label>`
      )
      .join("");
  }

  function renderIssue(i) {
    const type = ISSUE_TYPES[i.type];
    const repl = i.replacements
      .slice(0, 4)
      .map((r) => `<button class="repl" data-action="replace" data-id="${i.id}" data-value="${esc(r)}" title="Ersetzen durch „${esc(r)}“">${visibleChars(r)}</button>`)
      .join("");
    const all =
      i.replacements.length && (i.type === "terminology" || i.type === "spelling")
        ? `<button class="link" data-action="replace-all" data-id="${i.id}" data-value="${esc(i.replacements[0])}" title="Alle gleichen Stellen im Dokument ersetzen">Alle ersetzen</button>`
        : "";
    const always = i.type === "spelling" ? "Zum Wörterbuch" : "Immer ignorieren";
    const current = i.id === controller.currentIssueId ? " current" : "";
    return `<div class="issue type-${i.type}${current}" data-id="${i.id}">
      <div class="head"><span class="badge">${esc(type.label)}</span><span class="where">${esc(i.unitLabel || "")}</span></div>
      <div class="ctx" data-action="show" data-id="${i.id}" title="Im Dokument anzeigen">${esc(i.context.before)}<span class="hit">${visibleChars(i.context.text)}</span>${esc(i.context.after)}</div>
      <div class="msg">${esc(i.message)}</div>
      <div class="actions">${repl}${all}
        <span class="spacer"></span>
        <button class="link" data-action="ignore" data-id="${i.id}">Ignorieren</button>
        <button class="link" data-action="ignore-always" data-id="${i.id}">${always}</button>
      </div>
    </div>`;
  }

  function renderList() {
    const issues = controller.getIssues().filter((i) => ui.filter[i.type]);
    if (!issues.length) {
      const hasDoc = controller.activeDocId != null;
      $("tp-list").innerHTML = `<div class="empty">${hasDoc ? "Keine offenen Hinweise." : "Öffne ein Dokument, um es zu prüfen."}</div>`;
      return;
    }
    const more = issues.length > MAX_RENDERED ? `<div class="empty">… und ${issues.length - MAX_RENDERED} weitere. Filter verwenden.</div>` : "";
    $("tp-list").innerHTML = issues.slice(0, MAX_RENDERED).map(renderIssue).join("") + more;
  }

  function scrollToCurrent() {
    const el = [...root.querySelectorAll(".issue")].find((n) => n.getAttribute("data-id") === controller.currentIssueId);
    if (el && el.scrollIntoView) {
      try {
        el.scrollIntoView({ block: "nearest" });
      } catch (e) {
        /* ältere UXP-Versionen */
      }
    }
  }

  function renderSettings() {
    const s = controller.settings;
    const tb = controller.termBaseInfo;
    const typeBoxes = Object.keys(ISSUE_TYPES)
      .map((t) => `<label class="check"><input type="checkbox" data-type="${t}" ${s.types[t] ? "checked" : ""}> ${esc(ISSUE_TYPES[t].label)}</label>`)
      .join("");
    const langs = LANGUAGES.map(([v, l]) => `<option value="${v}" ${s.language === v ? "selected" : ""}>${esc(l)}</option>`).join("");
    const warnings = tb.warnings.length ? `<div class="warn">${tb.warnings.slice(0, 5).map(esc).join("<br>")}</div>` : "";
    $("tp-settings").innerHTML = `
      <h3>Termliste</h3>
      <div class="info">${tb.entries ? `${tb.entries} Einträge${tb.fileName ? " aus „" + esc(tb.fileName) + "“" : ""}${tb.linked ? " (verknüpft)" : ""}` : "Keine Termliste geladen."}</div>
      ${warnings}
      <div class="row">
        <button data-action="import-terms">Importieren (JSON/CSV) …</button>
        <button data-action="reload-terms">Neu laden</button>
        <button data-action="sample-terms">Beispiel</button>
      </div>

      <h3>Prüfungen</h3>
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
      <div class="info">${controller.ignoredKeys.size} ignorierte Wörter/Regeln.</div>
      <div class="row"><button data-action="clear-ignored">Ignorierliste leeren</button></div>
    `;
  }

  // Die Einstellungen werden nur bei Bedarf neu aufgebaut – sonst würde jede
  // Statusmeldung der Hintergrundprüfung Eingaben im Formular überschreiben.
  function render(includeSettings) {
    renderStatus();
    renderFilters();
    renderList();
    if (includeSettings && ui.showSettings) renderSettings();
  }

  // ---------- Ereignisse ----------

  async function guarded(fn) {
    ui.error = "";
    try {
      await fn();
    } catch (e) {
      ui.error = e && e.message ? e.message : String(e);
    }
    render(true);
  }

  function closestAction(node) {
    let el = node;
    while (el && el !== root) {
      if (el.getAttribute && el.getAttribute("data-action")) return el;
      el = el.parentNode;
    }
    return null;
  }

  root.addEventListener("click", (ev) => {
    const el = closestAction(ev.target);
    if (!el) return;
    const action = el.getAttribute("data-action");
    const id = el.getAttribute("data-id");
    const value = el.getAttribute("data-value");
    switch (action) {
      case "check":
        guarded(() => controller.checkDocument());
        break;
      case "next":
      case "prev":
        guarded(() => controller.showRelative(action === "next" ? 1 : -1, (i) => ui.filter[i.type])).then(scrollToCurrent);
        break;
      case "toggle-settings":
        ui.showSettings = !ui.showSettings;
        $("tp-settings").className = "settings" + (ui.showSettings ? "" : " hidden");
        $("tp-list").className = "list" + (ui.showSettings ? " hidden" : "");
        $("tp-filters").className = "filters" + (ui.showSettings ? " hidden" : "");
        $("tp-settings-btn").textContent = ui.showSettings ? "Zurück zur Liste" : "Einstellungen";
        render(true);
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

  root.addEventListener("change", (ev) => {
    const el = ev.target;
    if (!el || !el.getAttribute) return;
    if (el.id === "tp-bg") return controller.updateSettings({ background: !!el.checked });
    const filter = el.getAttribute("data-filter");
    if (filter) {
      ui.filter[filter] = !!el.checked;
      return render();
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
        const n = Number(String(value).replace(",", "."));
        if (!isFinite(n) || n < 0) return render();
        value = n;
      }
      if (typeof value === "string") value = value.trim();
      controller.updateSettings({ [setting]: value });
    }
  });

  controller.onChange(() => render(false));
  render(true);
  return { render };
}

module.exports = { createPanel };
