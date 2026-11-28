"use strict";

/**
 * Kapselt alle Zugriffe auf das InDesign-Objektmodell (UXP-DOM).
 * Alles, was InDesign-spezifisch ist, steht hier – der Rest des Plugins
 * arbeitet nur mit einfachen Texten und Positionen.
 */

const { ISSUE_TYPES } = require("../core/issues.js");
const { sanitize } = require("../core/sanitize.js");

function asString(v) {
  return typeof v === "string" ? v : "";
}

/** Liest eine Eigenschaft aller Elemente einer Sammlung – wenn möglich mit einem einzigen DOM-Aufruf. */
function everyProp(collection, prop) {
  let length = 0;
  try {
    length = collection.length;
  } catch (e) {
    return [];
  }
  if (!length) return [];
  try {
    const v = collection.everyItem()[prop];
    if (Array.isArray(v) && v.length === length) return v;
    if (!Array.isArray(v) && length === 1) return [v];
  } catch (e) {
    /* Fallback unten */
  }
  const out = [];
  for (let i = 0; i < length; i++) {
    try {
      out.push(collection.item(i)[prop]);
    } catch (e) {
      out.push(undefined);
    }
  }
  return out;
}

function createInDesignAdapter(id) {
  const app = id.app;

  function getActiveDocument() {
    try {
      if (!app.documents.length) return null;
      const doc = app.activeDocument;
      return doc && doc.isValid !== false ? doc : null;
    } catch (e) {
      return null;
    }
  }

  function documentInfo(doc) {
    let docId = null;
    let name = "";
    try {
      docId = doc.id;
    } catch (e) {
      /* ignorieren */
    }
    try {
      name = doc.name;
    } catch (e) {
      /* ignorieren */
    }
    return { id: docId != null ? String(docId) : name, name };
  }

  /**
   * Liefert alle prüfbaren Textabschnitte eines Dokuments.
   * @returns {Array<{key:string, contents:string, label:string, resolve:Function}>}
   */
  function collectUnits(doc, opts) {
    const options = opts || {};
    const units = [];
    const stories = doc.stories;
    const ids = everyProp(stories, "id");
    const contents = everyProp(stories, "contents");

    ids.forEach((sid, i) => {
      if (sid === undefined) return;
      const text = asString(contents[i]);
      const resolveStory = () => doc.stories.itemByID(sid);
      if (text.trim()) {
        units.push({
          key: "s" + sid,
          contents: text,
          label: "Textabschnitt " + sid,
          resolve: resolveStory,
          read: () => asString(resolveStory().contents),
        });
      }
      if (options.tables) {
        try {
          const story = resolveStory();
          if (!story.tables.length) throw new Error("keine Tabellen");
          const tableIds = everyProp(story.tables, "id");
          tableIds.forEach((tid) => {
            if (tid === undefined) return;
            const table = story.tables.itemByID(tid);
            const names = everyProp(table.cells, "name");
            const cellContents = everyProp(table.cells, "contents");
            names.forEach((cname, k) => {
              const ct = asString(cellContents[k]);
              if (!cname || !ct.trim()) return;
              const resolveCell = () => doc.stories.itemByID(sid).tables.itemByID(tid).cells.itemByName(cname);
              units.push({
                key: `s${sid}t${tid}c${cname}`,
                contents: ct,
                label: `Tabelle ${tid}, Zelle ${cname}`,
                resolve: resolveCell,
                read: () => asString(resolveCell().contents),
              });
            });
          });
        } catch (e) {
          /* Tabellen nicht lesbar – überspringen */
        }
      }
      if (options.footnotes) {
        try {
          const story = resolveStory();
          if (!story.footnotes.length) throw new Error("keine Fußnoten");
          const fnIds = everyProp(story.footnotes, "id");
          fnIds.forEach((fid) => {
            if (fid === undefined) return;
            const fn = story.footnotes.itemByID(fid);
            const ft = asString(fn.texts.item(0).contents);
            if (!ft.trim()) return;
            const resolveFn = () => doc.stories.itemByID(sid).footnotes.itemByID(fid);
            units.push({
              key: `s${sid}f${fid}`,
              contents: ft,
              label: `Fußnote ${fid}`,
              resolve: resolveFn,
              read: () => asString(resolveFn().texts.item(0).contents),
            });
          });
        } catch (e) {
          /* Fußnoten nicht lesbar – überspringen */
        }
      }
    });
    return units;
  }

  function getTextRange(obj, start, length) {
    const range = obj.characters.itemByRange(start, start + Math.max(1, length) - 1);
    return range.texts.item(0);
  }

  function sameText(a, b) {
    return sanitize(asString(a)).text === sanitize(asString(b)).text;
  }

  // ---------- Bedingter Text als Markierung ----------

  function conditionName(prefix, type) {
    return prefix + ISSUE_TYPES[type].conditionSuffix;
  }

  function ourConditionNames(prefix) {
    return new Set(Object.keys(ISSUE_TYPES).map((t) => conditionName(prefix, t)));
  }

  function setSafe(obj, prop, value) {
    try {
      obj[prop] = value;
    } catch (e) {
      /* Eigenschaft nicht verfügbar */
    }
  }

  function ensureConditions(doc, prefix) {
    const map = {};
    Object.keys(ISSUE_TYPES).forEach((type) => {
      const name = conditionName(prefix, type);
      let cond = doc.conditions.itemByName(name);
      if (!cond || !cond.isValid) {
        cond = doc.conditions.add();
        setSafe(cond, "name", name);
        if (id.ConditionIndicatorMethod) setSafe(cond, "indicatorMethod", id.ConditionIndicatorMethod.USE_UNDERLINE);
        if (id.ConditionUnderlineIndicatorAppearance) {
          setSafe(cond, "underlineIndicatorAppearance", id.ConditionUnderlineIndicatorAppearance.WAVY);
        }
        if (id.UIColors && id.UIColors[ISSUE_TYPES[type].color]) setSafe(cond, "indicatorColor", id.UIColors[ISSUE_TYPES[type].color]);
      }
      // Ausgeblendete Bedingungen würden den markierten Text verstecken!
      if (cond.visible === false) setSafe(cond, "visible", true);
      map[type] = cond;
    });
    // Markierungen anzeigen, aber nicht drucken/exportieren
    try {
      const prefs = doc.conditionalTextPreferences;
      const mode = id.ConditionIndicatorMode;
      if (prefs && mode && prefs.showConditionIndicators !== mode.SHOW_INDICATORS) {
        prefs.showConditionIndicators = mode.SHOW_INDICATORS;
      }
    } catch (e) {
      /* ältere Versionen */
    }
    return map;
  }

  /** Entfernt unsere Bedingungen aus einem Textabschnitt (andere Bedingungen bleiben erhalten). */
  function clearUnitMarkers(obj, names) {
    const ranges = obj.textStyleRanges;
    const n = ranges.length;
    // Rückwärts, weil das Entfernen benachbarte Bereiche zusammenführen kann
    for (let i = n - 1; i >= 0; i--) {
      const r = ranges.item(i);
      let conds;
      try {
        conds = r.appliedConditions;
      } catch (e) {
        continue;
      }
      if (!conds || !conds.length) continue;
      const keep = [];
      let hit = false;
      for (const c of conds) {
        if (names.has(c.name)) hit = true;
        else keep.push(c);
      }
      if (hit) r.applyConditions(keep, true);
    }
  }

  function markUnit(unit, issues, conditions, prefix, hadMarkers) {
    const obj = unit.resolve();
    if (!obj || obj.isValid === false) return { marked: 0, failed: issues.length };
    if (hadMarkers) clearUnitMarkers(obj, ourConditionNames(prefix));
    let marked = 0;
    let failed = 0;
    for (const issue of issues) {
      const cond = conditions[issue.type];
      if (!cond || issue.length <= 0) continue;
      try {
        getTextRange(obj, issue.offset, issue.length).applyConditions([cond], false);
        marked++;
      } catch (e) {
        failed++; // gesperrter Text, Übersatz in InCopy etc.
      }
    }
    return { marked, failed };
  }

  function removeAllMarkers(doc, prefix) {
    let removed = 0;
    ourConditionNames(prefix).forEach((name) => {
      try {
        const cond = doc.conditions.itemByName(name);
        if (cond && cond.isValid) {
          setSafe(cond, "visible", true);
          cond.remove();
          removed++;
        }
      } catch (e) {
        /* ignorieren */
      }
    });
    return removed;
  }

  function showIssue(unit, issue) {
    const obj = unit.resolve();
    const t = getTextRange(obj, issue.offset, issue.length);
    try {
      t.showText();
    } catch (e) {
      app.select(t);
    }
  }

  function replaceIssue(unit, issue, replacement) {
    const obj = unit.resolve();
    if (!obj || obj.isValid === false) throw new Error("Textabschnitt existiert nicht mehr.");
    const t = getTextRange(obj, issue.offset, issue.length);
    if (!sameText(t.contents, issue.original)) {
      throw new Error("Der Text hat sich seit der Prüfung geändert. Bitte erneut prüfen.");
    }
    t.contents = replacement;
  }

  /**
   * Führt fn als einen einzigen Rückgängig-Schritt aus.
   * mode "auto": wird zusammen mit dem vorherigen Benutzerschritt rückgängig gemacht
   * (ideal für die Hintergrundprüfung – Strg+Z macht dann nicht nur unsere Markierungen rückgängig).
   */
  function runUndoable(name, fn, mode) {
    const modes = id.UndoModes;
    const lang = id.ScriptLanguage;
    if (!modes || !lang || typeof app.doScript !== "function") return fn();
    const undoMode = mode === "auto" ? modes.AUTO_UNDO : modes.ENTIRE_SCRIPT;
    let ran = false;
    let result;
    try {
      app.doScript(
        () => {
          ran = true;
          result = fn();
        },
        lang.UXPSCRIPT,
        [],
        undoMode,
        name
      );
    } catch (e) {
      if (!ran) return fn();
      throw e;
    }
    return result;
  }

  return {
    getActiveDocument,
    documentInfo,
    collectUnits,
    ensureConditions,
    markUnit,
    removeAllMarkers,
    showIssue,
    replaceIssue,
    runUndoable,
    addEventListener(type, handler) {
      try {
        app.addEventListener(type, handler);
        return true;
      } catch (e) {
        return false;
      }
    },
  };
}

module.exports = { createInDesignAdapter, everyProp };
