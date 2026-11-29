"use strict";

/**
 * Persistenz für Einstellungen, Termliste und Ignorierliste.
 * Einstellungen liegen im localStorage, Termliste/Ignorierliste im
 * Datenordner des Plugins (Fallback: localStorage).
 */

const DEFAULT_SETTINGS = {
  // Termliste: "server" = zentrale Datenbank, "file" = lokale Datei
  termSource: "server",
  termServerUrl: "",
  termApiKey: "",
  termbaseId: null,
  syncMinutes: 5,
  proposerName: "",
  // Live-Modus (Textrahmen am Cursor)
  live: true,
  liveIntervalMs: 1000,
  // Sprachprüfung (LanguageTool)
  serverUrl: "https://api.languagetool.org",
  language: "de-DE",
  picky: false,
  username: "",
  apiKey: "",
  disabledRules: "",
  maxChars: 10000,
  minRequestIntervalMs: 3500,
  background: true,
  intervalSec: 4,
  includeTables: true,
  includeFootnotes: true,
  types: { terminology: true, spelling: true, grammar: true, typography: true, style: false },
};

const KEY_SETTINGS = "tp.settings";
const KEY_TERMBASE_META = "tp.termbase.meta";
const FILE_TERMBASE = "termbase.txt";
const FILE_IGNORED = "ignored.json";
const FILE_SERVER_CACHE = "termbase-server.json";

function mergeSettings(stored) {
  const s = Object.assign({}, DEFAULT_SETTINGS, stored || {});
  s.types = Object.assign({}, DEFAULT_SETTINGS.types, (stored && stored.types) || {});
  return s;
}

function safeLocalStorage() {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch (e) {
    /* nicht verfügbar */
  }
  const mem = {};
  return {
    getItem: (k) => (k in mem ? mem[k] : null),
    setItem: (k, v) => {
      mem[k] = String(v);
    },
    removeItem: (k) => {
      delete mem[k];
    },
  };
}

function createStorage(uxp) {
  const ls = safeLocalStorage();
  const fs = uxp && uxp.storage ? uxp.storage.localFileSystem : null;

  async function writeDataFile(name, text) {
    if (fs) {
      try {
        const folder = await fs.getDataFolder();
        const file = await folder.createFile(name, { overwrite: true });
        await file.write(text);
        return;
      } catch (e) {
        /* Fallback */
      }
    }
    ls.setItem("tp.file." + name, text);
  }

  async function readDataFile(name) {
    if (fs) {
      try {
        const folder = await fs.getDataFolder();
        const entry = await folder.getEntry(name);
        return await entry.read();
      } catch (e) {
        /* Fallback */
      }
    }
    return ls.getItem("tp.file." + name);
  }

  function getMeta() {
    try {
      return JSON.parse(ls.getItem(KEY_TERMBASE_META) || "{}");
    } catch (e) {
      return {};
    }
  }

  return {
    loadSettings() {
      try {
        return mergeSettings(JSON.parse(ls.getItem(KEY_SETTINGS) || "null"));
      } catch (e) {
        return mergeSettings(null);
      }
    },
    saveSettings(settings) {
      ls.setItem(KEY_SETTINGS, JSON.stringify(settings));
    },

    /** @returns {Promise<{text:string,fileName:string,linked:boolean}|null>} */
    async loadTermBase() {
      const meta = getMeta();
      // Verknüpfte Datei (z. B. auf einem Netzlaufwerk) bevorzugt neu einlesen
      if (meta.token && fs && fs.getEntryForPersistentToken) {
        try {
          const entry = await fs.getEntryForPersistentToken(meta.token);
          const text = await entry.read();
          await writeDataFile(FILE_TERMBASE, text);
          return { text, fileName: meta.fileName || entry.name, linked: true };
        } catch (e) {
          /* Datei nicht erreichbar – letzte Kopie verwenden */
        }
      }
      const text = await readDataFile(FILE_TERMBASE);
      if (text) return { text, fileName: meta.fileName || "", linked: false };
      return null;
    },

    async saveTermBase(text, fileName, token) {
      await writeDataFile(FILE_TERMBASE, text);
      ls.setItem(KEY_TERMBASE_META, JSON.stringify({ fileName: fileName || "", token: token || null }));
    },

    async loadBundledSample() {
      if (fs && fs.getPluginFolder) {
        const folder = await fs.getPluginFolder();
        let entry;
        try {
          entry = await folder.getEntry("terms/beispiel.de.json");
        } catch (e) {
          entry = await (await folder.getEntry("terms")).getEntry("beispiel.de.json");
        }
        return { text: await entry.read(), fileName: "beispiel.de.json" };
      }
      throw new Error("Beispiel-Termliste nicht gefunden.");
    },

    /** Öffnet den Dateidialog. @returns {Promise<{text,fileName,token}|null>} */
    async pickTermBaseFile() {
      if (!fs) throw new Error("Dateizugriff nicht verfügbar.");
      const file = await fs.getFileForOpening({ types: ["json", "csv", "txt", "tsv"] });
      if (!file) return null;
      const text = await file.read();
      let token = null;
      try {
        if (fs.createPersistentToken) token = await fs.createPersistentToken(file);
      } catch (e) {
        token = null;
      }
      return { text, fileName: file.name, token };
    },

    /** Zuletzt vom Server geladene Termliste – damit das Plugin auch offline arbeitet. */
    async loadServerCache() {
      const text = await readDataFile(FILE_SERVER_CACHE);
      if (!text) return null;
      const data = JSON.parse(text);
      return data && data.text ? data : null;
    },
    async saveServerCache(text, meta) {
      await writeDataFile(FILE_SERVER_CACHE, JSON.stringify({ text, meta }));
    },

    async loadIgnored() {
      try {
        const text = await readDataFile(FILE_IGNORED);
        const arr = JSON.parse(text || "[]");
        return new Set(Array.isArray(arr) ? arr : []);
      } catch (e) {
        return new Set();
      }
    },
    async saveIgnored(set) {
      await writeDataFile(FILE_IGNORED, JSON.stringify([...set], null, 0));
    },
  };
}

module.exports = { createStorage, DEFAULT_SETTINGS, mergeSettings };
