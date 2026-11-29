"use strict";

/* Weboberfläche der Terminologie-Verwaltung – ohne Framework, ohne Build-Schritt. */
(() => {
  const state = { me: null, termbases: [], tbId: null, view: "begriffe", filters: { q: "", status: "approved", category: "" } };
  const ROLE_LEVEL = { viewer: 1, editor: 2, admin: 3 };
  const ROLE_LABEL = { viewer: "Leser", editor: "Redakteur", admin: "Administrator" };
  const STATUS_LABEL = { approved: "Freigegeben", proposed: "Vorgeschlagen", rejected: "Abgelehnt" };
  const ACTION_LABEL = {
    "term.create": "Begriff angelegt",
    "term.update": "Begriff geändert",
    "term.delete": "Begriff gelöscht",
    "term.propose": "Begriff vorgeschlagen",
    "term.status.approved": "Begriff freigegeben",
    "term.status.rejected": "Begriff abgelehnt",
    "term.status.proposed": "Begriff zurückgestellt",
    "termbase.create": "Termliste angelegt",
    "termbase.update": "Termliste geändert",
    "termbase.delete": "Termliste gelöscht",
    "termbase.import": "Import",
    "allowed.update": "Erlaubte Wörter geändert",
    "user.login": "Anmeldung",
    "user.create": "Benutzer angelegt",
    "user.update": "Benutzer geändert",
    "user.delete": "Benutzer gelöscht",
    "user.password": "Passwort geändert",
    "apikey.create": "API-Schlüssel erstellt",
    "apikey.delete": "API-Schlüssel widerrufen",
  };

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => [...(root || document).querySelectorAll(sel)];
  const main = () => $("#main");

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }
  function fmtDate(iso) {
    if (!iso) return "";
    try {
      return new Date(iso).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" });
    } catch (e) {
      return iso;
    }
  }
  function hasRole(role) {
    return !!state.me && ROLE_LEVEL[state.me.role] >= ROLE_LEVEL[role];
  }
  function debounce(fn, ms) {
    let t;
    return (...a) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...a), ms);
    };
  }

  let toastTimer;
  function toast(msg, isError) {
    const el = $("#toast");
    el.textContent = msg;
    el.className = "toast" + (isError ? " error" : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), isError ? 6000 : 2500);
  }

  async function api(method, path, body) {
    const opts = { method, headers: { "X-Requested-With": "tp-web" }, credentials: "same-origin" };
    if (body !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(path, opts);
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (e) {
      data = text;
    }
    if (res.status === 401 && path !== "/api/login" && path !== "/api/me") {
      showLogin();
      throw new Error("Sitzung abgelaufen – bitte neu anmelden.");
    }
    if (!res.ok) throw new Error((data && data.error) || `Fehler ${res.status}`);
    return data;
  }

  async function guarded(fn) {
    try {
      return await fn();
    } catch (e) {
      toast(e.message, true);
      return undefined;
    }
  }

  // ---------- Dialog ----------

  let dialogHandlers = {};
  function openDialog({ title, body, actions, onOpen }) {
    const dlg = $("#dialog");
    $("#dialog-title").textContent = title;
    $("#dialog-body").innerHTML = body;
    $("#dialog-error").textContent = "";
    dialogHandlers = {};
    $("#dialog-actions").innerHTML = actions
      .map((a, i) => {
        dialogHandlers[i] = a;
        return `<button type="button" data-dlg="${i}" class="${esc(a.cls || "")}${a.left ? " left" : ""}">${esc(a.label)}</button>`;
      })
      .join("");
    if (!dlg.open) dlg.showModal();
    if (onOpen) onOpen($("#dialog-body"));
    const first = $("#dialog-body input:not([type=checkbox]):not([readonly]), #dialog-body textarea");
    if (first) first.focus();
  }
  function closeDialog() {
    $("#dialog").close();
  }
  function dialogError(msg) {
    $("#dialog-error").textContent = msg;
  }
  async function runDialogAction(a) {
    if (!a.onClick) return closeDialog();
    dialogError("");
    try {
      const keepOpen = await a.onClick($("#dialog-body"));
      if (!keepOpen) closeDialog();
    } catch (e) {
      dialogError(e.message);
    }
  }
  $("#dialog-actions").addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-dlg]");
    if (btn) runDialogAction(dialogHandlers[btn.getAttribute("data-dlg")]);
  });
  $("#dialog-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (ev.target.ownerDocument.activeElement && ev.target.ownerDocument.activeElement.tagName === "TEXTAREA") return;
    const primary = Object.values(dialogHandlers).find((a) => (a.cls || "").includes("primary"));
    if (primary) runDialogAction(primary);
  });

  // ---------- Anmeldung ----------

  function showLogin() {
    $("#app-view").classList.add("hidden");
    $("#login-view").classList.remove("hidden");
    $("#login-form [name=username]").focus();
  }

  $("#login-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    $("#login-error").textContent = "";
    try {
      await api("POST", "/api/login", { username: f.username.value, password: f.password.value });
      f.password.value = "";
      await boot();
    } catch (e) {
      $("#login-error").textContent = e.message;
    }
  });

  $("#btn-logout").addEventListener("click", async () => {
    await guarded(() => api("POST", "/api/logout"));
    state.me = null;
    showLogin();
  });

  $("#btn-password").addEventListener("click", () =>
    openDialog({
      title: "Passwort ändern",
      body: `<label>Aktuelles Passwort<input type="password" name="current" autocomplete="current-password"></label>
             <label>Neues Passwort (mind. 8 Zeichen)<input type="password" name="next" autocomplete="new-password"></label>
             <label>Neues Passwort wiederholen<input type="password" name="next2" autocomplete="new-password"></label>`,
      actions: [
        { label: "Abbrechen" },
        {
          label: "Ändern",
          cls: "primary",
          onClick: async (b) => {
            if ($("[name=next]", b).value !== $("[name=next2]", b).value) throw new Error("Die neuen Passwörter stimmen nicht überein.");
            await api("PUT", "/api/me/password", { current: $("[name=current]", b).value, next: $("[name=next]", b).value });
            toast("Passwort geändert.");
          },
        },
      ],
    })
  );

  async function boot() {
    try {
      const me = await api("GET", "/api/me");
      if (me.type !== "user") throw new Error();
      state.me = me;
    } catch (e) {
      showLogin();
      return;
    }
    $("#login-view").classList.add("hidden");
    $("#app-view").classList.remove("hidden");
    $("#user-info").textContent = `${state.me.displayName} · ${ROLE_LABEL[state.me.role]}`;
    $$("#tabs [data-role]").forEach((a) => a.classList.toggle("hidden", !hasRole(a.getAttribute("data-role"))));
    await loadTermbases();
    render();
  }

  // ---------- Termlisten-Auswahl ----------

  async function loadTermbases() {
    state.termbases = await api("GET", "/api/termbases");
    let stored = null;
    try {
      stored = Number(localStorage.getItem("tp.tb"));
    } catch (e) {
      /* ignorieren */
    }
    if (!state.termbases.some((t) => t.id === state.tbId)) {
      state.tbId = state.termbases.some((t) => t.id === stored) ? stored : state.termbases[0] ? state.termbases[0].id : null;
    }
    const sel = $("#termbase-select");
    sel.innerHTML = state.termbases.map((t) => `<option value="${t.id}" ${t.id === state.tbId ? "selected" : ""}>${esc(t.name)} (${esc(t.language)})</option>`).join("");
    sel.disabled = !state.termbases.length;
    updateBadge();
  }

  function currentTb() {
    return state.termbases.find((t) => t.id === state.tbId) || null;
  }

  function updateBadge() {
    const tb = currentTb();
    const n = tb && tb.counts ? tb.counts.proposed : 0;
    const badge = $("#proposal-badge");
    badge.textContent = n;
    badge.classList.toggle("hidden", !n);
  }

  async function refreshCounts() {
    state.termbases = await api("GET", "/api/termbases");
    updateBadge();
  }

  $("#termbase-select").addEventListener("change", (ev) => {
    state.tbId = Number(ev.target.value);
    try {
      localStorage.setItem("tp.tb", String(state.tbId));
    } catch (e) {
      /* ignorieren */
    }
    state.filters.category = "";
    updateBadge();
    render();
  });

  // ---------- Navigation ----------

  const VIEWS = {
    begriffe: renderTerms,
    vorschlaege: renderProposals,
    erlaubt: renderAllowed,
    import: renderImport,
    testen: renderTest,
    verlauf: renderAudit,
    verwaltung: renderAdmin,
  };

  function render() {
    if (!state.me) return;
    const name = (location.hash.replace(/^#\//, "") || "begriffe").split("?")[0];
    state.view = VIEWS[name] ? name : "begriffe";
    $$("#tabs a").forEach((a) => a.classList.toggle("active", a.getAttribute("data-view") === state.view));
    if (!state.tbId && state.view !== "verwaltung") {
      main().innerHTML = `<div class="card empty">Noch keine Termliste vorhanden.${hasRole("admin") ? ` <a href="#/verwaltung">Termliste anlegen</a>` : " Bitte einen Administrator, eine anzulegen."}</div>`;
      return;
    }
    guarded(() => VIEWS[state.view]());
  }
  window.addEventListener("hashchange", render);

  // ---------- Begriffe ----------

  function forbiddenChips(list) {
    return list
      .map((f) => {
        if (typeof f === "string") return `<span class="chip">${esc(f)}</span>`;
        if (f.regex) return `<span class="chip regex" title="${esc(f.message || "Regulärer Ausdruck")}">/${esc(f.regex)}/${esc(f.flags || "")}</span>`;
        return `<span class="chip" title="${esc(f.message || "")}">${esc(f.term)}</span>`;
      })
      .join("");
  }

  function flagChips(t) {
    const out = [];
    if (t.compounds) out.push("Komposita");
    if (t.caseSensitive) out.push("Groß/klein");
    if (!t.inflect) out.push("ohne Flexion");
    return out.map((f) => `<span class="chip neutral">${f}</span>`).join("");
  }

  function termRow(t) {
    const status = t.status !== "approved" ? ` <span class="chip status-${t.status}">${STATUS_LABEL[t.status]}</span>` : "";
    return `<tr class="clickable" data-id="${t.id}">
      <td>${t.preferred ? `<span class="good">${esc(t.preferred)}</span>` : `<span class="muted">– nur verbieten –</span>`}${status}</td>
      <td>${forbiddenChips(t.forbidden)}</td>
      <td class="note">${esc(t.note)}</td>
      <td>${esc(t.category)}</td>
      <td class="flags">${flagChips(t)}</td>
      <td class="meta">${fmtDate(t.updatedAt)}<br>${esc(t.updatedBy)}</td>
    </tr>`;
  }

  function termTable(terms, emptyText) {
    if (!terms.length) return `<div class="card empty">${emptyText}</div>`;
    return `<div class="table-wrap"><table>
      <thead><tr><th>Bevorzugt (Good Word)</th><th>Verboten (Bad Words)</th><th>Hinweis</th><th>Kategorie</th><th>Optionen</th><th>Geändert</th></tr></thead>
      <tbody>${terms.map(termRow).join("")}</tbody></table></div>`;
  }

  async function renderTerms() {
    const f = state.filters;
    const cats = await api("GET", `/api/termbases/${state.tbId}/categories`);
    main().innerHTML = `
      <div class="toolbar">
        <input type="search" id="q" placeholder="Suchen in bevorzugten und verbotenen Begriffen, Hinweisen …" value="${esc(f.q)}">
        <select id="f-status">
          ${["approved", "proposed", "rejected", "all"].map((s) => `<option value="${s}" ${f.status === s ? "selected" : ""}>${s === "all" ? "Alle Status" : STATUS_LABEL[s]}</option>`).join("")}
        </select>
        <select id="f-category"><option value="">Alle Kategorien</option>${cats.map((c) => `<option ${f.category === c ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>
        ${hasRole("editor") ? `<button class="primary" id="btn-new">+ Neuer Begriff</button>` : ""}
      </div>
      <div class="muted small" id="term-count"></div>
      <div id="term-list"></div>`;
    const load = async () => {
      const params = new URLSearchParams({ q: f.q, status: f.status, category: f.category });
      const terms = await api("GET", `/api/termbases/${state.tbId}/terms?${params}`);
      $("#term-count").textContent = `${terms.length} Begriff(e)`;
      $("#term-list").innerHTML = termTable(terms, f.q ? "Keine Treffer." : "Noch keine Begriffe in dieser Ansicht.");
      $$("#term-list tr[data-id]").forEach((tr) => tr.addEventListener("click", () => openTermEditor(terms.find((t) => t.id === Number(tr.getAttribute("data-id"))), load)));
    };
    $("#q").addEventListener("input", debounce((e) => ((f.q = e.target.value), guarded(load)), 250));
    $("#f-status").addEventListener("change", (e) => ((f.status = e.target.value), guarded(load)));
    $("#f-category").addEventListener("change", (e) => ((f.category = e.target.value), guarded(load)));
    if ($("#btn-new")) $("#btn-new").addEventListener("click", () => openTermEditor(null, load));
    await load();
  }

  function formatForbidden(list) {
    return list
      .map((f) => {
        if (typeof f === "string") return f;
        const base = f.regex ? `/${f.regex}/${f.flags || ""}` : f.term;
        return f.message ? `${base} | ${f.message}` : base;
      })
      .join("\n");
  }

  function parseForbidden(text) {
    return String(text || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const i = line.indexOf(" | ");
        const left = i >= 0 ? line.slice(0, i).trim() : line;
        const message = i >= 0 ? line.slice(i + 3).trim() : "";
        const re = /^\/(.+)\/([a-z]*)$/.exec(left);
        if (re) {
          const o = { regex: re[1] };
          if (re[2]) o.flags = re[2];
          if (message) o.message = message;
          return o;
        }
        return message ? { term: left, message } : left;
      });
  }

  async function openTermEditor(term, onSaved) {
    const editable = hasRole("editor");
    const t = term || { preferred: "", forbidden: [], note: "", category: "", caseSensitive: false, inflect: true, compounds: false, status: "approved" };
    const cats = await guarded(() => api("GET", `/api/termbases/${state.tbId}/categories`)) || [];
    const ro = editable ? "" : "readonly";
    const dis = editable ? "" : "disabled";
    openDialog({
      title: term ? (editable ? "Begriff bearbeiten" : "Begriff") : "Neuer Begriff",
      body: `<div class="form-grid">
        <label class="full">Bevorzugter Begriff (Good Word)<input name="preferred" value="${esc(t.preferred)}" ${ro} placeholder="z. B. Steuergerät"></label>
        <label class="full">Verbotene Begriffe (Bad Words) – einer pro Zeile
          <textarea name="forbidden" rows="4" ${ro} placeholder="Steuereinheit&#10;Controller">${esc(formatForbidden(t.forbidden))}</textarea>
          <span class="hint">Regulärer Ausdruck: <code>/muster/flags</code> · eigene Meldung anhängen mit <code> | Meldung</code></span>
        </label>
        <label class="full">Hinweis für Redakteure<textarea name="note" rows="2" ${ro}>${esc(t.note)}</textarea></label>
        <label>Kategorie<input name="category" list="cat-list" value="${esc(t.category)}" ${ro}><datalist id="cat-list">${cats.map((c) => `<option value="${esc(c)}">`).join("")}</datalist></label>
        <label>Status<select name="status" ${dis}>${Object.keys(STATUS_LABEL).map((s) => `<option value="${s}" ${t.status === s ? "selected" : ""}>${STATUS_LABEL[s]}</option>`).join("")}</select></label>
        <div class="checks full">
          <label class="inline"><input type="checkbox" name="compounds" ${t.compounds ? "checked" : ""} ${dis}> Auch in Komposita finden</label>
          <label class="inline"><input type="checkbox" name="caseSensitive" ${t.caseSensitive ? "checked" : ""} ${dis}> Groß-/Kleinschreibung beachten</label>
          <label class="inline"><input type="checkbox" name="inflect" ${t.inflect ? "checked" : ""} ${dis}> Flexionsendungen erfassen</label>
        </div>
        ${term ? `<div class="hint full">Angelegt ${fmtDate(t.createdAt)} von ${esc(t.createdBy)} · zuletzt geändert ${fmtDate(t.updatedAt)} von ${esc(t.updatedBy)}</div>` : ""}
      </div>`,
      actions: [
        ...(term && editable
          ? [
              {
                label: "Löschen",
                cls: "danger",
                left: true,
                onClick: async () => {
                  if (!confirm(`Begriff „${t.preferred || formatForbidden(t.forbidden).split("\n")[0]}“ wirklich löschen?`)) return true;
                  await api("DELETE", `/api/terms/${t.id}`);
                  toast("Begriff gelöscht.");
                  await refreshCounts();
                  await onSaved();
                },
              },
            ]
          : []),
        { label: editable ? "Abbrechen" : "Schließen" },
        ...(editable
          ? [
              {
                label: "Speichern",
                cls: "primary",
                onClick: async (b) => {
                  const data = {
                    preferred: $("[name=preferred]", b).value.trim(),
                    forbidden: parseForbidden($("[name=forbidden]", b).value),
                    note: $("[name=note]", b).value.trim(),
                    category: $("[name=category]", b).value.trim(),
                    status: $("[name=status]", b).value,
                    compounds: $("[name=compounds]", b).checked,
                    caseSensitive: $("[name=caseSensitive]", b).checked,
                    inflect: $("[name=inflect]", b).checked,
                  };
                  if (term) await api("PUT", `/api/terms/${t.id}`, data);
                  else await api("POST", `/api/termbases/${state.tbId}/terms`, data);
                  toast("Gespeichert.");
                  await refreshCounts();
                  await onSaved();
                },
              },
            ]
          : []),
      ],
    });
  }

  // ---------- Vorschläge ----------

  async function renderProposals() {
    const load = async () => {
      const terms = await api("GET", `/api/termbases/${state.tbId}/terms?status=proposed`);
      main().innerHTML = `
        <div class="info-box">Vorschläge kommen aus dem InDesign-Plugin oder von Redakteuren. Erst nach der Freigabe gelangen sie zu den Redakteuren in InDesign.</div>
        <p></p>
        ${
          terms.length
            ? `<div class="table-wrap"><table>
              <thead><tr><th>Bevorzugt</th><th>Verboten</th><th>Hinweis / Kommentar</th><th>Von</th>${hasRole("editor") ? "<th></th>" : ""}</tr></thead>
              <tbody>${terms
                .map(
                  (t) => `<tr data-id="${t.id}">
                    <td class="good">${esc(t.preferred) || '<span class="muted">–</span>'}</td>
                    <td>${forbiddenChips(t.forbidden)}</td>
                    <td class="note">${esc(t.note)}</td>
                    <td class="meta">${esc(t.createdBy)}<br>${fmtDate(t.createdAt)}</td>
                    ${
                      hasRole("editor")
                        ? `<td class="flags"><button class="small primary" data-act="approve">Freigeben</button> <button class="small" data-act="edit">Bearbeiten</button> <button class="small danger" data-act="reject">Ablehnen</button></td>`
                        : ""
                    }
                  </tr>`
                )
                .join("")}</tbody></table></div>`
            : `<div class="card empty">Keine offenen Vorschläge.</div>`
        }`;
      $$("#main tr[data-id] button").forEach((btn) =>
        btn.addEventListener("click", () =>
          guarded(async () => {
            const id = Number(btn.closest("tr").getAttribute("data-id"));
            const act = btn.getAttribute("data-act");
            if (act === "edit") return openTermEditor(terms.find((t) => t.id === id), load);
            await api("PUT", `/api/terms/${id}`, { status: act === "approve" ? "approved" : "rejected" });
            toast(act === "approve" ? "Freigegeben." : "Abgelehnt.");
            await refreshCounts();
            await load();
          })
        )
      );
    };
    await load();
  }

  // ---------- Erlaubte Wörter ----------

  async function renderAllowed() {
    const { words } = await api("GET", `/api/termbases/${state.tbId}/allowed`);
    const editable = hasRole("editor");
    main().innerHTML = `<div class="card">
      <h3>Erlaubte Wörter (eigenes Wörterbuch)</h3>
      <p class="muted small">Diese Wörter meldet die Rechtschreibprüfung im Plugin nicht als Fehler – z. B. Produktnamen und Abkürzungen. Bevorzugte Begriffe sind automatisch erlaubt. Ein Wort pro Zeile.</p>
      <textarea id="allowed" rows="16" ${editable ? "" : "readonly"}>${esc(words.join("\n"))}</textarea>
      <div class="toolbar"><span class="muted small" id="allowed-count">${words.length} Wörter</span><span class="spacer"></span>${editable ? `<button class="primary" id="btn-save-allowed">Speichern</button>` : ""}</div>
    </div>`;
    if (editable) {
      $("#btn-save-allowed").addEventListener("click", () =>
        guarded(async () => {
          const list = $("#allowed").value.split(/\r?\n/);
          const res = await api("PUT", `/api/termbases/${state.tbId}/allowed`, { words: list });
          $("#allowed").value = res.words.join("\n");
          $("#allowed-count").textContent = `${res.words.length} Wörter`;
          toast("Gespeichert.");
        })
      );
    }
  }

  // ---------- Import / Export ----------

  async function renderImport() {
    const tb = currentTb();
    const origin = location.origin;
    main().innerHTML = `
      ${
        hasRole("editor")
          ? `<div class="card">
        <h3>Importieren</h3>
        <p class="muted small">CSV (z. B. aus Excel, „CSV UTF-8“) mit den Spalten <code>bevorzugt;verboten;hinweis;kompositum;gross_klein;flexion;kategorie</code> – mehrere verbotene Begriffe mit <code>|</code> trennen. Oder JSON im Plugin-Format.</p>
        <div class="toolbar">
          <input type="file" id="import-file" accept=".csv,.json,.txt,.tsv">
          <label class="inline"><input type="radio" name="mode" value="merge" checked> Zusammenführen (gleiche bevorzugte Begriffe werden aktualisiert)</label>
          ${hasRole("admin") ? `<label class="inline"><input type="radio" name="mode" value="replace"> Termliste ersetzen</label>` : ""}
          <button class="primary" id="btn-import">Importieren</button>
        </div>
        <div id="import-result"></div>
      </div>`
          : ""
      }
      <div class="card">
        <h3>Exportieren</h3>
        <div class="toolbar">
          <a class="btn" href="/api/termbases/${state.tbId}/export?format=csv">CSV herunterladen</a>
          <a class="btn" href="/api/termbases/${state.tbId}/export?download=1">JSON herunterladen</a>
        </div>
        <p class="muted small">Exportiert werden nur freigegebene Begriffe und die erlaubten Wörter.</p>
      </div>
      <div class="card">
        <h3>InDesign-Plugin verbinden</h3>
        <p>Im Plugin unter <b>Einstellungen → Termliste → Zentrale Datenbank</b> eintragen:</p>
        <table>
          <tr><td>Server</td><td><code>${esc(origin)}</code></td></tr>
          <tr><td>Termliste</td><td><code>${esc(tb ? tb.name : "")}</code> (ID <code>${state.tbId}</code>) – auswählbar im Plugin</td></tr>
          <tr><td>API-Schlüssel</td><td>${hasRole("admin") ? `unter <a href="#/verwaltung">Verwaltung → API-Schlüssel</a> erstellen` : "beim Administrator erfragen"}</td></tr>
        </table>
        <p class="muted small">Aktuelle Revision: ${tb ? tb.revision : "–"} – das Plugin lädt die Liste automatisch neu, sobald sich die Revision ändert.</p>
      </div>`;
    if ($("#btn-import")) {
      $("#btn-import").addEventListener("click", () =>
        guarded(async () => {
          const file = $("#import-file").files[0];
          if (!file) throw new Error("Bitte eine Datei auswählen.");
          const mode = $("input[name=mode]:checked").value;
          if (mode === "replace" && !confirm("Alle Begriffe und erlaubten Wörter dieser Termliste werden ersetzt. Fortfahren?")) return;
          const r = await api("POST", `/api/termbases/${state.tbId}/import`, { text: await file.text(), fileName: file.name, mode });
          $("#import-result").innerHTML = `<div class="info-box">${r.added} neu, ${r.updated} aktualisiert, ${r.allowedAdded} erlaubte Wörter hinzugefügt.${
            r.warnings.length ? `<br><b>${r.warnings.length} Hinweis(e):</b><br>${r.warnings.slice(0, 20).map(esc).join("<br>")}` : ""
          }</div>`;
          await refreshCounts();
          toast("Import abgeschlossen.");
        })
      );
    }
  }

  // ---------- Testen ----------

  async function renderTest() {
    let saved = "";
    try {
      saved = sessionStorage.getItem("tp.test") || "";
    } catch (e) {
      /* ignorieren */
    }
    main().innerHTML = `<div class="card">
      <h3>Text gegen die Termliste prüfen</h3>
      <p class="muted small">Zeigt, was das InDesign-Plugin mit den aktuell freigegebenen Begriffen melden würde (nur Terminologie, ohne Rechtschreibprüfung).</p>
      <textarea id="test-text" rows="8" placeholder="Beispieltext einfügen …">${esc(saved || "Der Controller wird über die Motorsteuereinheit angesteuert. Downloaden Sie die Software und schicken Sie uns eine Email.")}</textarea>
      <div class="toolbar"><button class="primary" id="btn-test">Prüfen</button><span class="muted small" id="test-count"></span></div>
      <div id="test-result"></div>
    </div>`;
    const run = async () => {
      const text = $("#test-text").value;
      try {
        sessionStorage.setItem("tp.test", text);
      } catch (e) {
        /* ignorieren */
      }
      const hits = await api("POST", `/api/termbases/${state.tbId}/test`, { text });
      let html = "";
      let pos = 0;
      hits.forEach((h) => {
        if (h.offset < pos) return;
        html += esc(text.slice(pos, h.offset)) + `<mark title="${esc(h.message)}">${esc(text.slice(h.offset, h.offset + h.length))}</mark>`;
        pos = h.offset + h.length;
      });
      html += esc(text.slice(pos));
      $("#test-count").textContent = `${hits.length} Treffer`;
      $("#test-result").innerHTML = `<div class="test-output">${html}</div>
        <ol class="result-list">${hits.map((h) => `<li><b>${esc(h.matched)}</b>${h.replacement ? ` → <span class="good">${esc(h.replacement)}</span>` : ""} <span class="muted">${esc(h.message)}</span></li>`).join("")}</ol>`;
    };
    $("#btn-test").addEventListener("click", () => guarded(run));
    await run();
  }

  // ---------- Verlauf ----------

  function auditDetails(a) {
    const d = a.details || {};
    if (d.after) return esc(d.after.preferred || (d.after.forbidden || []).join(", "));
    if (d.preferred !== undefined) return esc(d.preferred || (d.forbidden || []).map((f) => (typeof f === "string" ? f : f.term || f.regex)).join(", "));
    if (a.action === "termbase.import") return esc(`${d.fileName || ""}: ${d.added} neu, ${d.updated} aktualisiert`);
    if (d.username) return esc(d.username + (d.role ? ` (${ROLE_LABEL[d.role] || d.role})` : ""));
    if (d.name) return esc(d.name);
    if (d.count !== undefined) return `${d.count} Wörter`;
    return "";
  }

  async function renderAudit() {
    const entries = await api("GET", `/api/audit?termbase=${state.tbId}&limit=300`);
    main().innerHTML = entries.length
      ? `<div class="table-wrap"><table><thead><tr><th>Zeit</th><th>Benutzer</th><th>Aktion</th><th>Details</th></tr></thead><tbody>${entries
          .map((a) => `<tr><td class="meta">${fmtDate(a.at)}</td><td>${esc(a.actor)}</td><td>${esc(ACTION_LABEL[a.action] || a.action)}</td><td>${auditDetails(a)}</td></tr>`)
          .join("")}</tbody></table></div>`
      : `<div class="card empty">Noch keine Einträge.</div>`;
  }

  // ---------- Verwaltung ----------

  async function renderAdmin() {
    if (!hasRole("admin")) {
      main().innerHTML = `<div class="card empty">Nur für Administratoren.</div>`;
      return;
    }
    const [users, keys] = await Promise.all([api("GET", "/api/users"), api("GET", "/api/apikeys")]);
    state.termbases = await api("GET", "/api/termbases");
    main().innerHTML = `
      <div class="card">
        <div class="toolbar"><h3>Termlisten</h3><span class="spacer"></span><button class="primary" id="btn-new-tb">+ Neue Termliste</button></div>
        ${
          state.termbases.length
            ? `<div class="table-wrap"><table><thead><tr><th>Name</th><th>Sprache</th><th>Begriffe</th><th>Vorschläge</th><th>ID / Revision</th><th></th></tr></thead><tbody>${state.termbases
                .map(
                  (t) => `<tr data-id="${t.id}"><td><b>${esc(t.name)}</b><div class="muted small">${esc(t.description)}</div></td><td>${esc(t.language)}</td><td>${t.counts.approved}</td><td>${t.counts.proposed}</td><td class="meta">${t.id} / ${t.revision}</td>
                  <td class="flags"><button class="small" data-act="edit-tb">Bearbeiten</button> <button class="small danger" data-act="del-tb">Löschen</button></td></tr>`
                )
                .join("")}</tbody></table></div>`
            : `<div class="empty">Noch keine Termliste.</div>`
        }
      </div>
      <div class="card">
        <div class="toolbar"><h3>Benutzer</h3><span class="spacer"></span><button class="primary" id="btn-new-user">+ Neuer Benutzer</button></div>
        <div class="table-wrap"><table><thead><tr><th>Benutzername</th><th>Name</th><th>Rolle</th><th>Status</th><th></th></tr></thead><tbody>${users
          .map(
            (u) => `<tr data-id="${u.id}"><td>${esc(u.username)}</td><td>${esc(u.displayName)}</td><td>${ROLE_LABEL[u.role]}</td><td>${u.active ? "aktiv" : '<span class="muted">deaktiviert</span>'}</td>
            <td class="flags"><button class="small" data-act="edit-user">Bearbeiten</button> ${u.username === state.me.username ? "" : `<button class="small danger" data-act="del-user">Löschen</button>`}</td></tr>`
          )
          .join("")}</tbody></table></div>
        <p class="muted small">Leser: nur ansehen · Redakteur: Begriffe bearbeiten, Vorschläge freigeben, importieren · Administrator: zusätzlich Termlisten, Benutzer und API-Schlüssel</p>
      </div>
      <div class="card">
        <div class="toolbar"><h3>API-Schlüssel (für das InDesign-Plugin)</h3><span class="spacer"></span><button class="primary" id="btn-new-key">+ Neuer Schlüssel</button></div>
        ${
          keys.length
            ? `<div class="table-wrap"><table><thead><tr><th>Name</th><th>Schlüssel</th><th>Vorschläge</th><th>Erstellt</th><th>Zuletzt benutzt</th><th></th></tr></thead><tbody>${keys
                .map(
                  (k) => `<tr data-id="${k.id}"><td>${esc(k.name)}</td><td><code>${esc(k.prefix)}…</code></td><td>${k.canPropose ? "erlaubt" : "nein"}</td><td class="meta">${fmtDate(k.createdAt)}</td><td class="meta">${fmtDate(k.lastUsedAt) || "–"}</td>
                  <td><button class="small danger" data-act="del-key">Widerrufen</button></td></tr>`
                )
                .join("")}</tbody></table></div>`
            : `<div class="empty">Noch kein Schlüssel. Ohne Schlüssel kann das Plugin die Termliste nicht laden (außer der Server läuft mit PUBLIC_READ).</div>`
        }
      </div>`;

    const reload = async () => {
      await loadTermbases();
      await renderAdmin();
    };
    $("#btn-new-tb").addEventListener("click", () => termbaseDialog(null, reload));
    $("#btn-new-user").addEventListener("click", () => userDialog(null, reload));
    $("#btn-new-key").addEventListener("click", () => keyDialog(reload));
    $$("#main button[data-act]").forEach((btn) =>
      btn.addEventListener("click", () =>
        guarded(async () => {
          const id = Number(btn.closest("tr").getAttribute("data-id"));
          const act = btn.getAttribute("data-act");
          if (act === "edit-tb") return termbaseDialog(state.termbases.find((t) => t.id === id), reload);
          if (act === "del-tb") {
            const tb = state.termbases.find((t) => t.id === id);
            const typed = prompt(`Termliste „${tb.name}“ mit allen ${tb.counts.approved + tb.counts.proposed + tb.counts.rejected} Begriffen endgültig löschen?\nZur Bestätigung den Namen eingeben:`);
            if (typed !== tb.name) return;
            await api("DELETE", `/api/termbases/${id}`);
            toast("Termliste gelöscht.");
            return reload();
          }
          if (act === "edit-user") return userDialog(users.find((u) => u.id === id), reload);
          if (act === "del-user") {
            const u = users.find((x) => x.id === id);
            if (!confirm(`Benutzer „${u.username}“ löschen?`)) return;
            await api("DELETE", `/api/users/${id}`);
            toast("Benutzer gelöscht.");
            return reload();
          }
          if (act === "del-key") {
            const k = keys.find((x) => x.id === id);
            if (!confirm(`API-Schlüssel „${k.name}“ widerrufen? Plugins mit diesem Schlüssel verlieren sofort den Zugriff.`)) return;
            await api("DELETE", `/api/apikeys/${id}`);
            toast("Schlüssel widerrufen.");
            return reload();
          }
          return undefined;
        })
      )
    );
  }

  function termbaseDialog(tb, onSaved) {
    const t = tb || { name: "", language: "de-DE", description: "" };
    openDialog({
      title: tb ? "Termliste bearbeiten" : "Neue Termliste",
      body: `<label>Name<input name="name" value="${esc(t.name)}" placeholder="z. B. Handbücher Produkt X"></label>
        <label>Sprache (Code)<input name="language" value="${esc(t.language)}" placeholder="de-DE"></label>
        <label>Beschreibung<textarea name="description" rows="2">${esc(t.description)}</textarea></label>`,
      actions: [
        { label: "Abbrechen" },
        {
          label: "Speichern",
          cls: "primary",
          onClick: async (b) => {
            const data = { name: $("[name=name]", b).value, language: $("[name=language]", b).value, description: $("[name=description]", b).value };
            const saved = tb ? await api("PUT", `/api/termbases/${tb.id}`, data) : await api("POST", "/api/termbases", data);
            if (!tb) {
              state.tbId = saved.id;
              try {
                localStorage.setItem("tp.tb", String(saved.id));
              } catch (e) {
                /* ignorieren */
              }
            }
            toast("Gespeichert.");
            await onSaved();
          },
        },
      ],
    });
  }

  function userDialog(user, onSaved) {
    const u = user || { username: "", displayName: "", role: "editor", active: true };
    openDialog({
      title: user ? `Benutzer „${user.username}“` : "Neuer Benutzer",
      body: `<div class="form-grid">
        <label>Benutzername<input name="username" value="${esc(u.username)}" ${user ? "readonly" : ""} autocomplete="off"></label>
        <label>Anzeigename<input name="displayName" value="${esc(u.displayName)}"></label>
        <label>Rolle<select name="role">${Object.keys(ROLE_LABEL).map((r) => `<option value="${r}" ${u.role === r ? "selected" : ""}>${ROLE_LABEL[r]}</option>`).join("")}</select></label>
        <label>${user ? "Neues Passwort (leer = unverändert)" : "Passwort (mind. 8 Zeichen)"}<input name="password" type="password" autocomplete="new-password"></label>
        ${user ? `<label class="inline full"><input type="checkbox" name="active" ${u.active ? "checked" : ""}> Konto aktiv</label>` : ""}
      </div>`,
      actions: [
        { label: "Abbrechen" },
        {
          label: "Speichern",
          cls: "primary",
          onClick: async (b) => {
            const data = { displayName: $("[name=displayName]", b).value, role: $("[name=role]", b).value };
            const pw = $("[name=password]", b).value;
            if (user) {
              data.active = $("[name=active]", b).checked;
              if (pw) data.password = pw;
              await api("PUT", `/api/users/${user.id}`, data);
            } else {
              await api("POST", "/api/users", Object.assign(data, { username: $("[name=username]", b).value, password: pw }));
            }
            toast("Gespeichert.");
            await onSaved();
          },
        },
      ],
    });
  }

  function keyDialog(onSaved) {
    openDialog({
      title: "Neuer API-Schlüssel",
      body: `<label>Name (wofür?)<input name="name" placeholder="z. B. InDesign-Plugin Redaktion"></label>
        <label class="inline"><input type="checkbox" name="canPropose" checked> Darf Begriffe vorschlagen</label>`,
      actions: [
        { label: "Abbrechen" },
        {
          label: "Erstellen",
          cls: "primary",
          onClick: async (b) => {
            const r = await api("POST", "/api/apikeys", { name: $("[name=name]", b).value, canPropose: $("[name=canPropose]", b).checked });
            await onSaved();
            openDialog({
              title: "API-Schlüssel erstellt",
              body: `<p>Diesen Schlüssel im InDesign-Plugin eintragen. <b>Er wird nur jetzt angezeigt.</b></p><div class="key-box">${esc(r.key)}</div>`,
              actions: [
                {
                  label: "Kopieren",
                  onClick: async () => {
                    await navigator.clipboard.writeText(r.key);
                    toast("Kopiert.");
                    return true;
                  },
                },
                { label: "Fertig", cls: "primary" },
              ],
            });
            return true;
          },
        },
      ],
    });
  }

  boot();
})();
