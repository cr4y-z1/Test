#!/usr/bin/env node
"use strict";

/**
 * Terminologie-Server: zentrale Termdatenbank mit Weboberfläche.
 *
 * Umgebungsvariablen:
 *   PORT            Port (Standard 8090)
 *   HOST            Adresse (Standard 0.0.0.0)
 *   DB_FILE         Datenbankdatei (Standard ./data/terminologie.db)
 *   ADMIN_PASSWORD  Passwort für den ersten Administrator (sonst zufällig, wird einmalig ausgegeben)
 *   PUBLIC_READ     "true": Plugin darf Termlisten ohne API-Schlüssel lesen (nur im geschützten Intranet!)
 *   COOKIE_SECURE   "true": Sitzungs-Cookie nur über HTTPS (hinter einem HTTPS-Proxy empfohlen)
 *   SEED_EXAMPLE    "false": beim ersten Start keine Beispiel-Termliste anlegen
 */

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { openDatabase } = require("./db.js");
const { createApp } = require("./app.js");

const bool = (v, d) => (v === undefined || v === "" ? d : /^(1|true|ja|yes)$/i.test(v));

function loadConfig(env) {
  return {
    port: Number(env.PORT) || 8090,
    host: env.HOST || "0.0.0.0",
    dbFile: env.DB_FILE || path.join(process.cwd(), "data", "terminologie.db"),
    adminPassword: env.ADMIN_PASSWORD || "",
    publicRead: bool(env.PUBLIC_READ, false),
    cookieSecure: bool(env.COOKIE_SECURE, false),
    seedExample: bool(env.SEED_EXAMPLE, true),
  };
}

function seedExample(app, log) {
  if (app.repo.listTermbases().length) return;
  const file = path.join(__dirname, "..", "..", "plugin", "terms", "beispiel.de.json");
  const tb = app.repo.createTermbase({ name: "Beispiel – Technische Dokumentation", language: "de-DE", description: "Beispiel-Termliste, kann gelöscht werden." }, "system");
  const r = app.repo.importTerms(tb.id, fs.readFileSync(file, "utf8"), "beispiel.de.json", "merge", "system");
  log(`Beispiel-Termliste angelegt (${r.added} Begriffe).`);
}

function start(env = process.env) {
  const config = loadConfig(env);
  const log = (msg) => console.log(`[${new Date().toISOString()}] ${msg}`);
  const db = openDatabase(config.dbFile);
  const app = createApp({ db, config, log });
  app.auth.ensureAdmin(log);
  if (config.seedExample) seedExample(app, log);
  const server = http.createServer((req, res) => app.handle(req, res));
  server.listen(config.port, config.host, () => {
    log(`Terminologie-Server läuft: http://localhost:${config.port}/  (Datenbank: ${config.dbFile})`);
    if (config.publicRead) log("Hinweis: PUBLIC_READ ist aktiv – Termlisten sind ohne API-Schlüssel lesbar.");
  });
  const shutdown = () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  return server;
}

if (require.main === module) start();

module.exports = { start, loadConfig };
