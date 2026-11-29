"use strict";

/** Kleinbuchstaben, ß→ss, Umlaute/Akzente vereinheitlicht – für die Suche („steuergerat“ findet „Steuergerät“). */
function foldText(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
}

module.exports = { foldText };
