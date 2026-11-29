"use strict";

/**
 * Client für den zentralen Terminologie-Server (Ordner server/).
 * Das Plugin liest Termlisten mit einem API-Schlüssel und kann Begriffe vorschlagen.
 */

function baseUrl(url) {
  const b = String(url || "").trim().replace(/\/+$/, "");
  if (!b) throw new Error("Keine Server-Adresse für die Terminologie-Datenbank eingetragen.");
  if (!/^https?:\/\//i.test(b)) throw new Error("Die Server-Adresse muss mit http:// oder https:// beginnen.");
  return b;
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("Der Terminologie-Server antwortet nicht.")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function createTermServerClient({ url, apiKey, fetchImpl, timeoutMs }) {
  const doFetch = fetchImpl || (typeof fetch !== "undefined" ? fetch : null);
  if (!doFetch) throw new Error("fetch() ist nicht verfügbar.");

  async function request(method, path, body) {
    const headers = { Accept: "application/json" };
    if (apiKey) headers.Authorization = "Bearer " + apiKey;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let res;
    try {
      res = await withTimeout(doFetch(baseUrl(url) + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }), timeoutMs || 15000);
    } catch (e) {
      throw new Error(e && /antwortet nicht|Server-Adresse/.test(e.message) ? e.message : "Terminologie-Server nicht erreichbar: " + (e && e.message ? e.message : e));
    }
    let data = null;
    try {
      data = await res.json();
    } catch (e) {
      data = null;
    }
    if (res.status === 401) throw new Error("Terminologie-Server: API-Schlüssel fehlt oder ist ungültig.");
    if (res.status === 403) throw new Error("Terminologie-Server: keine Berechtigung" + (data && data.error ? ` (${data.error})` : "."));
    if (res.status === 404) throw new Error("Terminologie-Server: Termliste nicht gefunden.");
    if (!res.ok) throw new Error(`Terminologie-Server: ${(data && data.error) || "Fehler " + res.status}`);
    return data;
  }

  return {
    /** @returns {Promise<Array<{id,name,language,revision}>>} */
    listTermbases: () => request("GET", "/api/termbases"),
    /** @returns {Promise<number>} */
    getRevision: async (termbaseId) => (await request("GET", `/api/termbases/${encodeURIComponent(termbaseId)}/revision`)).revision,
    /** Termliste im Plugin-Format (nur freigegebene Begriffe). */
    exportTermbase: (termbaseId) => request("GET", `/api/termbases/${encodeURIComponent(termbaseId)}/export`),
    /** Begriff vorschlagen – erscheint in der Weboberfläche unter „Vorschläge“. */
    propose: (termbaseId, proposal) => request("POST", `/api/termbases/${encodeURIComponent(termbaseId)}/proposals`, proposal),
  };
}

module.exports = { createTermServerClient };
