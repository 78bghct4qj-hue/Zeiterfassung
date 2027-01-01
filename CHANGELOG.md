# Änderungsprotokoll

Alle wichtigen Änderungen an der Zeiterfassung. Versionen folgen [Semantic Versioning](https://semver.org/lang/de/).

## [Unveröffentlicht]

### Neu
- **Fehlende Personen aus Kimai anlegen:** Einstellungen → Kimai → „Kimai-Benutzer laden“ legt Personen, die in Kimai
  Zeiten haben und hier fehlen, auf Knopfdruck an und ordnet sie zu.

### Behoben
- **Zeiten neuer Personen fehlten ohne Hinweis:** Ein Namensvorschlag sah in der Kimai-Zuordnung wie bereits gespeichert aus.
  Jetzt ist nur die gespeicherte Zuordnung ausgewählt. Der Betreiber sieht in „Monat“, wessen Kimai-Zeiten fehlen, und
  nach dem Zuordnen wird bei aktiver Anbindung sofort abgeglichen.

## [1.2.1] – 2026-12-02

### Behoben
- **Namen im Arbeitszeitnachweis (PDF):** Buchstaben außerhalb des westeuropäischen Zeichensatzes (z. B. ș, ć, ł, ă, ễ)
  erschienen als „?“. Sie werden jetzt in den nächsten lateinischen Buchstaben umgeschrieben (ș → s, ł → l);
  unsichtbare Zeichen und Emojis fallen weg. ä, ö, ü, ß, é, š, ž usw. bleiben unverändert.

## [1.2.0] – 2026-12-02

### Neu
- **Teams:** Im Team-Dialog legst du fest, in welchen Bereichen eine Person arbeitet. Sie sieht im Plan nur deren Schichten,
  wählt beim Stempeln nur diese Bereiche und wird von „Plan erstellen“ nur dort eingeteilt. Nichts angehakt = alle Bereiche.
  Die Teamliste lässt sich nach Bereich filtern; beim Einteilen stehen Personen aus anderen Teams am Ende.
- **Nicht an die Lohnbuchhaltung:** Personen wie Inhaber oder Familie stempeln normal, fehlen aber in Versand, ZIP, CSV
  und DATEV. In „Monat“ bleiben ihre Stunden sichtbar (Etikett „kein Versand“), offene Buchungen von ihnen blockieren den Versand nicht.
- **Benachrichtigungen wählen:** Jeder stellt unter Einstellungen → Anmeldung, Benachrichtigungen selbst ein, welche Hinweise
  er bekommt (neue Einteilung, nicht eingestempelt, vergessen auszustempeln; Admins zusätzlich Minijob-Grenze).

### Umstellung von 1.1
- Keine Handgriffe nötig. Bestehende Personen sind allen Bereichen zugeordnet und bleiben im Versand.

## [1.1.0] – 2026-12-02

Aus der Zeiterfassung wird ein Werkzeug für Betriebe mit Aushilfen und Minijobbern: **Dienstplan → Stempeln → Nachweis**.

### Neu
- **Bereiche** (z. B. Hofladen, Markt, Ernte): beim Stempeln und Nachtragen wählbar, im PDF als eigene Spalte
  mit Stunden je Bereich, optional mit Kostenstelle für DATEV.
- **Dienstplan** statt Markt-Planer (Reiter „Plan“):
  - wiederkehrende Schichten je Bereich und Einzelschichten mit Hinweis, z. B. „Inventur“
  - Zusagen je Schicht, faire Einteilung ohne zeitliche Überschneidungen
  - Leitungs-Merkmal mit frei wählbarem Namen (z. B. Hänger-Fahrer) und früherer Beginn für alle, die am Betrieb starten
  - vergangene Schichten ohne Stempel mit einem Tipp als Arbeitszeit buchen, Plan als Text für WhatsApp
- **Stundenlohn und Minijob-Grenze:**
  - Stundenlohn je Person mit „gilt ab Monat“, Minijob-Kennzeichen, Verdienst in Zeit, Monat und Team
  - Grenze automatisch aus dem Mindestlohn (× 130 ÷ 3, aufgerundet; 2026: 603 €, 2027: 633 €), Mindestlohn je Jahr einstellbar
  - Warnung bei Monat über der Grenze, Jahresdurchschnitt über der Grenze, Jahressumme über der Jahresgrenze und
    Monat über der doppelten Grenze – auch mit bereits eingeteilten Schichten
  - „Plan erstellen“ teilt Minijobber, die damit über die Grenze kämen, nur ein, wenn sonst niemand kann
  - Hinweis bei Stundenlohn unter dem Mindestlohn
- **Stempeln ohne Netz:** Die App startet auch ohne Empfang; Stempel werden mit der echten Uhrzeit gespeichert und
  nachgereicht (höchstens 48 Stunden alt, nie in der Zukunft, doppelt gesendete werden erkannt) und sind als
  „offline gestempelt“ gekennzeichnet.
- **NFC-Tags** je Bereich: antippen stempelt ein, aus oder wechselt den Bereich. Tag direkt aus der App beschreiben
  (Chrome auf Android) oder Link kopieren.
- **Benachrichtigungen** (Web-Push, Ende-zu-Ende verschlüsselt, ohne Zusatzpakete): neue Einteilung, Schicht begonnen
  aber nicht eingestempelt, vergessen auszustempeln, Minijob-Grenze an die Verwaltung.
- **Export:** Summen je Person und alle Buchungen als CSV (Excel), Importdatei für **DATEV LODAS**
  (Stunden je Person und Kostenstelle); Beraternummer, Mandantennummer und Lohnart in den Einstellungen,
  Personalnummer im Team.
- Bereich einer laufenden Buchung korrigierbar; Versionsnummer unten in den Einstellungen.

### Geändert
- Reiter „Markt“ heißt jetzt „Plan“; alte Lesezeichen auf `#markt` funktionieren weiter.
- Einstellungen „Markt-Planer“ aufgeteilt in „Bereiche und Schichten“ und „Dienstplan“; neu sind „Lohn und Minijob-Grenze“
  und „Export für die Lohnbuchhaltung“. „Anmeldung und Passwort“ heißt jetzt „Anmeldung, Benachrichtigungen“.
- Der Service Worker hält die Oberfläche für den Betrieb ohne Netz vor (Daten werden nie zwischengespeichert).

### Umstellung von 1.0
- Der bisherige Markt-Planer wird beim ersten Start **automatisch und einmalig** übernommen: Bereich „Markt“ mit
  wiederkehrenden Schichten an den bisherigen Markttagen und -zeiten; Zusagen, Einteilungen, Personen je Tag,
  „Hänger-Fahrer“ und „Start am Hof“ bleiben erhalten. **Vorher den Ordner `data/` sichern** – die Umstellung lässt sich
  nicht zurückdrehen.
- Nach dem Update weitere Bereiche (z. B. Hofladen) unter Einstellungen → Bereiche und Schichten anlegen.
- Beim ersten Lauf der Benachrichtigungen wird nur der Bestand gemerkt, damit nach dem Update keine Flut alter Hinweise kommt.

### Entfernt
- `migrate-planner.js` (Import aus dem früheren, eigenständigen Planer) – nicht mehr nötig.

### Behoben
- Ein Test der Pausenregeln schlug am Monatsanfang fehl (abhängig vom Kalendertag, nicht vom Code).

## [1.0.0] – 2026-12-01

Erste öffentliche Version.

- Stempeln live und Nachtragen, automatische und individuelle Pausen
- Mehrere Firmen, privater Bereich, Team mit Rollen
- Monats-PDF je Person, Versand per Mail an die Lohnbuchhaltung (auf Wunsch automatisch), ZIP-Export
- Wochenmarkt-Planer (Zusagen, Einteilung, WhatsApp-Text, Übernahme als Arbeitszeit)
- Anmeldung über Pocket ID (OIDC) oder Passwort, Passwort-Anmeldung auf das Heimnetz beschränkbar
- Nur lesende Kimai-Anbindung
- Installierbar als App (PWA)
- Unveränderliches Änderungsprotokoll, Aufbewahrung ≥ 24 Monate (MiLoG)
- Lizenz AGPL-3.0

[1.2.1]: https://github.com/78bghct4qj-hue/Zeiterfassung/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/78bghct4qj-hue/Zeiterfassung/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/78bghct4qj-hue/Zeiterfassung/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/78bghct4qj-hue/Zeiterfassung/releases/tag/v1.0.0
