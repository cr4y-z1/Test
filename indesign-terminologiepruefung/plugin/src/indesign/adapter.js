"use strict";

/**
 * Kapselt alle Zugriffe auf das InDesign-Objektmodell (UXP-DOM).
 * Alles, was InDesign-spezifisch ist, steht hier – der Rest des Plugins
 * arbeitet nur mit einfachen Texten und Positionen.
 *
 * Grundsatz: Das Plugin liest das Dokument nur. Geschrieben wird
 * ausschließlich, wenn der Benutzer ausdrücklich „Ersetzen“ oder „Einfügen“ wählt.
 */

const { sanitize, createUtf16ToCharIndex } = require("../core/sanitize.js");

/** Auswahl-Typen, bei denen der Textcursor in einem Text steht. */
const TEXT_SELECTIONS = new Set(["InsertionPoint", "Text", "Character", "Word", "Line", "Paragraph", "TextStyleRange", "TextColumn"]);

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

/** Zeichenindex (InDesign) → UTF-16-Index (JavaScript-String). */
function charToUtf16(str, charIndex) {
  if (!/[\uD800-\uDBFF]/.test(str)) return charIndex;
  let ci = 0;
  for (let i = 0; i < str.length; i++) {
    if (ci === charIndex) return i;
    const c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) i++;
    ci++;
  }
  return str.length;
}

