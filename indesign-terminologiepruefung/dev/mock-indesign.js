"use strict";

/**
 * Minimales Nachbild des InDesign-UXP-Objektmodells – nur so viel, wie das
 * Plugin benutzt. Dient für automatische Tests (Node) und die Browser-Vorschau.
 * Es ersetzt NICHT den Test in echtem InDesign.
 *
 * Regressionsschutz: Jeder Zugriff auf bedingten Text oder Formatierungen
 * löst einen Fehler aus – das Plugin darf das Dokument nur lesen und beim
 * ausdrücklichen „Ersetzen“ Text austauschen.
 */

function collection(getItems) {
  return {
    get length() {
      return getItems().length;
    },
    item(i) {
      const items = getItems();
      if (i < 0) i = items.length + i;
      if (i < 0 || i >= items.length) throw new Error("Objekt existiert nicht (Index " + i + ")");
      return items[i];
    },
    itemByID(id) {
      return getItems().find((x) => x.id === id) || { isValid: false };
    },
    itemByName(name) {
      return getItems().find((x) => x.name === name) || { isValid: false };
    },
    everyItem() {
      return new Proxy({}, { get: (_, prop) => getItems().map((x) => x[prop]) });
    },
    getElements() {
      return getItems().slice();
    },
  };
}

function forbidden(what) {
  throw new Error(`Zugriff auf ${what} ist im Plugin nicht erlaubt (das Dokument darf nicht markiert werden).`);
}

let nextId = 100;

class TextRange {
  constructor(owner, start, end) {
    this.owner = owner;
    this.start = start;
    this.end = end;
    this.isValid = true;
  }
  get contents() {
    return this.owner._text.slice(this.start, this.end);
  }
  set contents(v) {
    this.owner._replace(this.start, this.end, String(v));
    this.end = this.start + String(v).length;
  }
  get texts() {
    return collection(() => [this]);
  }
  get constructorName() {
    return "Text";
  }
  get index() {
    return this.start;
  }
  get length() {
    return this.end - this.start;
  }
  get parent() {
    return this.owner;
  }
  get parentStory() {
    return this.owner.story;
  }
  showText() {
    const app = this.owner.doc.app;
    app.selection = [this];
    app.log.push(["tool", app.toolBoxTools.currentTool]);
    app.log.push(["showText", this.owner.id, this.start, this.end]);
  }
  // Markierungs-APIs – verboten
  applyConditions() {
    forbidden("bedingten Text (applyConditions)");
  }
  get appliedConditions() {
    return forbidden("bedingten Text (appliedConditions)");
  }
  set appliedCharacterStyle(v) {
    forbidden("Zeichenformate");
  }
  set underline(v) {
    forbidden("Unterstreichungen");
  }
}

/** Textcursor (Einfügemarke) */
class InsertionPoint {
  constructor(owner, index) {
    this.owner = owner;
    this.index = index;
    this.isValid = true;
  }
  get constructorName() {
    return "InsertionPoint";
  }
  get contents() {
    return "";
  }
  set contents(v) {
    this.owner._replace(this.index, this.index, String(v));
  }
  get parent() {
    return this.owner;
  }
  get parentStory() {
    return this.owner.story;
  }
}

