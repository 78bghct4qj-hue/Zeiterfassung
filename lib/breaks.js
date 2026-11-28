'use strict';
const { db } = require('./db');

/** Gesetzlicher Standard (§ 4 ArbZG): mehr als 6 h -> 30 min, mehr als 9 h -> 45 min. */
const DEFAULT_RULES = [{ threshold_min: 360, break_min: 30 }, { threshold_min: 540, break_min: 45 }];

function seedDefaultRules(orgId) {
  const ins = db.prepare('INSERT INTO break_rules(org_id,person_id,threshold_min,break_min) VALUES(?,NULL,?,?)');
  DEFAULT_RULES.forEach((r) => ins.run(orgId, r.threshold_min, r.break_min));
}

/** Regeln einer Person: eigene Regeln ersetzen die der Firma. */
function rulesFor(orgId, personId) {
  const own = db.prepare('SELECT threshold_min,break_min FROM break_rules WHERE org_id=? AND person_id=? ORDER BY threshold_min').all(orgId, personId);
  if (own.length) return own;
  return db.prepare('SELECT threshold_min,break_min FROM break_rules WHERE org_id=? AND person_id IS NULL ORDER BY threshold_min').all(orgId);
}

/** Pause in Minuten für eine Anwesenheitsdauer. Es gilt die höchste zutreffende Stufe (Schwelle: "mehr als"). */
function breakFor(grossMin, rules) {
  let b = 0;
  for (const r of rules) if (grossMin > r.threshold_min && r.break_min > b) b = r.break_min;
  return Math.min(b, Math.max(0, Math.floor(grossMin)));
}

function grossMinutes(startIso, endIso) {
  return Math.round((Date.parse(endIso) - Date.parse(startIso)) / 60000);
}

module.exports = { DEFAULT_RULES, seedDefaultRules, rulesFor, breakFor, grossMinutes };