function sameText(a, b) {
  return sanitize(asString(a)).text === sanitize(asString(b)).text;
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

  // ---------- Textabschnitte ----------

  function storyUnit(doc, sid, contents) {
    const resolve = () => doc.stories.itemByID(sid);
    return { key: "s" + sid, contents, label: "Textabschnitt " + sid, resolve, read: () => asString(resolve().contents) };
  }

  function cellUnit(doc, sid, tid, cname, contents) {
    const resolve = () => doc.stories.itemByID(sid).tables.itemByID(tid).cells.itemByName(cname);
    return { key: `s${sid}t${tid}c${cname}`, contents, label: `Tabelle ${tid}, Zelle ${cname}`, resolve, read: () => asString(resolve().contents) };
  }

  function footnoteUnit(doc, sid, fid, contents) {
    const resolve = () => doc.stories.itemByID(sid).footnotes.itemByID(fid);
    return { key: `s${sid}f${fid}`, contents, label: `Fußnote ${fid}`, resolve, read: () => asString(resolve().texts.item(0).contents) };
  }

  /**
   * Liefert alle prüfbaren Textabschnitte eines Dokuments (Stories, Tabellenzellen, Fußnoten).
   * @returns {Array<{key:string, contents:string, label:string, resolve:Function, read:Function}>}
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
      if (text.trim()) units.push(storyUnit(doc, sid, text));
      if (options.tables) {
        try {
          const story = doc.stories.itemByID(sid);
          if (!story.tables.length) throw new Error("keine Tabellen");
          everyProp(story.tables, "id").forEach((tid) => {
            if (tid === undefined) return;
            const table = story.tables.itemByID(tid);
            const names = everyProp(table.cells, "name");
            const cellContents = everyProp(table.cells, "contents");
            names.forEach((cname, k) => {
              const ct = asString(cellContents[k]);
              if (cname && ct.trim()) units.push(cellUnit(doc, sid, tid, cname, ct));
            });
          });
        } catch (e) {
          /* Tabellen nicht lesbar – überspringen */
        }
      }
      if (options.footnotes) {
        try {
          const story = doc.stories.itemByID(sid);
          if (!story.footnotes.length) throw new Error("keine Fußnoten");
          everyProp(story.footnotes, "id").forEach((fid) => {
            if (fid === undefined) return;
            const ft = asString(story.footnotes.itemByID(fid).texts.item(0).contents);
            if (ft.trim()) units.push(footnoteUnit(doc, sid, fid, ft));
          });
        } catch (e) {
          /* Fußnoten nicht lesbar – überspringen */
        }
      }
    });
    return units;
  }

  function selectionInfo() {
    let sel;
    try {
      sel = app.selection;
    } catch (e) {
      return null;
    }
    if (!sel || !sel.length) return null;
    const s = sel[0];
    let ctor = "";
    try {
      ctor = s.constructorName;
    } catch (e) {
      return null;
    }
    return { s, ctor, isText: TEXT_SELECTIONS.has(ctor) };
  }

  /**
   * Textabschnitt, in dem der Textcursor gerade steht (für den Live-Modus).
   * @returns {{unit, cursor:number|null, selectedText:string}|null}
   */
  function getActiveUnit(doc) {
    const info = selectionInfo();
    if (!info) return null;
    const { s, ctor, isText } = info;
    try {
      if (ctor === "TextFrame") {
        // Rahmen mit dem Auswahlwerkzeug markiert → ganzer Textabschnitt, kein Cursor
        const unit = storyUnit(doc, s.parentStory.id, "");
        unit.contents = unit.read();
        return { unit, cursor: null, selectedText: "" };
      }
      if (!isText) return null;
      const sid = s.parentStory.id;
      let parent = null;
      let pctor = "";
      try {
        parent = s.parent;
        pctor = parent.constructorName;
      } catch (e) {
        /* Standard: Story */
      }
      let unit;
      if (pctor === "Cell") unit = cellUnit(doc, sid, parent.parent.id, parent.name, "");
      else if (pctor === "Footnote") unit = footnoteUnit(doc, sid, parent.id, "");
      else unit = storyUnit(doc, sid, "");
      unit.contents = unit.read();
      let cursor = null;
      try {
        cursor = s.index;
      } catch (e) {
        cursor = null;
      }
      return { unit, cursor: typeof cursor === "number" ? cursor : null, selectedText: ctor === "InsertionPoint" ? "" : asString(s.contents) };
    } catch (e) {
      return null;
    }
  }

  /** Markierter Text im Dokument (für „Begriff vorschlagen“). */
  function getSelectedText() {
    const info = selectionInfo();
    if (!info || !info.isText || info.ctor === "InsertionPoint") return "";
    try {
      return asString(info.s.contents).trim();
    } catch (e) {
      return "";
    }
  }

  // ---------- Fundstellen ----------

  function getTextRange(obj, start, length) {
    const range = obj.characters.itemByRange(start, start + Math.max(1, length) - 1);
    return range.texts.item(0);
  }

  /**
   * Findet die Fundstelle im aktuellen Text – auch wenn sich der Text seit der
   * Prüfung verschoben hat (es wird das nächstgelegene Vorkommen gesucht).
   * @returns {{offset:number,length:number}|null}
   */
  function locateIssue(unit, issue) {
    const contents = unit.read();
    const at = charToUtf16(contents, issue.offset);
    const atEnd = charToUtf16(contents, issue.offset + issue.length);
    if (sameText(contents.slice(at, atEnd), issue.original)) return { offset: issue.offset, length: issue.length };
    if (!issue.original) return null;
    let best = -1;
    let bestDist = Infinity;
    let i = -1;
    while ((i = contents.indexOf(issue.original, i + 1)) >= 0) {
      const d = Math.abs(i - at);
      if (d < bestDist) {
        best = i;
        bestDist = d;
      }
    }
    if (best < 0) return null;
    const toChar = createUtf16ToCharIndex(contents);
    const s = toChar(best);
    return { offset: s, length: toChar(best + issue.original.length) - s };
  }

  function activateTypeTool() {
    try {
      const tools = id.UITools;
      const typeTool = tools && (tools.TYPE_TOOL !== undefined ? tools.TYPE_TOOL : tools.TYPE);
      if (typeTool !== undefined && app.toolBoxTools.currentTool !== typeTool) app.toolBoxTools.currentTool = typeTool;
    } catch (e) {
      /* Werkzeugwechsel nicht möglich – eine Textauswahl aktiviert das Textwerkzeug meist ohnehin */
    }
  }

  /**
   * Springt zur Fundstelle und wählt sie mit dem Textwerkzeug aus.
   * Das Dokument wird dabei NICHT verändert.
   * @returns {{offset:number,length:number}} tatsächliche Position
   */
  function showIssue(unit, issue) {
    const obj = unit.resolve();
    if (!obj || obj.isValid === false) throw new Error("Der Textabschnitt existiert nicht mehr.");
    const pos = locateIssue(unit, issue);
    if (!pos) throw new Error(`„${issue.word || issue.original}“ steht nicht mehr im Text – vermutlich bereits korrigiert.`);
    activateTypeTool();
    const t = getTextRange(obj, pos.offset, pos.length);
    try {
      t.showText();
    } catch (e) {
      app.select(t);
    }
    return pos;
  }

  function replaceIssue(unit, issue, replacement) {
    const obj = unit.resolve();
    if (!obj || obj.isValid === false) throw new Error("Der Textabschnitt existiert nicht mehr.");
    const pos = locateIssue(unit, issue);
    if (!pos) throw new Error(`„${issue.word || issue.original}“ steht nicht mehr im Text – bitte erneut prüfen.`);
    getTextRange(obj, pos.offset, pos.length).contents = replacement;
    return pos;
  }

  /** Fügt Text am Cursor ein bzw. ersetzt den markierten Text (Suche → „Einfügen“). */
  function insertAtSelection(text) {
    const info = selectionInfo();
    if (!info || !info.isText) throw new Error("Bitte zuerst den Textcursor in einen Textrahmen setzen.");
    info.s.contents = text;
  }

  /** Führt fn als einen einzigen Rückgängig-Schritt aus. */
  function runUndoable(name, fn) {
    const modes = id.UndoModes;
    const lang = id.ScriptLanguage;
    if (!modes || !lang || typeof app.doScript !== "function") return fn();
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
        modes.ENTIRE_SCRIPT,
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
    getActiveUnit,
    getSelectedText,
    locateIssue,
    showIssue,
    replaceIssue,
    insertAtSelection,
    runUndoable,
  };
}

module.exports = { createInDesignAdapter, everyProp, charToUtf16 };
