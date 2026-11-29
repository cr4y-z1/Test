# Terminologieprüfung für Adobe InDesign

Zwei Teile, die zusammenarbeiten:

1. **InDesign-Plugin** (UXP, ab InDesign 18.5 / 2023): ein Panel mit drei Bereichen.
   - **Dokument:** prüft das ganze Dokument auf Terminologie, Rechtschreibung, Grammatik, Typografie und Stil. Ein Klick auf einen Treffer springt im Dokument dorthin und wählt ihn mit dem Textwerkzeug aus.
   - **Live:** überwacht den Textrahmen, in dem du gerade schreibst, und zeigt Terminologie-Vorschläge sofort an.
   - **Suche:** schlägt Begriffe in der Termliste nach. Von dort kannst du einen Begriff einfügen, seine verbotenen Varianten im Dokument finden oder einen neuen Begriff vorschlagen.
2. **Terminologie-Server** mit Weboberfläche: die zentrale Datenbank für alle Termlisten. Dort werden Begriffe angelegt, importiert, Vorschläge freigegeben, Benutzer verwaltet und Änderungen protokolliert. Das Plugin holt sich die Termliste automatisch von hier.

```
 Redaktion (InDesign)                         Terminologie-Verwaltung (Browser)
┌──────────────────────────┐                 ┌───────────────────────────────┐
│ Panel: Dokument│Live│Suche│  Termliste ◄──┤  Terminologie-Server           │
│  ▸ Treffer anklicken →    │  (API-Schlüssel) │  Begriffe · Vorschläge ·        │
│    Sprung + Textwerkzeug  │  Vorschläge ───►│  Import/Export · Benutzer ·     │
│  ▸ Live-Vorschläge        │                 │  Verlauf   (SQLite-Datenbank)   │
└──────────┬───────────────┘                 └───────────────────────────────┘
           │ Rechtschreibung/Grammatik
           ▼
     LanguageTool (öffentlich oder eigener Server)
```

**Das Plugin verändert das Dokument nicht.** Es verwendet keinen bedingten Text, keine Zeichenformate und keine Notizen. Geschrieben wird nur, wenn du ausdrücklich auf „Ersetzen“ oder „Einfügen“ klickst. Jede solche Aktion ist ein einzelner Rückgängig-Schritt.

## Stand und ehrliche Einordnung

| Bereich | Stand |
|---|---|
| Prüf-Logik (Terminologie, LanguageTool, Positionen) | fertig, automatisch getestet, gegen das echte LanguageTool geprüft |
| Terminologie-Server (API, Rechte, Import/Export, Verlauf) | fertig, automatisch getestet |
| Weboberfläche | fertig, im Browser durchgeklickt (auch in Handy-Breite) |
| Plugin-Panel mit Dokument, Live, Suche und Einstellungen | fertig, in einer Browser-Vorschau mit nachgebildetem InDesign und echtem Server getestet |
| **Anbindung an echtes InDesign** (`plugin/src/indesign/adapter.js`) | geschrieben nach dem InDesign-Objektmodell, **noch nicht in InDesign getestet** |
| Docker-Image | Dockerfile vorhanden, Image selbst noch nicht gebaut (Server mit derselben Dateiauswahl erfolgreich gestartet) |

