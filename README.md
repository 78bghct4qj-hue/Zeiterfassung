# Zeiterfassung

Selbst gehostete Zeiterfassung für kleine Betriebe ohne externe Abhängigkeiten (Node ≥ 22.13, SQLite, kein npm-Paket nötig).
Entstanden auf einem Bio-Bauernhof als Ersatz für Kimai/timeCard, gebaut für Minijobber und kleine Teams in Deutschland.

**Funktionen:** Stempeln live und Nachtragen · automatische und individuelle Pausen · mehrere Firmen mit Umschalter ·
privater Bereich (nur der Inhaber) · ein PDF pro Mitarbeiter und Monat, per Mail an die Lohnbuchhaltung (auf Wunsch automatisch) · CSV-Export und DATEV-LODAS-Import ·
Bereiche (z. B. Hofladen, Markt) · Dienstplan mit wiederkehrenden Schichten, Zusagen und fairer Einteilung (Plan → Arbeitszeit) ·
Stundenlohn und Warnung vor der Minijob-Verdienstgrenze (auch schon beim Einteilen) · nur lesende Kimai-Anbindung · SMTP-Anmeldung in der App ·
Anmeldung über Pocket ID (OIDC) oder Passwort · installierbar als App (PWA) · stempeln ohne Netz (wird nachgereicht) ·
stempeln per NFC-Tag je Bereich · Push-Erinnerungen (neue Einteilung, nicht eingestempelt, vergessen auszustempeln, Minijob-Grenze) ·
unveränderliches Änderungsprotokoll · Aufbewahrung ≥ 24 Monate (MiLoG).

