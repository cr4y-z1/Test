"use strict";

/**
 * Fasst viele (kleine) Textabschnitte zu wenigen LanguageTool-Anfragen zusammen
 * und teilt zu lange Abschnitte an Absatzgrenzen. So bleibt man auch beim
 * öffentlichen Dienst (max. ~20 KB pro Anfrage, 20 Anfragen/Minute) im Limit.
 */

const SEPARATOR = "\n\n";

function splitText(text, maxChars) {
  const chunks = [];
  let start = 0;
  while (text.length - start > maxChars) {
    const window = text.slice(start, start + maxChars);
    let cut = window.lastIndexOf("\n");
    if (cut < maxChars * 0.3) {
      // Kein sinnvolles Absatzende – an Satzende oder Leerzeichen trennen
      const sentence = Math.max(window.lastIndexOf(". "), window.lastIndexOf("! "), window.lastIndexOf("? "));
      cut = sentence > maxChars * 0.3 ? sentence + 1 : window.lastIndexOf(" ");
    }
    if (cut <= 0) cut = maxChars - 1;
    chunks.push({ start, text: text.slice(start, start + cut + 1) });
    start += cut + 1;
  }
  if (start < text.length) chunks.push({ start, text: text.slice(start) });
  return chunks;
}

/**
 * @param {Array<{key:string,text:string}>} units
 * @param {number} maxChars
 * @returns {Array<{text:string,segments:Array<{key:string,batchStart:number,unitStart:number,length:number}>}>}
 */
function buildBatches(units, maxChars) {
  const limit = Math.max(200, maxChars || 10000);
  const batches = [];
  let current = { parts: [], segments: [], size: 0 };

  const flush = () => {
    if (current.segments.length) batches.push({ text: current.parts.join(""), segments: current.segments });
    current = { parts: [], segments: [], size: 0 };
  };

  for (const unit of units) {
    if (!unit.text || !unit.text.trim()) continue;
    for (const chunk of splitText(unit.text, limit)) {
      const extra = (current.size ? SEPARATOR.length : 0) + chunk.text.length;
      if (current.size && current.size + extra > limit) flush();
      if (current.size) {
        current.parts.push(SEPARATOR);
        current.size += SEPARATOR.length;
      }
      current.segments.push({ key: unit.key, batchStart: current.size, unitStart: chunk.start, length: chunk.text.length });
      current.parts.push(chunk.text);
      current.size += chunk.text.length;
    }
  }
  flush();
  return batches;
}

/** Ordnet einen Treffer (Offset im Batch) dem Abschnitt zu. Treffer über Abschnittsgrenzen werden verworfen. */
function locateInBatch(batch, offset, length) {
  for (const seg of batch.segments) {
    if (offset >= seg.batchStart && offset < seg.batchStart + seg.length) {
      if (offset + length > seg.batchStart + seg.length) return null;
      return { key: seg.key, offset: seg.unitStart + (offset - seg.batchStart), length };
    }
  }
  return null;
}

module.exports = { buildBatches, locateInBatch, splitText, SEPARATOR };