Beim ersten Test in InDesign sind kleinere Anpassungen im Adapter wahrscheinlich, siehe [Checkliste](#checkliste-für-den-ersten-test-in-indesign).

---

## 1. Terminologie-Server

### Starten

Mit **Node.js 22.13 oder neuer**, ohne weitere Pakete:

```bash
ADMIN_PASSWORD='ein-sicheres-passwort' npm run server
# → http://localhost:8090/
```

Oder mit **Docker**:

```bash
docker compose up -d        # Passwort vorher in docker-compose.yml anpassen
```

Beim allerersten Start legt der Server den Benutzer **admin** und eine Beispiel-Termliste an. Fehlt `ADMIN_PASSWORD`, erzeugt er ein Zufallspasswort und gibt es einmalig im Log aus. Das Passwort änderst du nach der Anmeldung oben rechts.

| Umgebungsvariable | Standard | Bedeutung |
|---|---|---|
| `PORT` | `8090` | Port |
| `DB_FILE` | `./data/terminologie.db` | Datenbankdatei (SQLite) |
| `ADMIN_PASSWORD` | zufällig | Passwort des ersten Administrators |
| `COOKIE_SECURE` | `false` | `true`, sobald der Server per HTTPS erreichbar ist |
| `PUBLIC_READ` | `false` | `true` = das Plugin darf Termlisten ohne API-Schlüssel lesen (nur in geschützten Netzen) |
| `SEED_EXAMPLE` | `true` | `false` = keine Beispiel-Termliste beim ersten Start |

### Weboberfläche

| Bereich | Inhalt |
|---|---|
| **Begriffe** | Suche (ohne Rücksicht auf Groß-/Kleinschreibung und Umlaute), Filter nach Status und Kategorie, Anlegen und Bearbeiten |
| **Vorschläge** | Begriffe, die aus dem Plugin vorgeschlagen wurden, mit Freigeben, Bearbeiten oder Ablehnen. Erst nach der Freigabe kommen sie in InDesign an. |
| **Erlaubte Wörter** | eigenes Wörterbuch: diese Wörter meldet die Rechtschreibprüfung nicht |
| **Import / Export** | CSV aus Excel oder JSON, zusammenführen oder ersetzen; Export als CSV oder JSON; Angaben zum Verbinden des Plugins |
| **Testen** | Beispieltext einfügen und sehen, was das Plugin melden würde |
| **Verlauf** | wer wann was geändert hat |
| **Verwaltung** | Termlisten, Benutzer, API-Schlüssel (nur Administratoren) |

**Rollen:**
- **Leser:** nur ansehen.
- **Redakteur:** Begriffe bearbeiten, Vorschläge freigeben, importieren.
- **Administrator:** zusätzlich Termlisten, Benutzer, API-Schlüssel und Import mit „Ersetzen“.

### Begriffe eingeben

- **Bevorzugt (Good Word):** der richtige Begriff, z. B. „Steuergerät“.
- **Verboten (Bad Words):** einer pro Zeile.
  - Ein regulärer Ausdruck wird als `/muster/flags` geschrieben.
  - Eine eigene Meldung hängst du mit ` | Meldung` an, z. B. `Display | Nur bei Smartphones verwenden.`
- **Optionen:**
  - „Auch in Komposita finden“: *Motor*steuereinheit, Steuereinheit*sfehler*.
  - „Groß-/Kleinschreibung beachten“: „E-mail“ ist falsch, „E-Mail“ richtig.
  - „Flexionsendungen erfassen“: findet auch Controller*n*, Controller*s*.

### Betrieb

- **HTTPS:** Den Server hinter einen Reverse-Proxy stellen (IIS, nginx, Traefik o. Ä.) und `COOKIE_SECURE=true` setzen. Im Intranet ohne HTTPS gehen Passwörter und API-Schlüssel unverschlüsselt über das Netz.
- **Datensicherung:** Die Datei `terminologie.db` (bei Docker im Volume `terminologie-daten`) regelmäßig sichern. Im laufenden Betrieb geht das konsistent mit `sqlite3 terminologie.db ".backup sicherung.db"`, alternativ den Server kurz anhalten und die Datei kopieren.
- **Mehrere Termlisten:** z. B. je Produkt, Kunde oder Sprache. Jedes Plugin wählt eine davon aus.

### API (für eigene Anbindungen)

| Methode | Pfad | Zugriff |
|---|---|---|
| GET | `/api/termbases` | API-Schlüssel oder Anmeldung |
| GET | `/api/termbases/:id/revision` | API-Schlüssel oder Anmeldung. Die Revision steigt bei jeder Änderung. |
| GET | `/api/termbases/:id/export[?format=csv]` | API-Schlüssel oder Anmeldung; nur freigegebene Begriffe; mit ETag |
| POST | `/api/termbases/:id/proposals` | API-Schlüssel (mit Vorschlagsrecht) |
| GET/POST/PUT/DELETE | `/api/termbases/:id/terms`, `/api/terms/:id` | angemeldete Benutzer je nach Rolle |

Den API-Schlüssel sendest du als `Authorization: Bearer tpk_…`.

---

## 2. InDesign-Plugin

### Installation

1. Das **UXP Developer Tool** über die Creative Cloud App installieren.
2. InDesign starten.
3. Im UXP Developer Tool **Add Plugin** wählen, `plugin/manifest.json` auswählen und **Load** klicken.
4. In InDesign das Panel über **Plug-ins → Terminologieprüfung** öffnen.

Zum Verteilen an die Redaktion erzeugst du ein Installationspaket mit `npm run package`. Das legt `dist/…ccx` an, und ein Doppelklick darauf installiert das Plugin über die Creative Cloud.

### Mit der zentralen Datenbank verbinden

1. In der Weboberfläche unter **Verwaltung → API-Schlüssel** einen Schlüssel erstellen.
2. Im Plugin **⚙ Einstellungen → Termliste** öffnen:
   - Quelle „Zentrale Datenbank“ wählen.
   - Server-Adresse und API-Schlüssel eintragen.
   - **Termlisten laden** klicken und die passende Termliste auswählen.
3. Optional deinen Namen eintragen. Er erscheint bei Vorschlägen in der Weboberfläche.

Das Plugin fragt alle paar Minuten (Einstellung „Abgleich alle … Min.“) nur die Revisionsnummer ab. Die komplette Liste lädt es nur, wenn sich etwas geändert hat. Die zuletzt geladene Liste bleibt gespeichert, das Plugin arbeitet also auch ohne Netz weiter. Oben im Panel erscheint dann ein Hinweis.

Ohne Server funktioniert das Plugin mit einer lokalen Datei. Dazu stellst du die Quelle auf „Datei“ und importierst JSON oder CSV (Formate siehe unten).

### Bedienung

**Dokument**
- **Dokument prüfen** erstellt die Liste aller Hinweise. Die Chips oben filtern nach Art (Terminologie, Rechtschreibung, Grammatik, Typografie, Stil).
- Ein Klick auf den Kontext eines Treffers springt dorthin und wählt das Wort mit dem **Textwerkzeug** aus. Hat sich der Text inzwischen verschoben, sucht das Plugin das nächstgelegene Vorkommen. Ist das Wort weg, meldet es „vermutlich bereits korrigiert“.
- **◀ ▶** gehen die Treffer der Reihe nach durch.
- Pro Treffer gibt es **Ersetzen** (grüne Schaltfläche), **Alle ersetzen**, **Ignorieren** und **Immer ignorieren** bzw. **Zum Wörterbuch**.
- „Liste automatisch aktualisieren“ prüft nach der ersten Prüfung geänderte Textabschnitte erneut, sobald du eine kurze Tipp-Pause machst.

**Live**
- Überwacht den Textrahmen, in dem der Textcursor steht (auch Tabellenzellen und Fußnoten).
- Terminologie-Treffer erscheinen etwa eine Sekunde nach der Eingabe. Die Prüfung läuft lokal, ohne Netz und ohne LanguageTool.
- **Am Cursor:** Steht der Cursor auf einem verbotenen Begriff, siehst du ihn hier direkt mit Ersetzungsvorschlag. Steht er auf einem bevorzugten Begriff, bestätigt das Panel ihn und zeigt den Hinweis dazu.
- Darunter folgen die Treffer im aktuellen Absatz und dann die weiteren Treffer im Textrahmen.

**Suche**
- Durchsucht die Termliste nach bevorzugten und verbotenen Begriffen, Hinweisen und Kategorien. Groß-/Kleinschreibung und Umlaute spielen keine Rolle: „steuergerat“ findet „Steuergerät“.
- **Einfügen** setzt den bevorzugten Begriff am Cursor ein oder ersetzt die Auswahl.
- **Im Dokument** listet alle verbotenen Varianten dieses Eintrags im Dokument auf, mit Sprung und Ersetzen.
- **Begriff vorschlagen** schickt einen fehlenden Begriff an die Weboberfläche. Markierter Text wird als verbotener Begriff vorausgefüllt.

### Grenzen der Ersetzungsvorschläge

Das Plugin passt Großschreibung, Versalien und Kompositum-Teile an, aber keine Grammatik:
- Aus „Controllern“ wird „Steuergerät“, mit dem Hinweis „Endung ggf. anpassen“.
- Bei trennbaren Verben wird aus „downloaden Sie“ das falsche „herunterladen Sie“.

Für solche Fälle trägst du in der Termliste am besten keinen bevorzugten Begriff ein, sondern nur einen Hinweis.

---

## 3. Termlisten-Formate (Datei-Import)

### CSV (z. B. aus Excel, als „CSV UTF-8“ speichern)

```csv
bevorzugt;verboten;hinweis;kompositum;gross_klein;flexion;kategorie
Steuergerät;Steuereinheit|Controller;Einheitliche Benennung.;ja;nein;ja;Hardware
E-Mail;Email|eMail|E-mail|Mail;Schreibweise nach Duden.;nein;ja;ja;
;selbstverständlich|natürlich;Füllwort vermeiden.;nein;nein;nein;Stil
InDesign;;;;;;
```

- Mehrere verbotene Begriffe trennst du mit `|`.
- Ohne bevorzugten Begriff wird der verbotene nur gemeldet, ohne Ersetzungsvorschlag.
- Steht in einer Zeile nur ein bevorzugter Begriff, gilt er als erlaubtes Wort.
- Vorlage: `plugin/terms/vorlage.csv`

### JSON

```json
{
  "name": "Handbuch-Terminologie",
  "allowed": ["InDesign", "USB-C"],
  "terms": [
    { "preferred": "Steuergerät", "forbidden": ["Steuereinheit", "Controller"], "note": "Einheitliche Benennung.", "compounds": true },
    { "preferred": "Wählen Sie", "forbidden": [{ "regex": "\\b[Kk]licken Sie\\b", "message": "Geräteneutral formulieren." }] }
  ]
}
```

Bevorzugte Begriffe schützen ihre Bestandteile: „Mail“ ist verboten, wird aber in „E-Mail-Adresse“ nicht gemeldet.

## 4. Sprachprüfung mit LanguageTool

Rechtschreibung, Grammatik, Typografie und Stil prüft das Plugin über LanguageTool. Die Terminologie läuft davon unabhängig.

| Variante | Einstellung „Server“ | Hinweise |
|---|---|---|
| Öffentlicher Dienst | `https://api.languagetool.org` | kostenlos, max. 20 Anfragen pro Minute. **Texte gehen an einen externen Dienst.** |
| Premium | `https://api.languagetoolplus.com` | Benutzername und API-Key eintragen |
| **Eigener Server (empfohlen)** | z. B. `http://localhost:8081` | Texte verlassen das Netzwerk nicht |

```bash
# LanguageTool von https://languagetool.org/download/ herunterladen und entpacken (Java 17+), dann:
java -cp languagetool-server.jar org.languagetool.server.HTTPServer --port 8081 --allow-origin
```

Fällt LanguageTool aus, läuft die Terminologieprüfung weiter.

---

## Ohne InDesign ausprobieren

```bash
npm test                                   # alle automatischen Tests (Plugin, Server, Zusammenspiel)
npm run server                             # Terminologie-Server: http://localhost:8090/
npm run preview                            # Plugin-Vorschau:     http://localhost:8080/
npm run check -- tools/beispieltext.txt    # Textdatei mit Termliste + LanguageTool prüfen
```

Die **Plugin-Vorschau** lädt das echte Panel und die echte Steuerung mit einem nachgebildeten InDesign-Dokument. Klick ins Textfeld und tipp: Der Live-Modus reagiert wie in InDesign.

URL-Parameter:
- `?server=http://localhost:8090&key=tpk_…&tb=1` verbindet die Vorschau mit dem lokalen Terminologie-Server.
- `?offline` schaltet LanguageTool ab.

Die Nachbildung bricht mit einem Fehler ab, sobald Code auf bedingten Text oder Formatierungen zugreift. Ein Test stellt außerdem sicher, dass solcher Code im Plugin gar nicht vorkommt.

## Projektstruktur

```
plugin/                       ← InDesign-Plugin (wird als .ccx verpackt)
  manifest.json
  main.js                     Einstiegspunkt
  src/core/                   Prüf-Logik, unabhängig von InDesign (auch vom Server genutzt)
    termMatcher.js              Good/Bad Words, Flexion, Komposita
    termbase.js                 JSON-/CSV-Format
    termServer.js               Client für den Terminologie-Server
    languageTool.js, batching.js, sanitize.js, checker.js, fold.js, …
  src/indesign/adapter.js     ← ALLE Zugriffe auf das InDesign-Objektmodell
  src/controller.js           Dokumentprüfung, Live-Modus, Suche, Abgleich, Ersetzen
  src/ui/                     Panel und Speicherung
server/                       ← Terminologie-Server
  src/server.js               Start, Konfiguration
  src/app.js                  HTTP-API, Rechte
  src/repository.js           Termlisten, Begriffe, Import/Export, Verlauf
  src/auth.js                 Passwörter, Sitzungen, API-Schlüssel
  src/db.js                   SQLite-Schema
  web/                        Weboberfläche (ohne Framework, ohne Build)
test/                         automatische Tests (node --test)
dev/                          Plugin-Vorschau mit InDesign-Nachbildung
tools/                        Kommandozeilen-Prüfung, Packaging
Dockerfile, docker-compose.yml
```

## Checkliste für den ersten Test in InDesign

Ohne InDesign nicht prüfbar. Wenn etwas hakt, liegt die Ursache fast sicher in `plugin/src/indesign/adapter.js`. Fehlermeldungen findest du im UXP Developer Tool unter **Debug** in der Konsole.

1. Erscheint das Panel? Wird die Termliste vom Server geladen (Einstellungen → „… Begriffe aus …“)?
2. **Dokument prüfen** mit Text, Tabelle und Fußnote: Werden alle drei gefunden?
3. Klick auf einen Treffer: Springt InDesign hin, ist das Wort markiert und das **Textwerkzeug** aktiv? Das gilt auch bei bedingten Trennstrichen, verankerten Objekten und Seitenzahlvariablen im Text.
4. Ist das Dokument nach dem Prüfen unverändert, ohne Sternchen im Titel und mit leerer Rückgängig-Liste?
5. **Live:** Cursor in einen Textrahmen setzen und einen verbotenen Begriff tippen. Erscheint er nach etwa einer Sekunde? Funktioniert das auch in einer **Tabellenzelle** und einer **Fußnote**? Bei Zellen ist die Zählweise der Cursorposition die größte Unbekannte.
6. Steht der Cursor auf einem verbotenen Begriff, erscheint dann „Am Cursor“ mit dem richtigen Vorschlag?
7. **Suche → Einfügen:** Wird der Begriff am Cursor eingefügt? Ist das ein einziger Rückgängig-Schritt?
8. Ersetzen und Alle ersetzen: Ist es jeweils ein Rückgängig-Schritt?
9. Läuft InDesign beim Tippen in einem großen Dokument (100+ Seiten) mit aktivem Live-Modus flüssig?
10. Erreicht das Plugin einen Server, der nur per **http://** (ohne HTTPS) läuft? UXP kann das je nach Version blockieren. Dann den Server per HTTPS anbieten.

## Mögliche Erweiterungen

- Anmeldung an der Weboberfläche über Active Directory / Single Sign-on
- Mehrsprachige Termeinträge (Äquivalente je Sprache), TBX-Import
- Lemmatisierung, damit Flexion und trennbare Verben korrekt ersetzt werden
- Prüfbericht als PDF oder CSV, Prüfung vor dem Export als „Quality Gate“
- Echte Wellenlinien im Text: nur mit einem zusätzlichen nativen C++-Plugin möglich