> **Stand:** Frühe Version, im Einsatz auf einem einzelnen Hof. Die Oberfläche ist auf Deutsch. Rückmeldungen, Fehlerberichte
> und Ideen sind ausdrücklich willkommen, siehe [Mitmachen](#mitmachen).
> Der Autor ist kein Steuer- oder Rechtsberater: Das PDF ist ein Arbeitszeitnachweis, prüfe selbst, ob es für deine Pflichten (z. B. MiLoG) genügt.

<p align="center">
  <img src="docs/screenshots/zeit.png" width="19%" alt="Zeit: stempeln und Monatsliste">
  <img src="docs/screenshots/markt-mitarbeiter.png" width="19%" alt="Markt: Mitarbeiter sagen zu">
  <img src="docs/screenshots/markt-planer.png" width="19%" alt="Markt-Planer: Einteilung">
  <img src="docs/screenshots/monat.png" width="19%" alt="Monatsübersicht für die Verwaltung">
  <img src="docs/screenshots/einstellungen.png" width="19%" alt="Einstellungen">
</p>

*Alle Bilder zeigen erfundene Beispieldaten. Das Monats-PDF sieht so aus:*

<p align="center"><img src="docs/screenshots/arbeitszeitnachweis.png" width="55%" alt="Arbeitszeitnachweis als PDF"></p>

**In English:** A self-hosted time-tracking web app for small businesses in Germany (minimum-wage / MiLoG record keeping).
Employees clock in on their phone, the app deducts breaks automatically, and creates one PDF time sheet per person and month,
optionally e-mailed to the payroll accountant. It includes a small shift planner for market days, multiple companies,
OIDC sign-in (Pocket ID) and an audit log. It runs on Node.js 22.13+ with SQLite and has **no runtime dependencies**.
The user interface is currently German only; translations are welcome. Quick start: see below (Docker, one command).

## Schnellstart (Docker)

```bash
git clone <dieses Repository> zeiterfassung && cd zeiterfassung
cp .env.example .env && nano .env      # ADMIN_PASSWORD setzen (mind. 10 Zeichen), Namen anpassen
docker compose up -d --build
```

Die App lauscht auf Port **36700** (in `docker-compose.yml` änderbar). Erster Start: mit `ADMIN_LOGIN` / `ADMIN_PASSWORD` anmelden;
die erste Firma (`FIRST_ORG_NAME`) wird mit Planer und Pausenregeln (> 6 h: 30 Min, > 9 h: 45 Min) angelegt.

Ohne Docker: `ADMIN_PASSWORD=… DATA_DIR=./data node server.js`

**Hinter einem Reverse Proxy** (Nginx Proxy Manager, Caddy, Cloudflare Tunnel …): auf `http://<server>:36700` zeigen, HTTPS am Proxy.
`TRUST_PROXY=1` ist in der Compose-Datei bereits gesetzt. Betreibe die App nicht ohne HTTPS im Internet.

## Bedienung

Eine Ebene Reiter, am Handy unten: **Zeit** (stempeln, Monatsliste, nachtragen) · **Plan** (wenn der Dienstplan an ist) ·
**Monat** und **Team** (nur Admins) · **Einstellungen** (Mein Konto, Firmen-Einstellungen, für den Betreiber zusätzlich
Firmen, Personen, Anmeldung, Mailkonten, Kimai). Jeder Einstellungsbereich hat seinen eigenen Speichern-Knopf.

Alle melden sich mit ihrem eigenen Zugang an (Pocket ID, Notfallzugang mit Passwort). Persönliche Links gibt es nicht mehr;
alte Links führen zur Anmeldeseite.

## Einrichtung in der App

1. **Einstellungen → Mailkonten:** SMTP-Server, Port, Verschlüsselung (STARTTLS 587 oder SSL 465), Benutzer, Passwort,
   Absender → „Verbindung testen“. Das Passwort wird verschlüsselt gespeichert.
2. **Einstellungen → Versand an die Lohnbuchhaltung:** Empfänger, Mailkonto, Versandart, Versandtag, „automatisch senden“.
3. **Team:** Mitarbeiter mit dem Namen anlegen, wie er in Pocket ID steht. Beim ersten Pocket-ID-Login wird die Person
   darüber zugeordnet. „Mich selbst als Mitarbeiter eintragen“, wenn du auch selbst stempelst.
4. **Bereiche und Schichten:** unter Einstellungen Bereiche anlegen (z. B. Hofladen, Markt) und je Bereich die
   wiederkehrenden Schichten eintragen (Wochentag, Zeit, Personen). Beim Stempeln wählt man den Bereich, das PDF zeigt ihn
   und zählt die Stunden je Bereich zusammen.
5. **Dienstplan:** unter Einstellungen → Dienstplan einschalten. Mitarbeiter sagen unter „Plan“ je Schicht zu,
   Admins erstellen den Plan, kopieren ihn für WhatsApp und buchen vergangene Schichten mit einem Tipp als Arbeitszeit.
6. **Lohn:** im Team den Stundenlohn eintragen (freiwillig). Die App zeigt den Verdienst und warnt vor der
   Minijob-Grenze (Mindestlohn × 130 ÷ 3; 2026: 603 €). Den Mindestlohn je Jahr pflegt der Betreiber unter Einstellungen.
   Verbindlich prüft weiterhin die Lohnbuchhaltung – Zuschläge und Minijobs bei anderen Arbeitgebern kennt die App nicht.
7. **NFC-Tags:** unter Einstellungen → Bereiche und Schichten → „NFC-Tag zum Stempeln“ den Link auf einen Tag schreiben
   (in Chrome auf Android direkt aus der App, sonst z. B. mit „NFC Tools“). Antippen stempelt ein, aus oder wechselt den Bereich.
8. **Ohne Netz:** Die App merkt sich Stempel mit der echten Uhrzeit und reicht sie nach (höchstens 48 Stunden).
   Im Nachweis stehen sie als „offline gest.“, im Protokoll als „Offline eingestempelt/ausgestempelt“.
9. **Benachrichtigungen:** jeder schaltet sie unter Einstellungen → Anmeldung, Benachrichtigungen auf seinem Gerät ein
   (iPhone: nur in der installierten App, ab iOS 16.4). Der Server braucht dafür ausgehend HTTPS zu den Push-Diensten
   von Google, Apple und Mozilla; die Nachrichten sind Ende-zu-Ende verschlüsselt.
10. **Export:** unter Einstellungen → Export für die Lohnbuchhaltung Berater-, Mandantennummer und Lohnart eintragen,
    im Team die Personalnummern. Unter „Monat“ gibt es dann Summen und Buchungen als CSV sowie die DATEV-LODAS-Datei
    (Stunden je Person und Kostenstelle). Die erste Datei bitte von der Lohnbuchhaltung testweise einlesen lassen.
11. **Privat:** Einstellungen → Private Zeiterfassung. Nur für den Inhaber sichtbar.

## Anmeldung über Pocket ID

1. In Pocket ID einen OIDC-Client anlegen. Callback-URL: `https://<adresse-der-zeiterfassung>/api/oidc/callback`
   (wird unter Einstellungen → Anmeldung angezeigt).
2. **Einstellungen → Anmeldung (Pocket ID):** Pocket-ID-Adresse, Adresse der Zeiterfassung, Client-ID und
   Client-Secret eintragen, „Anmeldung über Pocket ID einschalten“ → Speichern → Verbindung testen.
3. **Einstellungen → Anmeldung und Passwort:** das eigene Betreiberkonto mit Pocket ID verknüpfen
   (Betreiber werden nie über den Namen zugeordnet).
4. Alle anderen melden sich einfach mit Pocket ID an. Beim ersten Login wird über den Namen zugeordnet
   (Groß-/Kleinschreibung, Akzente und doppelte Leerzeichen egal) und danach fest über die Pocket-ID-Kennung verknüpft.
   Kein oder mehrdeutiger Treffer → erscheint unter **Offene Anmeldungen** und wird dort zugeordnet.
5. Optional „Passwort-Anmeldung nur für den Betreiber“ und „nur im Heimnetz“ – der Betreiber-Zugang bleibt als Notfallzugang.

## Kimai (nur lesen)

**Einstellungen → Kimai:** Adresse (intern erreichbar, z. B. `http://<IP>:<Port>`), API-Token eines Kimai-Administrators,
Zielfirma, „importieren ab“ → Verbindung testen → Kimai-Benutzer den Personen zuordnen → „Jetzt abgleichen“.
Danach läuft der Abgleich automatisch. Importierte Buchungen sind schreibgeschützt, solange die Verbindung aktiv ist.
Zum Umstieg die Verbindung abschalten; die Buchungen bleiben als normale Daten erhalten.

„Kimai-Zeiten als Ortszeit lesen“ (Standard: an): Manche Kimai-Installationen liefern jede Zeit mit `+0000`, obwohl die
Uhrzeit die angezeigte Ortszeit ist. Die App ignoriert dann die Zonenangabe und übernimmt die Uhrzeit, wie sie in Kimai steht.

## Betrieb

* **Sicherung:** Ordner `data/` (enthält `zeit.db` und `app.key`) regelmäßig sichern, z. B. per Backup-Job auf einen anderen Rechner.
  Ohne `app.key` sind gespeicherte Mail-/Kimai-Passwörter nicht mehr lesbar (neu eingeben genügt).
* **Passwort vergessen:** `docker compose exec zeiterfassung node reset-password.js admin 'NeuesPasswort123'`
* **Tests:** `npm test` (benötigt `openssl` für den TLS-Test)
* **Zeitzone:** `TIMEZONE=Europe/Berlin`; Zeiten werden intern als UTC gespeichert.

## Sicherheit – ehrliche Grenzen

* Der Betreiber kann Passwörter setzen; wer Zugriff auf den Server und die Datenbankdatei hat, kann Daten technisch lesen.
  Private Bereiche sind in der App abgeschottet (auch nicht für den Betreiber sichtbar), aber nicht
  gegen den Serveradministrator verschlüsselt.
* Mails mit PDFs sind nur durch die TLS-Verbindung zum Mailserver geschützt (kein passwortgeschütztes ZIP). Das Serverzertifikat wird immer geprüft.
* Nach erfolgreichem Versand ist der Monat für Mitarbeiter gesperrt; Änderungen der Verwaltung danach werden protokolliert
  (`edit_after_send`). Das Protokoll ist per Datenbank-Trigger nicht änderbar.
* Das PDF dient als Arbeitszeitnachweis (Beginn, Ende, Pause, Netto); Zuschläge werden bewusst nicht berechnet.

## Passwort-Anmeldung nur im Heimnetz

Einstellungen → Anmeldung (Pocket ID) → „Passwort-Anmeldung nur im Heimnetz“. Als Heimnetz gilt jede Anfrage mit privater Absenderadresse (10.x, 172.16–31.x, 192.168.x),
die **nicht** über Cloudflare kommt. Über die öffentliche Adresse (z. B. Cloudflare Tunnel) ist die Passwort-Anmeldung dann gesperrt, auch wenn man zu Hause sitzt.
Für den Zugriff aus dem Heimnetz braucht es eine interne Adresse ohne Cloudflare, z. B. `http://192.168.1.10:36700` oder einen eigenen Host im Reverse Proxy,
der nur per lokalem DNS erreichbar ist. Das Einschalten wird nur akzeptiert, wenn man selbst gerade im Heimnetz verbunden ist.
Bereits angemeldete Sitzungen bleiben gültig. Notfall: `node reset-password.js` auf dem Server funktioniert unabhängig davon.

## Mitmachen

* **Fehler und Wünsche:** als Issue anlegen (bitte ohne echte Personen-, Zeit- oder Zugangsdaten in Screenshots/Logs).
* **Sicherheitslücken:** bitte nicht öffentlich melden, sondern über „Report a vulnerability“ unter *Security* im Repository.
* **Besonders interessant für Rückmeldungen:** Abwesenheit/Urlaub, weitere Länder- und Pausenregeln, englische Oberfläche,
  Zuschläge, Stempeln per NFC/Terminal.
* Pull Requests sind willkommen; bitte vorher `npm test` laufen lassen. Das Projekt bleibt bewusst ohne Laufzeit-Abhängigkeiten.

## Lizenz

[GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only). Wer die Software ändert und als Dienst im Netz anbietet,
muss den geänderten Quelltext ebenfalls unter der AGPL bereitstellen.
