"use strict";

const ISSUE_TYPES = {
  terminology: { label: "Terminologie", conditionSuffix: "Terminologie", color: "ORANGE" },
  spelling: { label: "Rechtschreibung", conditionSuffix: "Rechtschreibung", color: "RED" },
  grammar: { label: "Grammatik", conditionSuffix: "Grammatik", color: "BLUE" },
  typography: { label: "Typografie", conditionSuffix: "Typografie", color: "VIOLET" },
  style: { label: "Stil", conditionSuffix: "Stil", color: "GREEN" },
};

const STYLE_CATEGORIES = new Set(["STYLE", "REDUNDANCY", "COLLOQUIALISMS", "REGIONALISMS", "GENDER_NEUTRALITY", "FILLERS", "EMPFOHLENE_RECHTSCHREIBUNG"]);

/** Ordnet einen LanguageTool-Treffer einer Prüfkategorie zu. */
function classifyLtMatch(m) {
  if (m.categoryId === "TYPOS" || m.issueType === "misspelling") return "spelling";
  if (m.categoryId === "CASING") return "spelling";
  if (m.categoryId === "TYPOGRAPHY" || m.issueType === "typographical") return "typography";
  if (STYLE_CATEGORIES.has(m.categoryId) || ["style", "locale-violation", "register"].includes(m.issueType)) return "style";
  return "grammar";
}

function ignoreKeyFor(type, ruleId, text) {
  if (type === "spelling") return "spell:" + text;
  return "rule:" + (ruleId || type) + ":" + text;
}

function overlaps(a, b) {
  return a.offset < b.offset + b.length && b.offset < a.offset + a.length;
}

/**
 * Entfernt Doppelungen: Wenn die Terminologie bereits einen Treffer meldet,
 * ist ein Rechtschreib-Treffer an derselben Stelle überflüssig.
 */
function dedupeIssues(issues) {
  const terms = issues.filter((i) => i.type === "terminology");
  const seen = new Set();
  const out = [];
  for (const issue of issues) {
    if (issue.type === "spelling" && terms.some((t) => overlaps(t, issue))) continue;
    const key = issue.type + ":" + issue.offset + ":" + issue.length + ":" + (issue.ruleId || "");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(issue);
  }
  return out.sort((a, b) => a.offset - b.offset || a.length - b.length);
}

function isAllowedWord(word, allowed, allowedLower) {
  if (!word) return false;
  if (allowed.has(word)) return true;
  return allowedLower.has(word.toLowerCase());
}

module.exports = { ISSUE_TYPES, classifyLtMatch, ignoreKeyFor, dedupeIssues, isAllowedWord, overlaps };
