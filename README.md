# Zeiterfassung Biohof Mayer

Selbst gehostete Zeiterfassung ohne externe Abhängigkeiten (Node ≥ 22.13, SQLite).

**Funktionen:** Stempeln live und Nachtragen · automatische und individuelle Pausen · mehrere Firmen mit Umschalter ·
privater Bereich (nur der Inhaber, nur mit Passwort) · ein PDF pro Mitarbeiter und Monat, automatisch per Mail an die
Lohnbuchhaltung · Wochenmarkt-Planer integriert (Plan → Arbeitszeit) · nur lesende Kimai-Anbindung · SMTP-Anmeldung in der App ·
unveränderliches Änderungsprotokoll · Aufbewahrung ≥ 24 Monate (MiLoG).

## Installation (bmlabubuprox, Docker)

```bash
cd /opt/zeiterfassung            # Ordner dieses Pakets
cp .env.example .env && nano .env   # ADMIN_PASSWORD setzen (mind. 10 Zeichen)
docker compose up -d --build
```

Die App lauscht auf Port **36700** (36500 = Planer, 36600 = Bestellscanner bleiben unberührt).

**Adresse `zeiterfassung.biohofmayer.cloud`:** Dort läuft derzeit Kimai. Entweder Kimai auf einen anderen Namen legen
(z. B. `kimai.biohofmayer.cloud`) oder für die neue App einen anderen Namen nehmen. Danach in Nginx Proxy Manager:
Proxy Host → Ziel `http://<IP von bmlabubuprox>:36700`, SSL über Cloudflare/Let's Encrypt, „Websockets“ nicht nötig.
`TRUST_PROXY=1` ist in der Compose-Datei bereits gesetzt.

Erster Start: Anmelden mit `ADMIN_LOGIN` / `ADMIN_PASSWORD`. Die Firma „Biohof Mayer“ ist mit Planer und Pausenregeln
(> 6 h: 30 Min, > 9 h: 45 Min) angelegt.

## Einrichtung in der App

1. **Betreiber → Mailkonten:** SMTP-Server, Port, Verschlüsselung (STARTTLS 587 oder SSL 465), Benutzer, Passwort,
   Absender eintragen → „Verbindung testen“ (optional mit Testmail). Das Passwort wird verschlüsselt gespeichert.
2. **Verwaltung → Einstellungen:** Empfänger der Lohnbuchhaltung, Mailkonto wählen, Versandart (pro Mitarbeiter oder Sammelmail),
   Versandtag, „automatisch senden“.
3. **Verwaltung → Team:** Mitarbeiter anlegen, persönliche Links erstellen und per WhatsApp verteilen. Mit „Mich selbst als
   Mitarbeiter eintragen“ erscheinen auch deine eigenen Zeiten in der Firma.
4. **Privat:** oben im Umschalter „+ Neue private Zeiterfassung“. Nur nach Anmeldung mit Passwort erreichbar, nie über Links.
   Monats-PDF mit Unterschriftszeilen unter „Meine Zeiten“.

## Anmeldung über Pocket ID

1. In Pocket ID einen OIDC-Client anlegen. Callback-URL: `https://<adresse-der-zeiterfassung>/api/oidc/callback`
   (wird in der App unter Betreiber → Anmeldung angezeigt).
2. In der App unter **Betreiber → Anmeldung** Pocket-ID-Adresse, Adresse der Zeiterfassung, Client-ID und
   Client-Secret eintragen, „Anmeldung über Pocket ID einschalten“ → Speichern → Verbindung testen.
3. Unter **Konto** das eigene Betreiberkonto mit Pocket ID verknüpfen (Betreiber werden nie über den Namen zugeordnet).
4. Alle anderen melden sich einfach mit Pocket ID an. Beim ersten Login wird über den Namen zugeordnet
   (Groß-/Kleinschreibung, Akzente und doppelte Leerzeichen egal) und danach fest über die Pocket-ID-Kennung verknüpft.
   Kein oder mehrdeutiger Treffer → erscheint unter **Offene Anmeldungen** und wird dort zugeordnet.
5. Wenn alle verknüpft sind: „Persönliche Links abschalten“ und „Passwort-Anmeldung nur für den Betreiber“.
   Benutzername/Passwort des Betreibers bleiben als Notfallzugang, falls Pocket ID ausfällt.

