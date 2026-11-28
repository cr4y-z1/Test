# Terminologieprüfung für Adobe InDesign

UXP-Plugin für InDesign (ab Version 18.5 / 2023), das **im Hintergrund** prüft:

- **Terminologie**: Good Words / Bad Words aus einer eigenen Termliste (JSON oder CSV), inklusive Flexion („Controllern“), Komposita („Motorsteuereinheit“) und regulären Ausdrücken
- **Rechtschreibung, Grammatik, Typografie, Stil** über [LanguageTool](https://languagetool.org): öffentlicher Dienst, Premium oder eigener Server

Fundstellen erscheinen im Panel mit Kontext, Erklärung und Ersetzungsvorschlägen. Ein Klick auf eine Fundstelle oder die Schaltflächen ◀ ▶ wählen die Stelle im Dokument aus und rollen sie in den sichtbaren Bereich.

**Das Plugin verändert das Dokument nicht.** Es verwendet keinen bedingten Text, keine Zeichenformate und keine Notizen. Es berührt weder die Rückgängig-Liste noch die „geändert“-Anzeige. Geschrieben wird nur, wenn du ausdrücklich auf einen Ersetzungsvorschlag klickst. Jede Ersetzung ist ein einzelner Rückgängig-Schritt.

```
┌ Panel ──────────────────────────────┐
│ [Dokument prüfen] [◀] [▶] [Einst.]   │
│ ☑ Im Hintergrund prüfen              │
│ Terminologie 8 · Rechtschreibung 1 … │
│ ┃ TERMINOLOGIE                        │
│ ┃ Der »Controller« wird über USB-C … │
│ ┃ „Controller“ ist nicht zulässig.    │
│ ┃ [Steuergerät] Alle ersetzen  Ignor. │
└──────────────────────────────────────┘
```

## Stand und ehrliche Einordnung

| Bereich | Stand |
|---|---|
| Prüf-Logik (Terminologie, LanguageTool, Positionen, Bündelung) | fertig, 39 automatische Tests, gegen echtes LanguageTool getestet |
| Panel, Hintergrundprüfung, Navigation, Ersetzen, Ignorieren | fertig, in einer Browser-Vorschau mit nachgebildetem InDesign getestet |
| **Anbindung an echtes InDesign** (`src/indesign/adapter.js`) | geschrieben nach InDesign-Objektmodell, **noch nicht in InDesign getestet** |

Der erste Test in InDesign wird vermutlich noch Anpassungen im Adapter zeigen, siehe [Checkliste für den ersten Test](#checkliste-für-den-ersten-test-in-indesign). Die gesamte InDesign-spezifische Logik steckt bewusst in dieser einen Datei.

## Installation (Entwicklung)

1. **UXP Developer Tool** über die Creative Cloud App installieren (unter „Alle Apps“, Rubrik Entwicklung).
2. InDesign starten.
3. Im UXP Developer Tool: **Add Plugin** → `plugin/manifest.json` auswählen → **Load**.
4. In InDesign: **Plug-ins → Terminologieprüfung** (je nach Version auch unter **Fenster → Erweiterungen**).

Zum Verteilen an Kolleginnen und Kollegen erzeugst du ein Installationspaket:

```bash
npm run package          # erzeugt dist/de.terminologiepruefung.indesign_0.1.0.ccx
```

Ein Doppelklick auf die `.ccx`-Datei installiert das Plugin über die Creative Cloud. Alternativ geht das im UXP Developer Tool mit **Package**.

## Termliste

Beim ersten Start wird `plugin/terms/beispiel.de.json` geladen. Eigene Listen importierst du unter **Einstellungen → Importieren**. Die Datei wird verknüpft: Liegt sie zum Beispiel auf einem Netzlaufwerk, lädt **Neu laden** den aktuellen Stand. So arbeitet ein Team mit einer gemeinsamen Liste.

### CSV (z. B. aus Excel, als „CSV UTF-8“ speichern)

```csv
bevorzugt;verboten;hinweis;kompositum;gross_klein
Steuergerät;Steuereinheit|Controller;Einheitliche Benennung.;ja;nein
E-Mail;Email|eMail|E-mail|Mail;Schreibweise nach Duden.;nein;ja
;selbstverständlich|natürlich;Füllwort vermeiden.;nein;nein
InDesign;;nur als erlaubtes Wort;nein;nein
```

- Mehrere verbotene Begriffe trennst du mit `|`.
- Ohne bevorzugten Begriff wird der verbotene nur gemeldet, ohne Vorschlag.
- Ohne verbotenen Begriff gilt der Begriff nur als erlaubtes Wort, das die Rechtschreibprüfung nicht mehr anstreicht.
- Vorlage: `plugin/terms/vorlage.csv`

### JSON (alle Optionen)

```json
{
  "name": "Handbuch-Terminologie",
  "allowed": ["InDesign", "USB-C"],
  "terms": [
    {
      "preferred": "Steuergerät",
      "forbidden": ["Steuereinheit", "Controller"],
      "note": "Einheitliche Benennung.",
      "compounds": true,
      "caseSensitive": false,
      "inflect": true
    },
    {
      "preferred": "Wählen Sie",
      "forbidden": [{ "regex": "\\b[Kk]licken Sie\\b", "message": "Geräteneutral formulieren." }]
    }
  ]
}
```

| Option | Standard | Bedeutung |
|---|---|---|
| `inflect` | `true` | Findet auch Endungen wie -e, -en, -n, -s, -es, -er, -ern, -em |
| `compounds` | `false` | Findet den Begriff auch in Komposita: *Motor*steuereinheit, Steuereinheit*sfehler*, Motor-Steuereinheit |
| `caseSensitive` | `false` | Beachtet die Groß-/Kleinschreibung (z. B. „E-mail“ falsch, „E-Mail“ richtig). Der erste Buchstabe bleibt immer flexibel, wegen Satzanfang und Komposita. |

Bevorzugte Begriffe schützen ihre Bestandteile: „Mail“ ist verboten, wird aber in „E-Mail-Adresse“ nicht gemeldet.

**Grenzen der Ersetzungsvorschläge:** Das Plugin passt Großschreibung, Versalien und Kompositum-Teile an, aber keine Grammatik. Aus „Controllern“ wird „Steuergerät“ mit dem Hinweis „Endung ggf. anpassen“. Bei trennbaren Verben entsteht aus „downloaden Sie“ das falsche „herunterladen Sie“. Für solche Fälle trägst du am besten keinen `preferred`-Begriff ein, sondern nur einen erklärenden `note`.

## Sprachprüfung mit LanguageTool

| Variante | Einstellung „Server“ | Hinweise |
|---|---|---|
| Öffentlicher Dienst | `https://api.languagetool.org` | kostenlos, max. 20 Anfragen/Minute, ca. 20 KB pro Anfrage. **Texte gehen an einen externen Dienst.** |
| Premium | `https://api.languagetoolplus.com` | Benutzername und API-Key eintragen |
| **Eigener Server (empfohlen)** | z. B. `http://localhost:8081` | Texte verlassen das Netzwerk nicht, ohne Limits |

Eigener Server (Java 17 oder neuer):

```bash
# LanguageTool von https://languagetool.org/download/ herunterladen und entpacken, dann:
java -cp languagetool-server.jar org.languagetool.server.HTTPServer --port 8081 --allow-origin
```

Läuft der Server nicht auf `localhost:8081` oder `localhost:8010`, musst du seine Adresse in `plugin/manifest.json` unter `requiredPermissions.network.domains` ergänzen. UXP blockiert sonst die Verbindung.

Bei einem eigenen Server kannst du **Pause (ms)** auf `0` setzen und **Zeichen/Anfrage** erhöhen, etwa auf `50000`.

## So funktioniert die Hintergrundprüfung

- Alle *n* Sekunden (Einstellung **Intervall**) liest das Plugin die Textabschnitte des aktiven Dokuments. Dazu gehören Textabschnitte (Stories), Tabellenzellen und Fußnoten.
- Ein geänderter Abschnitt wird erst geprüft, wenn er sich eine Runde lang nicht mehr verändert hat, also wenn du aufgehört hast zu tippen. Nur geänderte Abschnitte gehen an LanguageTool, gebündelt zu möglichst wenigen Anfragen.
- Ändert sich ein Text, während die Prüfung läuft, wird er bei der nächsten Runde erneut geprüft. So stimmen die Positionen wieder.
- Die Prüfung liest nur. Sie erzeugt keine Rückgängig-Schritte und markiert das Dokument nicht als geändert.
- Fällt LanguageTool aus (kein Netz, Limit erreicht), läuft die Terminologieprüfung weiter. Nach 60 Sekunden versucht das Plugin es erneut.

### Warum keine Unterkringelung im Text?

Ein UXP-Plugin kann im Layout nichts einzeichnen, ohne das Dokument zu verändern. Echte Wellenlinien wie bei der eingebauten Rechtschreibprüfung sind nur mit einem nativen C++-Plugin möglich. Das Plugin zeigt Fundstellen deshalb über die Auswahl an (◀ ▶ oder Klick im Panel).

## Ohne InDesign ausprobieren

```bash
npm test                                   # 39 automatische Tests
npm run check -- tools/beispieltext.txt    # Textdatei mit Termliste + LanguageTool prüfen
npm run check -- text.txt --terms meine-liste.csv --server http://localhost:8081
npm run preview                            # Browser-Vorschau: http://localhost:8080/
```

Die **Browser-Vorschau** lädt das echte Panel und die echte Steuerung mit einem nachgebildeten InDesign-Dokument. Du kannst darin tippen und siehst, wie die Hintergrundprüfung reagiert. Die Nachbildung bricht mit einem Fehler ab, sobald Code auf bedingten Text oder Formatierungen zugreift. Ein automatischer Test stellt zusätzlich sicher, dass solcher Code im Plugin gar nicht vorkommt. Mit `?offline` läuft sie ohne LanguageTool, mit `?fast` mit einem Intervall von einer Sekunde.

## Projektstruktur

```
plugin/                     ← das eigentliche Plugin (wird als .ccx verpackt)
  manifest.json             UXP-Manifest (Host InDesign ≥ 18.5, Netzwerk-Freigaben)
  main.js                   Einstiegspunkt
  src/core/                 Prüf-Logik, unabhängig von InDesign (in Node getestet)
    termMatcher.js            Good/Bad Words, Flexion, Komposita
    termbase.js               JSON-/CSV-Import
    languageTool.js           LanguageTool-Client, Rate-Limit
    batching.js               Bündeln/Teilen der Texte für LanguageTool
    sanitize.js               InDesign-Sonderzeichen, Positionsumrechnung
    checker.js                Zusammenführen aller Prüfungen
  src/indesign/adapter.js   ← ALLE Zugriffe auf das InDesign-Objektmodell
  src/controller.js         Hintergrundprüfung, Navigation, Ersetzen, Ignorieren
  src/ui/                   Panel und Speicherung
  terms/                    Beispiel-Termliste, CSV-Vorlage
test/                       automatische Tests (node --test)
tools/                      Kommandozeilen-Prüfung, Packaging
dev/                        Browser-Vorschau mit InDesign-Nachbildung
```

## Checkliste für den ersten Test in InDesign

Diese Punkte konnten ohne InDesign nicht geprüft werden. Wenn etwas hakt, liegt die Ursache fast sicher in `src/indesign/adapter.js`. Die Fehlermeldungen findest du im UXP Developer Tool unter **Debug** in der Konsole.

1. Erscheint das Panel und wird die Beispiel-Termliste geladen? (Einstellungen → „9 Einträge“)
2. **Dokument prüfen** bei einem Dokument mit Text, Tabelle und Fußnote: Werden alle drei gefunden?
3. Wählen Klick auf den Kontext und ◀ ▶ genau das richtige Wort aus (`showText`), auch bei Text mit bedingten Trennstrichen, Ankerobjekten oder Seitenzahlvariablen?
4. Bleibt das Dokument nach dem Prüfen unverändert, also ohne Sternchen im Fenstertitel und mit leerer Rückgängig-Liste?
5. Ersetzen und **Alle ersetzen**: Ist es jeweils ein einziger Rückgängig-Schritt?
6. Tippen bei aktiver Hintergrundprüfung: Wird die Stelle nach kurzer Pause geprüft und erscheint sie im Panel?
7. Geschwindigkeit bei einem großen Dokument (100+ Seiten): Läuft InDesign beim Tippen flüssig? Falls nicht, das Intervall erhöhen.
8. Gesperrte Textabschnitte (InCopy) und Übersatz: Kommt eine Meldung statt eines Absturzes?

## Mögliche Erweiterungen

- TBX-Import (Austauschformat aus Terminologiesystemen) und eine zentrale Termdatenbank per URL
- Lemmatisierung, damit Flexion und trennbare Verben sauber ersetzt werden
- Eigene Stilregeln (Satzlänge, Passiv, Nominalstil) und ein Prüfbericht als PDF oder CSV
- Prüfung vor dem Export oder Speichern als „Quality Gate“
- Echte Wellenlinien im Text, ohne das Dokument zu verändern: nur mit einem zusätzlichen nativen C++-Plugin möglich (siehe oben)
