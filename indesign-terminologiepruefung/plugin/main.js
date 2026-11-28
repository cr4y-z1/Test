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
          { id: "toggleBackground", label: "Hintergrundprüfung ein/aus" },
          { id: "removeMarkers", label: "Markierungen entfernen" },
        ],
        invokeMenu(id) {
          if (id === "check") controller.checkDocument().catch(() => {});
          if (id === "toggleBackground") controller.updateSettings({ background: !controller.settings.background });
          if (id === "removeMarkers") controller.removeMarkers();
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
