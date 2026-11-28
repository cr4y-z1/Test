"use strict";

/**
 * Client für die LanguageTool-HTTP-API (/v2/check).
 * Funktioniert mit dem öffentlichen Dienst (api.languagetool.org),
 * LanguageTool Premium und einem selbst betriebenen LanguageTool-Server.
 */

function buildCheckUrl(serverUrl) {
  const base = String(serverUrl || "").trim().replace(/\/+$/, "");
  if (!base) throw new Error("Keine LanguageTool-Server-Adresse konfiguriert.");
  if (/\/v2\/check$/.test(base)) return base;
  if (/\/v2$/.test(base)) return base + "/check";
  return base + "/v2/check";
}

function encodeForm(params) {
  return Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== "")
    .map((k) => encodeURIComponent(k) + "=" + encodeURIComponent(String(params[k])))
    .join("&");
}

function withTimeout(promise, ms, label) {
  if (!ms) return promise;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} hat nach ${Math.round(ms / 1000)} s nicht geantwortet.`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function normalizeMatch(m) {
  const rule = m.rule || {};
  const category = rule.category || {};
  return {
    offset: m.offset,
    length: m.length,
    message: m.message || rule.description || "",
    shortMessage: m.shortMessage || "",
    replacements: (m.replacements || []).slice(0, 6).map((r) => r.value),
    ruleId: rule.id || "",
    ruleDescription: rule.description || "",
    issueType: rule.issueType || "",
    categoryId: category.id || "",
    categoryName: category.name || "",
  };
}

/**
 * @param {object} opts
 * @param {string} opts.serverUrl
 * @param {string} opts.text
 * @param {string} opts.language   z. B. "de-DE"
 * @param {Function} [opts.fetchImpl]
 */
async function checkText(opts) {
  const fetchImpl = opts.fetchImpl || (typeof fetch !== "undefined" ? fetch : null);
  if (!fetchImpl) throw new Error("fetch() ist nicht verfügbar.");
  const body = encodeForm({
    text: opts.text,
    language: opts.language || "de-DE",
    motherTongue: opts.motherTongue,
    level: opts.picky ? "picky" : undefined,
    disabledRules: opts.disabledRules,
    enabledRules: opts.enabledRules,
    username: opts.username,
    apiKey: opts.apiKey,
  });
  const res = await withTimeout(
    fetchImpl(buildCheckUrl(opts.serverUrl), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", Accept: "application/json" },
      body,
    }),
    opts.timeoutMs || 30000,
    "LanguageTool"
  );
  if (!res.ok) {
    let detail = "";
    try {
      detail = (await res.text()).slice(0, 300);
    } catch (e) {
      /* ignorieren */
    }
    if (res.status === 429) throw new Error("LanguageTool: Anfragelimit erreicht (HTTP 429). Prüfintervall erhöhen oder eigenen Server nutzen.");
    if (res.status === 413) throw new Error("LanguageTool: Text zu lang (HTTP 413). „Max. Zeichen pro Anfrage“ verringern.");
    throw new Error(`LanguageTool: HTTP ${res.status} ${detail}`.trim());
  }
  const json = await res.json();
  return (json.matches || []).map(normalizeMatch);
}

/** Serialisiert Anfragen und hält einen Mindestabstand ein (Rate-Limit des öffentlichen Dienstes). */
class Throttle {
  constructor(minIntervalMs) {
    this.minIntervalMs = minIntervalMs || 0;
    this.last = 0;
    this.chain = Promise.resolve();
  }
  run(fn) {
    const next = this.chain.then(async () => {
      const wait = this.last + this.minIntervalMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      try {
        return await fn();
      } finally {
        this.last = Date.now();
      }
    });
    this.chain = next.catch(() => {});
    return next;
  }
}

module.exports = { checkText, buildCheckUrl, encodeForm, normalizeMatch, Throttle };
