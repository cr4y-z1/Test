/* Minimaler CommonJS-Lader für die Browser-Vorschau (UXP unterstützt require nativ). */
(function () {
  const cache = {};
  function makeRequire(base) {
    return function require(name) {
      if (name === "indesign") return window.__indesign;
      if (name === "uxp") return window.__uxp;
      const url = new URL(name, base).href;
      if (cache[url]) return cache[url].exports;
      const xhr = new XMLHttpRequest();
      xhr.open("GET", url, false);
      xhr.send();
      if (xhr.status !== 200) throw new Error("Modul nicht gefunden: " + url);
      const module = { exports: {} };
      cache[url] = module;
      const fn = new Function("require", "module", "exports", xhr.responseText + "\n//# sourceURL=" + url);
      fn(makeRequire(url), module, module.exports);
      return module.exports;
    };
  }
  window.devRequire = makeRequire(location.origin + "/");
})();
