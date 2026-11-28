"use strict";

/**
 * Minimales Nachbild des InDesign-UXP-Objektmodells – nur so viel, wie das
 * Plugin benutzt. Dient für automatische Tests (Node) und die Browser-Vorschau.
 * Es ersetzt NICHT den Test in echtem InDesign.
 */

function collection(getItems, extra) {
  const c = {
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
      return getItems().find((x) => x.id === id) || invalid();
    },
    itemByName(name) {
      return getItems().find((x) => x.name === name) || invalid();
    },
    everyItem() {
      return new Proxy({}, { get: (_, prop) => getItems().map((x) => x[prop]) });
    },
    getElements() {
      return getItems().slice();
    },
  };
  return Object.assign(c, extra || {});
}

function invalid() {
  return { isValid: false };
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
  get appliedConditions() {
    const set = this.owner._conds[this.start] || new Set();
    return [...set];
  }
  applyConditions(conds, removeExisting) {
    for (let i = this.start; i < this.end; i++) {
      const set = removeExisting ? new Set() : new Set(this.owner._conds[i]);
      conds.forEach((c) => set.add(c));
      this.owner._conds[i] = set;
    }
  }
  showText() {
    this.owner.doc.app.selection = [this];
    this.owner.doc.app.log.push(["showText", this.owner.id, this.start, this.end]);
  }
}

class TextContainer {
  constructor(doc, text, extra) {
    this.doc = doc;
    this.id = nextId++;
    this._text = "";
    this._conds = [];
    this.isValid = true;
    this.tablesList = [];
    this.footnotesList = [];
    Object.assign(this, extra || {});
    this.contents = text;
  }
  get contents() {
    return this._text;
  }
  set contents(v) {
    this._replace(0, this._text.length, String(v));
  }
  _replace(start, end, value) {
    const inherit = this._conds[start] ? new Set(this._conds[start]) : new Set();
    this._text = this._text.slice(0, start) + value + this._text.slice(end);
    const fill = Array.from({ length: value.length }, () => new Set(inherit));
    this._conds.splice(start, end - start, ...fill);
    this.doc.modified = true;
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
    const runs = [];
    const key = (set) => [...(set || [])].map((c) => c.name).sort().join("|");
    let start = 0;
    for (let i = 1; i <= this._text.length; i++) {
      if (i === this._text.length || key(this._conds[i]) !== key(this._conds[start])) {
        runs.push(new TextRange(this, start, i));
        start = i;
      }
    }
    return collection(() => runs);
  }
  get tables() {
    return collection(() => this.tablesList);
  }
  get footnotes() {
    return collection(() => this.footnotesList);
  }
  /** Für Tests/Vorschau: Liste der markierten Bereiche [{start,end,text,conditions}] */
  markedRanges() {
    const out = [];
    let cur = null;
    for (let i = 0; i < this._text.length; i++) {
      const names = [...(this._conds[i] || [])].map((c) => c.name).sort().join("|");
      if (cur && cur.names === names) cur.end = i + 1;
      else {
        if (cur && cur.names) out.push(cur);
        cur = { start: i, end: i + 1, names };
      }
    }
    if (cur && cur.names) out.push(cur);
    return out.map((r) => ({ start: r.start, end: r.end, text: this._text.slice(r.start, r.end), conditions: r.names.split("|") }));
  }
}

class Condition {
  constructor(doc) {
    this.doc = doc;
    this.id = nextId++;
    this.name = "Bedingung " + this.id;
    this.visible = true;
    this.isValid = true;
  }
  remove() {
    this.doc._allContainers().forEach((c) => c._conds.forEach((set) => set && set.delete(this)));
    this.doc.conditionList = this.doc.conditionList.filter((c) => c !== this);
    this.isValid = false;
  }
}

class Table {
  constructor(doc, rows) {
    this.id = nextId++;
    this.cellList = [];
    rows.forEach((row, r) =>
      row.forEach((text, c) => this.cellList.push(new TextContainer(doc, text, { name: `${c}:${r}` })))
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
    this.conditionList = [];
    this.modified = false;
    this.conditionalTextPreferences = { showConditionIndicators: "HIDE_INDICATORS" };
  }
  addStory(text) {
    const s = new TextContainer(this, text);
    this.storyList.push(s);
    return s;
  }
  addTable(story, rows) {
    const t = new Table(this, rows);
    story.tablesList.push(t);
    return t;
  }
  addFootnote(story, text) {
    const f = new TextContainer(this, text);
    story.footnotesList.push(f);
    return f;
  }
  _allContainers() {
    const out = [];
    this.storyList.forEach((s) => {
      out.push(s);
      s.tablesList.forEach((t) => out.push(...t.cellList));
      out.push(...s.footnotesList);
    });
    return out;
  }
  get stories() {
    return collection(() => this.storyList);
  }
  get conditions() {
    return collection(() => this.conditionList, {
      add: () => {
        const c = new Condition(this);
        this.conditionList.push(c);
        return c;
      },
    });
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
    ConditionIndicatorMethod: e(["USE_UNDERLINE", "USE_HIGHLIGHT"]),
    ConditionUnderlineIndicatorAppearance: e(["SOLID", "WAVY", "DASHED"]),
    ConditionIndicatorMode: e(["SHOW_INDICATORS", "HIDE_INDICATORS", "SHOW_AND_PRINT_INDICATORS"]),
    UIColors: e(["RED", "BLUE", "ORANGE", "GREEN", "VIOLET"]),
    UndoModes: e(["AUTO_UNDO", "ENTIRE_SCRIPT", "FAST_ENTIRE_SCRIPT", "SCRIPT_REQUEST"]),
    ScriptLanguage: e(["UXPSCRIPT", "JAVASCRIPT"]),
  };
}

module.exports = { createMockInDesign };
