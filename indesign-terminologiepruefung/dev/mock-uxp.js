"use strict";

/** Nachbild der benötigten UXP-APIs für die Browser-Vorschau. */
function createMockUxp() {
  const fileEntry = (name, text) => ({ name, read: async () => text });
  return {
    entrypoints: { setup() {} },
    storage: {
      localFileSystem: {
        async getPluginFolder() {
          return {
            async getEntry(p) {
              const res = await fetch("/plugin/" + p);
              if (!res.ok) throw new Error("nicht gefunden: " + p);
              return fileEntry(p.split("/").pop(), await res.text());
            },
          };
        },
        async getDataFolder() {
          throw new Error("In der Vorschau nicht verfügbar – localStorage wird verwendet.");
        },
        getFileForOpening() {
          return new Promise((resolve) => {
            const input = document.createElement("input");
            input.type = "file";
            input.accept = ".json,.csv,.txt,.tsv";
            input.onchange = async () => {
              const f = input.files[0];
              resolve(f ? fileEntry(f.name, await f.text()) : null);
            };
            input.click();
          });
        },
      },
    },
  };
}

module.exports = { createMockUxp };
