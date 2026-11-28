#!/usr/bin/env node
"use strict";

/**
 * Prüft eine Textdatei mit derselben Logik wie das InDesign-Plugin –
 * praktisch, um Termlisten und LanguageTool-Einstellungen ohne InDesign zu testen.
 *
 *   node tools/check-text.js text.txt [--terms liste.json|liste.csv] [--server URL] [--lang de-DE] [--no-lt] [--json]
 */

const fs = require("node:fs");
const path = require("node:path");
const { checkUnits } = require("../plugin/src/core/checker.js");
const { TermMatcher } = require("../plugin/src/core/termMatcher.js");
const { parseTermBaseText } = require("../plugin/src/core/termbase.js");
const { checkText } = require("../plugin/src/core/languageTool.js");
const { ISSUE_TYPES } = require("../plugin/src/core/issues.js");

function parseArgs(argv) {
  const args = { terms: path.join(__dirname, "../plugin/terms/beispiel.de.json"), server: "https://api.languagetool.org", lang: "de-DE", lt: true, json: false, files: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--terms") args.terms = argv[++i];
    else if (a === "--server") args.server = argv[++i];
    else if (a === "--lang") args.lang = argv[++i];
    else if (a === "--no-lt") args.lt = false;
    else if (a === "--picky") args.picky = true;
    else if (a === "--json") args.json = true;
    else if (a === "-h" || a === "--help") args.help = true;
    else args.files.push(a);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.files.length) {
    console.log("Aufruf: node tools/check-text.js <datei.txt> [--terms liste.json|.csv] [--server URL] [--lang de-DE] [--picky] [--no-lt] [--json]");
    process.exit(args.help ? 0 : 1);
  }
  const tb = parseTermBaseText(fs.readFileSync(args.terms, "utf8"), args.terms);
  const matcher = new TermMatcher(tb);
  [...tb.warnings, ...matcher.errors].forEach((w) => console.error("Warnung: " + w));

  const units = args.files.map((f) => ({ key: f, contents: fs.readFileSync(f, "utf8").replace(/\r?\n/g, "\r") }));
  const { issuesByUnit, errors } = await checkUnits(units, {
    termMatcher: matcher,
    allowed: tb.allowed,
    languageTool: args.lt ? (text) => checkText({ serverUrl: args.server, text, language: args.lang, picky: args.picky }) : null,
    types: { terminology: true, spelling: true, grammar: true, typography: true, style: true },
    maxChars: 10000,
  });
  errors.forEach((e) => console.error("Fehler: " + e));

  if (args.json) {
    console.log(JSON.stringify(Object.fromEntries(issuesByUnit), null, 2));
    return;
  }
  let total = 0;
  issuesByUnit.forEach((issues, file) => {
    console.log(`\n== ${file}: ${issues.length} Hinweis(e)`);
    issues.forEach((i) => {
      total++;
      const label = ISSUE_TYPES[i.type].label.padEnd(15);
      const repl = i.replacements.length ? `  →  ${i.replacements.slice(0, 3).join(" | ")}` : "";
      console.log(`${label} [${i.offset}] ${i.context.before}»${i.context.text}«${i.context.after}`);
      console.log(`${" ".repeat(16)}${i.message}${repl}`);
    });
  });
  console.log(`\nGesamt: ${total}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
