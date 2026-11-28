'use strict';
/* Übernimmt die Daten des alten Personalplaners (planer.db) in die Zeiterfassung.
 * Aufruf:  node migrate-planner.js /pfad/zu/planer.db ["Firmenname"]
 * Bestehende Helfer-Links bleiben gültig (gleiches Hash-Verfahren). Der Server darf dabei laufen oder gestoppt sein;
 * vorher am besten eine Sicherung von data/zeit.db machen. Mehrfaches Ausführen legt keine Doppelten an. */
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const { db, tx, setOrgSetting } = require('./lib/db');

const src = process.argv[2]; const orgName = process.argv[3] || 'Biohof Mayer';
if (!src || !fs.existsSync(src)) { console.error('Aufruf: node migrate-planner.js /pfad/zu/planer.db ["Firmenname"]'); process.exit(1); }
const old = new DatabaseSync(src, { readOnly: true });
const org = db.prepare("SELECT * FROM orgs WHERE kind='firma' AND name=?").get(orgName);
if (!org) { console.error(`Firma "${orgName}" gibt es nicht. Bitte zuerst starten (legt "Biohof Mayer" an) oder den Namen angeben.`); process.exit(1); }

const oldSet = Object.fromEntries(old.prepare('SELECT key,value FROM settings').all().map((r) => [r.key, r.value]));
const res = { personen: 0, neu: 0, zusagen: 0, plan: 0, bedarf: 0 };
tx(() => {
  const map = new Map();
  for (const p of old.prepare('SELECT * FROM persons').all()) {
    // Gleiche Person erkennen: gleicher Link-Hash, sonst gleicher Name (ohne Beachtung der Groß-/Kleinschreibung)
    let ex = p.token_hash ? db.prepare('SELECT id FROM persons WHERE token_hash=?').get(p.token_hash) : null;
    if (!ex) ex = db.prepare('SELECT id FROM persons WHERE name=? COLLATE NOCASE').get(p.name);
    let id;
    if (ex) id = ex.id;
    else {
      id = Number(db.prepare('INSERT INTO persons(name,active,token_hash,token_created,last_seen) VALUES(?,?,?,?,?)').run(p.name, p.active ? 1 : 0, p.token_hash || null, p.token_created || null, p.last_seen || null).lastInsertRowid);
      res.neu++;
    }
    if (ex && p.token_hash && !db.prepare('SELECT token_hash FROM persons WHERE id=?').get(id).token_hash) {
      db.prepare('UPDATE persons SET token_hash=?, token_created=? WHERE id=?').run(p.token_hash, p.token_created || null, id);
    }
    db.prepare(`INSERT INTO members(org_id,person_id,role,hanger,anreise,active) VALUES(?,?,'mitarbeiter',?,?,?)
      ON CONFLICT(org_id,person_id) DO UPDATE SET hanger=excluded.hanger, anreise=excluded.anreise, active=excluded.active`)
      .run(org.id, id, p.hanger ? 1 : 0, p.anreise === 'hof' ? 'hof' : 'direkt', p.active ? 1 : 0);
    map.set(p.id, id); res.personen++;
  }
  for (const a of old.prepare('SELECT * FROM availability').all()) {
    if (!map.has(a.person_id)) continue;
    db.prepare('INSERT INTO planner_avail(org_id,person_id,date,ok) VALUES(?,?,?,?) ON CONFLICT(org_id,person_id,date) DO UPDATE SET ok=excluded.ok').run(org.id, map.get(a.person_id), a.date, a.ok ? 1 : 0); res.zusagen++;
  }
  for (const a of old.prepare('SELECT * FROM plan').all()) {
    if (!map.has(a.person_id)) continue;
    db.prepare('INSERT OR IGNORE INTO planner_plan(org_id,date,person_id) VALUES(?,?,?)').run(org.id, a.date, map.get(a.person_id)); res.plan++;
  }
  for (const a of old.prepare('SELECT * FROM need').all()) {
    db.prepare('INSERT INTO planner_need(org_id,date,n) VALUES(?,?,?) ON CONFLICT(org_id,date) DO UPDATE SET n=excluded.n').run(org.id, a.date, a.n); res.bedarf++;
  }
  for (const k of ['need', 'hangerRequired', 'fromHof', 'retentionDays']) if (oldSet[k] !== undefined) setOrgSetting(org.id, k, oldSet[k]);
  setOrgSetting(org.id, 'planner_enabled', '1');
});
console.log(`Übernommen in "${org.name}": ${res.personen} Personen (${res.neu} neu angelegt), ${res.zusagen} Zusagen, ${res.plan} Einteilungen, ${res.bedarf} Tagesbedarfe.`);
console.log('Bitte die App danach neu starten (docker compose restart), damit sie die übernommenen Einstellungen lädt.');
console.log('Die bisherigen Helfer-Links funktionieren unter der neuen Adresse mit demselben Schlüssel am Ende: https://<neue-adresse>/h/<Schlüssel>');
