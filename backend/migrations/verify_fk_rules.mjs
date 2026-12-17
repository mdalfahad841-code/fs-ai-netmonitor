#!/usr/bin/env node
/**
 * FS AI NetMonitor — migration FK verification (P4-T05 / P4-T32..P4-T81).
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call. No wrangler command, no D1 database.
 *
 * Parses migrations/0001_init.sql, extracts every FOREIGN KEY ... ON DELETE
 * clause with its child table / child column / parent table, and asserts
 * each one against src/fkRules.mjs (the decided rules from
 * OWNER_RESPONSES_57.md: RESTRICT 21 / SET NULL 26 / CASCADE 4 = 51).
 * Also asserts: exactly 18 CREATE TABLE statements (no 19th table), every
 * FK carries an ON DELETE clause (zero bare REFERENCES), and the tally.
 * Exit code 0 only on 51/51. Usage: node migrations/verify_fk_rules.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { FK_RULES, FK_TALLY } from '../src/fkRules.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const sql = readFileSync(join(__dirname, '0001_init.sql'), 'utf8');

let failures = 0;
const lines = [];
function check(ok, label) {
  lines.push(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures += 1;
}

// 1. Exactly 18 tables.
const tables = [...sql.matchAll(/CREATE TABLE (\w+) \(/g)].map((m) => m[1]);
check(tables.length === 18, `table count = ${tables.length} (expected 18): ${tables.join(', ')}`);
check(new Set(tables).size === 18, 'table names are unique');

// 2. Parse FK clauses per CREATE TABLE block.
const found = new Map(); // "childTable.childColumn" -> { parentTable, action }
const blocks = sql.split(/CREATE TABLE /).slice(1);
for (const block of blocks) {
  const tableName = block.slice(0, block.indexOf('(')).trim();
  const fkRe = /(\w+)\s+TEXT[^,]*?REFERENCES\s+(\w+)\s*\(\s*id\s*\)\s+ON DELETE\s+(RESTRICT|SET NULL|CASCADE)/g;
  let m;
  while ((m = fkRe.exec(block)) !== null) {
    found.set(`${tableName}.${m[1]}`, { parentTable: m[2], action: m[3] });
  }
}

// 3. Every FK must carry an ON DELETE clause (zero bare REFERENCES).
const bareRefs = [...sql.matchAll(/REFERENCES\s+\w+\s*\(\s*id\s*\)(?!\s+ON DELETE)/g)];
check(bareRefs.length === 0, `bare REFERENCES without ON DELETE = ${bareRefs.length} (expected 0)`);

// 4. Each decided rule, 51/51.
let passCount = 0;
for (const rule of FK_RULES) {
  const key = `${rule.childTable}.${rule.childColumn}`;
  const got = found.get(key);
  if (!got) {
    check(false, `${rule.id} ${key} -> ${rule.parentTable} ON DELETE ${rule.action}: MISSING from migration`);
    continue;
  }
  const ok = got.parentTable === rule.parentTable && got.action === rule.action;
  if (ok) passCount += 1;
  check(ok, `${rule.id} ${key} -> ${rule.parentTable} ON DELETE ${rule.action} (found: ${got.parentTable} ${got.action})`);
}

// 5. No extra FKs beyond the 51.
const extra = [...found.keys()].filter((k) => !FK_RULES.some((r) => `${r.childTable}.${r.childColumn}` === k));
check(extra.length === 0, `extra FKs beyond the 51 = ${extra.length} (expected 0)${extra.length ? `: ${extra.join(', ')}` : ''}`);

// 6. Tally.
const tally = { RESTRICT: 0, 'SET NULL': 0, CASCADE: 0 };
for (const rule of FK_RULES) tally[rule.action] += 1;
check(
  tally.RESTRICT === FK_TALLY.RESTRICT && tally['SET NULL'] === FK_TALLY['SET NULL'] && tally.CASCADE === FK_TALLY.CASCADE,
  `tally RESTRICT ${tally.RESTRICT} / SET NULL ${tally['SET NULL']} / CASCADE ${tally.CASCADE} (expected ${FK_TALLY.RESTRICT}/${FK_TALLY['SET NULL']}/${FK_TALLY.CASCADE})`,
);

console.log(lines.join('\n'));
console.log(`\nFK rules matched: ${passCount}/51`);
console.log(`Failures: ${failures}`);
process.exit(failures === 0 && passCount === 51 ? 0 : 1);