## Alten Planer übernehmen

```bash
docker compose cp /pfad/alter/planer.db zeiterfassung:/tmp/planer.db
docker compose exec zeiterfassung node migrate-planner.js /tmp/planer.db "Biohof Mayer"
docker compose restart zeiterfassung
```
Personen, Zusagen, Einteilungen und Einstellungen werden übernommen. Die alten Helfer-Links bleiben gültig
(`https://<neue-adresse>/h/<derselbe Schlüssel>`); der Planer-Tab erscheint dann für die Helfer.

## Kimai (nur lesen)

**Betreiber → Kimai:** Adresse (intern erreichbar, z. B. `http://<IP>:<Port>`), API-Token eines Kimai-Administrators,
Zielfirma, „importieren ab“ → Verbindung testen → Kimai-Benutzer den Personen zuordnen → „Jetzt abgleichen“.
Danach läuft der Abgleich automatisch. Importierte Buchungen sind schreibgeschützt, solange die Verbindung aktiv ist.
Zum Umstieg die Verbindung abschalten; die Buchungen bleiben als normale Daten erhalten.

„Kimai-Zeiten als Ortszeit lesen“ (Standard: an): Manche Kimai-Installationen liefern jede Zeit mit `+0000`, obwohl die
Uhrzeit die angezeigte Ortszeit ist. Die App ignoriert dann die Zonenangabe und übernimmt die Uhrzeit, wie sie in Kimai steht.

## Betrieb

* **Sicherung:** Ordner `data/` (enthält `zeit.db` und `app.key`) regelmäßig sichern, z. B. mit dem bestehenden TrueNAS-Backup.
  Ohne `app.key` sind gespeicherte Mail-/Kimai-Passwörter nicht mehr lesbar (neu eingeben genügt).
* **Passwort vergessen:** `docker compose exec zeiterfassung node reset-password.js lorenz 'NeuesPasswort123'`
* **Tests:** `npm test` (benötigt `openssl` für den TLS-Test)
* **Zeitzone:** `TIMEZONE=Europe/Berlin`; Zeiten werden intern als UTC gespeichert.

## Sicherheit – ehrliche Grenzen

* Der Betreiber kann Passwörter setzen; wer Zugriff auf den Server und die Datenbankdatei hat, kann Daten technisch lesen.
  Private Bereiche sind in der App abgeschottet (kein Zugriff über Links, auch nicht für den Betreiber), aber nicht
  gegen den Serveradministrator verschlüsselt.
* Mails mit PDFs sind nur durch die TLS-Verbindung zum Mailserver geschützt (kein passwortgeschütztes ZIP). Das Serverzertifikat wird immer geprüft.
* Mitarbeiter-Links sind Zugangsschlüssel: wie ein Passwort behandeln, bei Verlust „Neuer Link“ erzeugen.
* Nach erfolgreichem Versand ist der Monat für Mitarbeiter gesperrt; Änderungen der Verwaltung danach werden protokolliert
  (`edit_after_send`). Das Protokoll ist per Datenbank-Trigger nicht änderbar.
* Das PDF dient als Arbeitszeitnachweis (Beginn, Ende, Pause, Netto); Zuschläge werden bewusst nicht berechnet.

## Passwort-Anmeldung nur im Heimnetz

Betreiber → Anmeldung → „Passwort-Anmeldung nur im Heimnetz“. Als Heimnetz gilt jede Anfrage mit privater Absenderadresse (10.x, 172.16–31.x, 192.168.x),
die **nicht** über Cloudflare kommt. Über `time.biohofmayer.cloud` (Tunnel) ist die Passwort-Anmeldung dann gesperrt, auch wenn man zu Hause sitzt.
Für den Zugriff aus dem Heimnetz braucht es eine interne Adresse ohne Cloudflare, z. B. `http://10.10.132.100:36700` oder einen eigenen Host im Nginx Proxy Manager,
der nur per lokalem DNS erreichbar ist. Das Einschalten wird nur akzeptiert, wenn man selbst gerade im Heimnetz verbunden ist.
Bereits angemeldete Sitzungen bleiben gültig. Notfall: `node reset-password.js` auf dem Server funktioniert unabhängig davon.
