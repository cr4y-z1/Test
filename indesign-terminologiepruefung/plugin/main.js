"use strict";

/**
 * Einstiegspunkt des UXP-Plugins „Terminologieprüfung“ für Adobe InDesign.
 */

const uxp = require("uxp");
const indesign = require("indesign");
const { createInDesignAdapter } = require("./src/indesign/adapter.js");
const { createStorage } = require("./src/ui/storage.js");
const { Controller } = require("./src/controller.js");
const { createPanel } = require("./src/ui/panel.js");

const storage = createStorage(uxp);
const controller = new Controller({ adapter: createInDesignAdapter(indesign), storage });
let panel = null;

function mountPanel() {
  if (panel) return panel;
  const root = document.getElementById("app");
  if (root) panel = createPanel(root, controller, storage);
  return panel;
}

try {
  uxp.entrypoints.setup({
    panels: {
      terminologyPanel: {
        show() {
          mountPanel();
        },
        menuItems: [
          { id: "check", label: "Dokument prüfen" },
          { id: "next", label: "Nächster Hinweis" },
          { id: "prev", label: "Vorheriger Hinweis" },
          { id: "toggleLive", label: "Live-Modus ein/aus" },
          { id: "sync", label: "Termliste jetzt abgleichen" },
        ],
        invokeMenu(id) {
          if (id === "check") controller.checkDocument().catch(() => {});
          if (id === "toggleLive") controller.updateSettings({ live: !controller.settings.live });
          if (id === "sync") controller.syncTermBase({ force: true, quiet: true });
          if (id === "next") controller.showRelative(1);
          if (id === "prev") controller.showRelative(-1);
        },
      },
    },
  });
} catch (e) {
  // entrypoints.setup darf nur einmal aufgerufen werden (z. B. beim Neuladen im UXP Developer Tool)
}

mountPanel();
controller
  .init()
  .then(() => controller.start())
  .catch((e) => console.error("Terminologieprüfung: Initialisierung fehlgeschlagen", e));

module.exports = { controller };
