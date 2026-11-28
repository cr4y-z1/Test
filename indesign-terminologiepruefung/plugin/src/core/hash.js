"use strict";

/** FNV-1a (32 Bit) – schnell genug, um Textänderungen zu erkennen. */
function hashString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36) + ":" + str.length.toString(36);
}

module.exports = { hashString };
