# Zeiterfassung

[![Lizenz: AGPL-3.0](https://img.shields.io/badge/Lizenz-AGPL--3.0-blue.svg)](LICENSE)
[![Version](https://img.shields.io/badge/Version-1.2.0-green.svg)](CHANGELOG.md)
![Node 22.13+](https://img.shields.io/badge/Node-22.13%2B-informational.svg)
![Keine Abhängigkeiten](https://img.shields.io/badge/npm--Abh%C3%A4ngigkeiten-0-brightgreen.svg)

Selbst gehostete Zeiterfassung mit Dienstplan für Betriebe mit Aushilfen und Minijobbern – **Dienstplan → Stempeln → Nachweis**.
Entstanden auf einem Bio-Bauernhof (Hofladen und Wochenmarkt) als Ersatz für Kimai/timeCard. Läuft mit Node.js und SQLite,
ohne ein einziges npm-Paket, in einem Docker-Container.

> **Stand:** Version 1.2 – im Einsatz auf einem Hof, für weitere Betriebe noch jung. Die Oberfläche ist auf Deutsch.
> Rückmeldungen, Fehlerberichte und Ideen sind ausdrücklich willkommen, siehe [Mitmachen](#mitmachen).
> Der Autor ist kein Steuer- oder Rechtsberater: Prüfe selbst, ob der Nachweis für deine Pflichten (z. B. MiLoG) genügt.
> Was sich geändert hat, steht im [Änderungsprotokoll](CHANGELOG.md).

<p align="center">
  <img src="docs/screenshots/zeit.png" width="24%" alt="Zeit: Bereich wählen, stempeln, Verdienst und Minijob-Grenze">
  <img src="docs/screenshots/plan-mitarbeiter.png" width="24%" alt="Plan: Mitarbeiter sagen je Schicht zu">
  <img src="docs/screenshots/plan-verwaltung.png" width="24%" alt="Plan: Einteilung mit Warnung zur Minijob-Grenze">
  <img src="docs/screenshots/monat.png" width="24%" alt="Monatsübersicht mit Verdienst und Versand">
</p>
<p align="center">
  <img src="docs/screenshots/team.png" width="24%" alt="Team mit Stundenlohn und Status">
  <img src="docs/screenshots/bereiche.png" width="24%" alt="Bereiche und wiederkehrende Schichten">
  <img src="docs/screenshots/einstellungen.png" width="24%" alt="Einstellungen">
</p>

*Alle Bilder zeigen erfundene Beispieldaten. Der Monatsnachweis als PDF:*

<p align="center"><img src="docs/screenshots/arbeitszeitnachweis.png" width="60%" alt="Arbeitszeitnachweis als PDF mit Bereichen"></p>

## Funktionen

**Stempeln**
- Ein- und ausstempeln am Handy, Zeiten nachtragen, automatische Pausen nach Regeln (Standard nach § 4 ArbZG) oder eigene Pause
- Bereiche wie Hofladen, Markt oder Ernte – beim Stempeln wählbar, im Nachweis mit Stunden je Bereich
- **Ohne Netz:** Die App startet auch ohne Empfang und reicht Stempel mit der echten Uhrzeit nach
- **NFC-Tag** am Eingang: antippen stempelt ein, aus oder wechselt den Bereich
- Installierbar als App (PWA) auf Android und iPhone

**Dienstplan**
- Wiederkehrende Schichten je Bereich (z. B. Mi und Sa 06:30–14:00, 3 Personen) und Einzelschichten
- Mitarbeiter sagen je Schicht zu, „Plan erstellen“ verteilt fair und ohne Überschneidungen
- Teams: wer in welchem Bereich arbeitet – sieht nur dessen Schichten und wird nur dort eingeteilt
- Merkmal für Schichtleitung (z. B. Hänger-Fahrer), früherer Beginn für alle, die am Betrieb starten
- Plan als Text für WhatsApp, vergangene Schichten mit einem Tipp als Arbeitszeit buchen

**Lohn und Minijob**
- Stundenlohn je Person (gültig ab Monat), Verdienst in Zeit, Monat und Team
- Warnung vor der Minijob-Verdienstgrenze – im Monat, im Jahresdurchschnitt und schon beim Einteilen
- Grenze automatisch aus dem Mindestlohn (× 130 ÷ 3; 2026: 603 €, 2027: 633 €), Hinweis bei Lohn unter Mindestlohn

**Nachweis und Lohnbuchhaltung**
- Ein PDF je Person und Monat (§ 17 MiLoG), per Mail an die Lohnbuchhaltung – auf Wunsch automatisch
- CSV (Summen und Buchungen) und Importdatei für **DATEV LODAS**
- Personen wie Inhaber oder Familie lassen sich aus Versand und Export ausnehmen
- Monat nach dem Versand für Mitarbeiter gesperrt, unveränderliches Änderungsprotokoll, Aufbewahrung ≥ 24 Monate

**Benachrichtigungen** (Web-Push, Ende-zu-Ende verschlüsselt)
- Neue Einteilung · Schicht begonnen, aber nicht eingestempelt · vergessen auszustempeln · Minijob-Grenze (an die Verwaltung)
- Jeder wählt selbst, welche davon er bekommt

**Organisation**
- Mehrere Firmen mit Umschalter, private Zeiterfassung nur für den Inhaber
- Anmeldung über Pocket ID (OIDC) oder Passwort, Passwort-Anmeldung auf das Heimnetz beschränkbar
- Nur lesende Kimai-Anbindung für den Umstieg

## In English

A self-hosted time-tracking and shift-planning web app for small businesses in Germany that rely on mini-jobbers and
part-time helpers: plan shifts per area, let staff mark their availability, clock in on the phone (also offline or via NFC tag),
and get one PDF time sheet per person and month (German minimum-wage law, MiLoG), e-mailed to the payroll accountant,
plus CSV and DATEV LODAS export. It warns before a mini-jobber exceeds the monthly earnings limit and sends push reminders.
Runs on Node.js 22.13+ with SQLite and **no npm dependencies**. The user interface is German only; translations are welcome.

## Schnellstart (Docker)

```bash
git clone https://github.com/78bghct4qj-hue/Zeiterfassung.git zeiterfassung && cd zeiterfassung
cp .env.example .env && nano .env      # ADMIN_PASSWORD setzen (mind. 10 Zeichen), Namen anpassen
docker compose up -d --build
```

Die App lauscht auf Port **36700** (in `docker-compose.yml` änderbar). Erster Start: mit `ADMIN_LOGIN` / `ADMIN_PASSWORD` anmelden;
die erste Firma (`FIRST_ORG_NAME`) wird mit Pausenregeln (> 6 h: 30 Min, > 9 h: 45 Min) und eingeschaltetem Dienstplan angelegt.

Ohne Docker: `ADMIN_PASSWORD=… DATA_DIR=./data node server.js`

**Hinter einem Reverse Proxy** (Nginx Proxy Manager, Caddy, Cloudflare Tunnel …): auf `http://<server>:36700` zeigen, HTTPS am Proxy.
`TRUST_PROXY=1` ist in der Compose-Datei bereits gesetzt. Betreibe die App nicht ohne HTTPS im Internet –
Installation als App, Offline-Betrieb, NFC und Benachrichtigungen funktionieren ohnehin nur über HTTPS.

## Aktualisieren

```bash
cd zeiterfassung
cp -a data data-backup-$(date +%F)     # vorher sichern
git pull                                # oder einen bestimmten Stand: git fetch --tags && git checkout v1.2.0
docker compose up -d --build
```

Danach die Seite im Browser einmal neu laden. Datenbank-Änderungen laufen beim Start automatisch.

**Von 1.0 auf 1.1:** Der bisherige Markt-Planer wird beim ersten Start einmalig in den Dienstplan übernommen –
als Bereich „Markt“ mit wiederkehrenden Schichten an den bisherigen Markttagen; Zusagen, Einteilungen, „Hänger-Fahrer“ und
„Start am Hof“ bleiben erhalten. Diese Umstellung lässt sich nicht zurückdrehen, deshalb vorher `data/` sichern.
Weitere Bereiche (z. B. Hofladen) danach unter Einstellungen → Bereiche und Schichten anlegen.

## Erste Schritte in der App

1. **Einstellungen → Mailkonten** (Betreiber): SMTP-Server, Port, Verschlüsselung (STARTTLS 587 oder SSL 465), Benutzer,
   Passwort, Absender → „Verbindung testen“. Das Passwort wird verschlüsselt gespeichert.
2. **Einstellungen → Versand an die Lohnbuchhaltung:** Empfänger, Mailkonto, Versandart, Versandtag, „automatisch senden“.
3. **Team:** Mitarbeiter mit dem Namen anlegen, wie er in Pocket ID steht – beim ersten Login wird darüber zugeordnet.
   Optional Teams (Bereiche), Stundenlohn, Minijob, Personalnummer, „Hänger-Fahrer“ / „Startet am Betrieb“,
   „Nicht an die Lohnbuchhaltung“. „Mich selbst als Mitarbeiter
   eintragen“, wenn du auch selbst stempelst.
4. **Einstellungen → Bereiche und Schichten:** Bereiche anlegen (z. B. Hofladen, Markt) und je Bereich die wiederkehrenden
   Schichten eintragen (Wochentag, Beginn, Ende, Personen). Unter „NFC-Tag zum Stempeln“ steht der Link für den Tag.
5. **Einstellungen → Dienstplan:** einschalten, Wochen im Voraus, Name des Leitungs-Merkmals.
6. Optional **Einstellungen → Export für die Lohnbuchhaltung** (DATEV-Nummern) und **Lohn und Minijob-Grenze**.
7. Jeder schaltet auf seinem Handy **Benachrichtigungen** ein (Einstellungen → Anmeldung, Benachrichtigungen;
   iPhone: erst die App installieren, ab iOS 16.4).

## Im Alltag

**Mitarbeiter:** *Plan* – je Schicht „Kann“ oder „Kann nicht“ antippen, eigene Einteilung sehen. *Zeit* – Bereich wählen,
„Arbeit beginnen“, „Arbeit beenden“ (oder NFC-Tag antippen); Vergessenes nachtragen oder die geplante Zeit übernehmen.

**Verwaltung:** *Plan* – „Plan erstellen“, einzelne Personen ein- und austragen (⚠ = Minijob-Grenze), Text für WhatsApp
kopieren, vergangene Schichten als Arbeitszeit buchen. *Monat* – Stunden und Verdienst prüfen, Zeiten korrigieren,
„An Lohnbuchhaltung senden“, PDFs, CSV oder DATEV herunterladen. *Team* – Personen, Löhne, Rechte.

**Ohne Netz** merkt sich die App Stempel mit der echten Uhrzeit und reicht sie nach (höchstens 48 Stunden).
Im Nachweis stehen sie als „offline gest.“, im Protokoll als „Offline eingestempelt/ausgestempelt“.

## Rechtliches – was die App abdeckt und was nicht

- **Aufzeichnung (§ 17 MiLoG):** Beginn, Ende und Dauer der täglichen Arbeitszeit; Einträge, die später als 7 Tage nach dem
  Arbeitstag erfasst werden, sind gekennzeichnet. Aufbewahrung einstellbar, mindestens 24 Monate.
- **Pausen (§ 4 ArbZG):** Standardregeln > 6 h 30 Min, > 9 h 45 Min; je Firma und Person anpassbar.
- **Minijob-Grenze (§ 8 SGB IV):** Die App rechnet nur mit den Stunden und Löhnen aus diesem Betrieb. Zuschläge,
  Einmalzahlungen und Minijobs bei anderen Arbeitgebern kennt sie nicht – verbindlich prüft die Lohnbuchhaltung.
- **DATEV:** Das LODAS-Format folgt der öffentlichen ASCII-Satzbeschreibung; die erste Datei bitte von der Lohnbuchhaltung
  testweise einlesen lassen.
- **Datenschutz:** Alle Daten bleiben auf deinem Server. Für Benachrichtigungen werden verschlüsselte Nachrichten über die
  Push-Dienste von Google/Apple/Mozilla zugestellt; deren Inhalt können diese nicht lesen.

## Anmeldung über Pocket ID

1. In Pocket ID einen OIDC-Client anlegen. Callback-URL: `https://<adresse-der-zeiterfassung>/api/oidc/callback`
   (wird unter Einstellungen → Anmeldung angezeigt).
2. **Einstellungen → Anmeldung (Pocket ID):** Pocket-ID-Adresse, Adresse der Zeiterfassung, Client-ID und
   Client-Secret eintragen, „Anmeldung über Pocket ID einschalten“ → Speichern → Verbindung testen.
3. **Einstellungen → Anmeldung, Benachrichtigungen:** das eigene Betreiberkonto mit Pocket ID verknüpfen
   (Betreiber werden nie über den Namen zugeordnet).
4. Alle anderen melden sich einfach mit Pocket ID an. Beim ersten Login wird über den Namen zugeordnet
   (Groß-/Kleinschreibung, Akzente und doppelte Leerzeichen egal) und danach fest über die Pocket-ID-Kennung verknüpft.
   Kein oder mehrdeutiger Treffer → erscheint unter **Offene Anmeldungen** und wird dort zugeordnet.
5. Optional „Passwort-Anmeldung nur für den Betreiber“ und „nur im Heimnetz“ – der Betreiber-Zugang bleibt als Notfallzugang.

## Kimai (nur lesen)

**Einstellungen → Kimai:** Adresse (intern erreichbar, z. B. `http://<IP>:<Port>`), API-Token eines Kimai-Administrators,
Zielfirma, „importieren ab“ → Verbindung testen → Kimai-Benutzer den Personen zuordnen → „Jetzt abgleichen“.
Ohne Zuordnung werden keine Zeiten übernommen; „Monat“ weist den Betreiber darauf hin. Wer hier noch fehlt, lässt sich mit
„Fehlende Personen aus Kimai anlegen“ übernehmen. Danach läuft der Abgleich automatisch. Importierte Buchungen sind schreibgeschützt, solange die Verbindung aktiv ist.
Zum Umstieg die Verbindung abschalten; die Buchungen bleiben als normale Daten erhalten.

„Kimai-Zeiten als Ortszeit lesen“ (Standard: an): Manche Kimai-Installationen liefern jede Zeit mit `+0000`, obwohl die
Uhrzeit die angezeigte Ortszeit ist. Die App ignoriert dann die Zonenangabe und übernimmt die Uhrzeit, wie sie in Kimai steht.

## Betrieb

* **Sicherung:** Ordner `data/` (enthält `zeit.db` und `app.key`) regelmäßig sichern, z. B. per Backup-Job auf einen anderen Rechner.
  Ohne `app.key` sind gespeicherte Mail-/Kimai-Passwörter nicht mehr lesbar (neu eingeben genügt).
* **Passwort vergessen:** `docker compose exec zeiterfassung node reset-password.js admin 'NeuesPasswort123'`
* **Tests:** `npm test` (benötigt `openssl` für den TLS-Test)
* **Zeitzone:** `TIMEZONE=Europe/Berlin`; Zeiten werden intern als UTC gespeichert.
* **Ausgehende Verbindungen:** SMTP zum Mailserver, optional Kimai und Pocket ID, für Benachrichtigungen HTTPS zu den
  Push-Diensten von Google, Apple und Mozilla. Sonst nichts – keine Telemetrie.

## Sicherheit – ehrliche Grenzen

* Der Betreiber kann Passwörter setzen; wer Zugriff auf den Server und die Datenbankdatei hat, kann Daten technisch lesen.
  Private Bereiche sind in der App abgeschottet (auch nicht für den Betreiber sichtbar), aber nicht
  gegen den Serveradministrator verschlüsselt.
* Mails mit PDFs sind nur durch die TLS-Verbindung zum Mailserver geschützt (kein passwortgeschütztes ZIP). Das Serverzertifikat wird immer geprüft.
* Nach erfolgreichem Versand ist der Monat für Mitarbeiter gesperrt; Änderungen der Verwaltung danach werden protokolliert
  (`edit_after_send`). Das Protokoll ist per Datenbank-Trigger nicht änderbar.
* Das PDF dient als Arbeitszeitnachweis (Beginn, Ende, Pause, Netto); Zuschläge werden bewusst nicht berechnet.
* Offline-Stempel werden mit der Uhrzeit des Handys nachgereicht (höchstens 48 Stunden, nie in der Zukunft) und im Nachweis
  gekennzeichnet. Ein NFC-Tag enthält nur einen Link – er beweist nicht, dass jemand vor Ort war.
* Stundenlöhne sehen nur Admins der Firma; jeder Mitarbeiter sieht höchstens seinen eigenen Verdienst (abschaltbar).

## Passwort-Anmeldung nur im Heimnetz

Einstellungen → Anmeldung (Pocket ID) → „Passwort-Anmeldung nur im Heimnetz“. Als Heimnetz gilt jede Anfrage mit privater Absenderadresse (10.x, 172.16–31.x, 192.168.x),
die **nicht** über Cloudflare kommt. Über die öffentliche Adresse (z. B. Cloudflare Tunnel) ist die Passwort-Anmeldung dann gesperrt, auch wenn man zu Hause sitzt.
Für den Zugriff aus dem Heimnetz braucht es eine interne Adresse ohne Cloudflare, z. B. `http://192.168.1.10:36700` oder einen eigenen Host im Reverse Proxy,
der nur per lokalem DNS erreichbar ist. Das Einschalten wird nur akzeptiert, wenn man selbst gerade im Heimnetz verbunden ist.
Bereits angemeldete Sitzungen bleiben gültig. Notfall: `node reset-password.js` auf dem Server funktioniert unabhängig davon.

## Mitmachen

* **Fehler und Wünsche:** als Issue anlegen (bitte ohne echte Personen-, Zeit- oder Zugangsdaten in Screenshots/Logs).
* **Sicherheitslücken:** bitte nicht öffentlich melden, sondern über „Report a vulnerability“ unter *Security* im Repository.
* **Besonders interessant für Rückmeldungen:** Erfahrungen mit dem DATEV-Import, Dienstplan in anderen Branchen
  (Gastronomie, Handel, Vereine), Sollstunden und Urlaub als Option, englische Oberfläche, QR-Code-Stempeln.
* Pull Requests sind willkommen; bitte vorher `npm test` laufen lassen. Das Projekt bleibt bewusst ohne Laufzeit-Abhängigkeiten.

## Lizenz

[GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only). Wer die Software ändert und als Dienst im Netz anbietet,
muss den geänderten Quelltext ebenfalls unter der AGPL bereitstellen.