class TextContainer {
  constructor(doc, text, extra) {
    this.doc = doc;
    this.id = nextId++;
    this.kind = "Story";
    this._text = String(text);
    this.isValid = true;
    this.tablesList = [];
    this.footnotesList = [];
    Object.assign(this, extra || {});
  }
  get constructorName() {
    return this.kind;
  }
  /** Story, zu der der Text gehört (bei Zellen/Fußnoten die umgebende Story) */
  get story() {
    return this.kind === "Story" ? this : this.ownerStory;
  }
  get contents() {
    return this._text;
  }
  set contents(v) {
    this._replace(0, this._text.length, String(v));
  }
  _replace(start, end, value) {
    this._text = this._text.slice(0, start) + value + this._text.slice(end);
    this.doc.modified = true;
    this.doc.app.log.push(["write", this.id, start, end, value]);
  }
  get characters() {
    const self = this;
    return {
      get length() {
        return self._text.length;
      },
      item(i) {
        return new TextRange(self, i, i + 1);
      },
      itemByRange(a, b) {
        const s = typeof a === "number" ? a : a.start;
        const e = typeof b === "number" ? b + 1 : b.end;
        if (s < 0 || e > self._text.length || s >= e) throw new Error("Ungültiger Bereich");
        return { texts: collection(() => [new TextRange(self, s, e)]) };
      },
    };
  }
  get texts() {
    return collection(() => [new TextRange(this, 0, this._text.length)]);
  }
  get textStyleRanges() {
    return forbidden("Formatbereiche (textStyleRanges)");
  }
  get tables() {
    return collection(() => this.tablesList);
  }
  get footnotes() {
    return collection(() => this.footnotesList);
  }
}

class Table {
  constructor(doc, rows, story) {
    this.id = nextId++;
    this.constructorName = "Table";
    this.cellList = [];
    rows.forEach((row, r) =>
      row.forEach((text, c) => this.cellList.push(new TextContainer(doc, text, { name: `${c}:${r}`, kind: "Cell", parent: this, ownerStory: story })))
    );
  }
  get cells() {
    return collection(() => this.cellList);
  }
}

class Document {
  constructor(app, name) {
    this.app = app;
    this.id = nextId++;
    this.name = name;
    this.isValid = true;
    this.storyList = [];
    this.modified = false;
  }
  addStory(text) {
    const s = new TextContainer(this, text);
    this.storyList.push(s);
    return s;
  }
  addTable(story, rows) {
    const t = new Table(this, rows, story);
    story.tablesList.push(t);
    return t;
  }
  addFootnote(story, text) {
    const f = new TextContainer(this, text, { kind: "Footnote", parent: story, ownerStory: story });
    story.footnotesList.push(f);
    return f;
  }
  get stories() {
    return collection(() => this.storyList);
  }
  get conditions() {
    return forbidden("bedingten Text (doc.conditions)");
  }
  get conditionalTextPreferences() {
    return forbidden("bedingten Text (conditionalTextPreferences)");
  }
}

function createMockInDesign() {
  const app = {
    documentList: [],
    activeIndex: 0,
    selection: [],
    log: [],
    get documents() {
      return collection(() => app.documentList);
    },
    get activeDocument() {
      if (!app.documentList.length) throw new Error("Kein Dokument geöffnet");
      return app.documentList[app.activeIndex];
    },
    doScript(fn, lang, args, mode, name) {
      app.log.push(["doScript", mode, name]);
      return fn();
    },
    select(obj) {
      app.selection = [obj];
    },
    toolBoxTools: { currentTool: "SELECTION_TOOL" },
    /** Test-Hilfen: Cursor setzen, Text markieren, Rahmen auswählen */
    setCursor(container, index) {
      app.selection = [new InsertionPoint(container, index)];
    },
    selectText(container, start, end) {
      app.selection = [new TextRange(container, start, end)];
    },
    selectFrame(story) {
      app.selection = [{ constructorName: "TextFrame", parentStory: story }];
    },
    addEventListener() {},
    newDocument(name) {
      const d = new Document(app, name || "Unbenannt-" + (app.documentList.length + 1));
      app.documentList.push(d);
      app.activeIndex = app.documentList.length - 1;
      return d;
    },
  };
  const e = (names) => Object.fromEntries(names.map((n) => [n, n]));
  return {
    app,
    UndoModes: e(["AUTO_UNDO", "ENTIRE_SCRIPT", "FAST_ENTIRE_SCRIPT", "SCRIPT_REQUEST"]),
    UITools: e(["TYPE_TOOL", "SELECTION_TOOL", "DIRECT_SELECTION_TOOL"]),
    ScriptLanguage: e(["UXPSCRIPT", "JAVASCRIPT"]),
  };
}

module.exports = { createMockInDesign };
