#!/usr/bin/env node
/**
 * FS AI NetMonitor — Phase 7 fixture/product fix regressions (2026-12-14).
 * Follow-up live batch (2026-12-14) findings replayed in harness:
 *  - B tick seed pollution: mixed cloud+agent schedules starved both
 *    ticks (dispatcher created 5/10, cloud executed 2/12). Verdict:
 *    PRODUCT DEFECT — budget counts created/executed, but the scan
 *    window truncated before probe_source filtering. Fixed by
 *    filtering in listDueSchedules before the limit.
 *  - C1 FK-50/51: DELETE FROM users blocked by RESTRICT refs; the
 *    delete-isolation fixture (victim referenced ONLY by FK-50/51)
 *    exercises SET NULL against the real migration schema (sqlite).
 *  - C2 journal: canonical deletedRowKeys is a map {table:[ids]};
 *    the list form stays fail-closed.
 *  - F2 fixtures: incident seed carries last_transition_at (NOT
 *    NULL); export kind 'results' is the valid shape.
 * $0, no live calls, no resource created.
 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { runDispatcherTick } from '../src/scheduler.mjs';
import { executeDueCloudJobs } from '../src/cloudProbe.mjs';
import { exportBackup, applyTombstones } from '../src/backupRestore.mjs';
import { reportExport } from '../src/handlers.mjs';
import { MemoryStore } from './memoryStore.mjs';

let passed = 0; let failed = 0;
function assert(cond, label, extra = '') {
  if (cond) { passed += 1; console.log(`PASS  ${label}`); }
  else { failed += 1; console.log(`FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
}
const NOW = 1_800_000_000_000;
const ORG = 'org_finalfix';

// --- B: mixed-schedule tick starvation (live shape 12 cloud + 12 agent) ---
{
  const store = new MemoryStore();
  await store.insert('monitoring_targets', { id: 'tgt_mix', organization_id: ORG, name: 'mix', target_kind: 'website', address: 'https://example.com', port: 443 });
  // Cloud schedules are the OLDEST due: pre-fix they filled the
  // dispatcher's budget+1 window and it created 0-5 jobs.
  for (let i = 0; i < 12; i++) {
    await store.insert('monitoring_checks', { id: `cchk_${i}`, organization_id: ORG, target_id: 'tgt_mix', name: `c${i}`, check_type: 'http_status', probe_source: 'cloud_probe', interval_seconds: 3600, enabled: 1, created_at: NOW });
    await store.insert('monitoring_schedules', { id: `csch_${i}`, organization_id: ORG, check_id: `cchk_${i}`, organization_id: ORG, interval_seconds: 3600, enabled: 1, next_run_at: NOW - (24 - i) * 1000, last_run_at: null, last_job_id: null, created_at: NOW, updated_at: NOW });
  }
  for (let i = 0; i < 12; i++) {
    await store.insert('monitoring_checks', { id: `achk_${i}`, organization_id: ORG, target_id: 'tgt_mix', name: `a${i}`, check_type: 'http_status', probe_source: 'local_agent', interval_seconds: 3600, enabled: 1, created_at: NOW });
    await store.insert('monitoring_schedules', { id: `asch_${i}`, organization_id: ORG, check_id: `achk_${i}`, organization_id: ORG, interval_seconds: 3600, enabled: 1, next_run_at: NOW - (12 - i) * 1000, last_run_at: null, last_job_id: null, created_at: NOW, updated_at: NOW });
  }
  const agentDue = await store.listDueSchedules(ORG, NOW, 11, 'local_agent');
  assert(agentDue.length === 11 && agentDue.every((s) => s.id.startsWith('asch_')),
    'B-fix: listDueSchedules probeSource filter applies before limit', `${agentDue.length}`);
  const tick = await runDispatcherTick(store, { now: NOW, budget: 10, orgId: ORG });
  assert(tick.created === 10, 'B-fix: dispatcher creates full budget 10 from mixed seed (live: 5)', `created=${tick.created} skipped=${tick.skipped}`);
  const cloud = await executeDueCloudJobs({
    store, now: NOW, budget: 20, orgId: ORG,
    validateTarget: async () => ({ ok: true }),
    fetchImpl: async () => new Response('ok', { status: 200 }),
  });
  assert(cloud.executed === 12, 'B-fix: cloud tick executes all 12 from mixed seed (live: 2)', `executed=${cloud.executed} skipped=${cloud.skipped}`);
  const tick2 = await runDispatcherTick(store, { now: NOW, budget: 10, orgId: ORG });
  assert(tick2.created === 2, 'B-fix: remaining 2 agent schedules created next tick, none lost', `created=${tick2.created}`);
}

// --- B2: H-03 combined ceiling is correct behaviour, not tick defect ---
// Live seed was 12 cloud + 12 agent at 300 s: combined projected rows
// exceed the 80,000/day org ceiling, so H-03 pauses the tail in
// creation order (cloud executed 2 live AND in harness pre-fix seed).
// Final-round tick seed must stay inside the combined budget
// (e.g. 3600 s intervals above, or fewer checks per source).
{
  const store = new MemoryStore();
  await store.insert('monitoring_targets', { id: 'tgt_h03', organization_id: ORG, name: 'h', target_kind: 'website', address: 'https://example.com', port: 443 });
  for (let i = 0; i < 12; i++) {
    await store.insert('monitoring_checks', { id: `achk_${i}`, organization_id: ORG, target_id: 'tgt_h03', name: `a${i}`, check_type: 'http_status', probe_source: 'local_agent', interval_seconds: 300, enabled: 1, created_at: NOW });
    await store.insert('monitoring_checks', { id: `cchk_${i}`, organization_id: ORG, target_id: 'tgt_h03', name: `c${i}`, check_type: 'http_status', probe_source: 'cloud_probe', interval_seconds: 300, enabled: 1, created_at: NOW });
    await store.insert('monitoring_schedules', { id: `csch_${i}`, organization_id: ORG, check_id: `cchk_${i}`, organization_id: ORG, interval_seconds: 300, enabled: 1, next_run_at: NOW - 1000, last_run_at: null, last_job_id: null, created_at: NOW, updated_at: NOW });
  }
  const cloud = await executeDueCloudJobs({
    store, now: NOW, budget: 20, orgId: ORG,
    validateTarget: async () => ({ ok: true }),
    fetchImpl: async () => new Response('ok', { status: 200 }),
  });
  assert(cloud.executed === 2 && cloud.outcomes.filter((o) => o.reason === 'H03_PAUSED').length === 10,
    'B2: 12+12 @300s tail H03_PAUSED by combined ceiling (correct policy, seed must shrink)',
    `executed=${cloud.executed}`);
}

// --- C1: FK-50/51 delete-isolation fixture on the real schema ---
{
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('../migrations/0002_idempotency_columns.sql', import.meta.url), 'utf8'));
  const ins = (sql, ...p) => db.prepare(sql).run(...p);
  ins('INSERT INTO users (id,email,password_hash,display_name,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'usr_owner', 'owner@example.com', 'h', 'Owner', NOW, NOW);
  ins('INSERT INTO users (id,email,password_hash,display_name,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'usr_victim', 'victim@example.com', 'h', 'Victim', NOW, NOW);
  ins('INSERT INTO organizations (id,name,slug,owner_user_id,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    ORG, 'Org', 'org-finalfix', 'usr_owner', NOW, NOW);
  // Victim referenced ONLY by FK-50 (agents.revoked_by_user_id) and
  // FK-51 (alerts.acknowledged_by_user_id): no membership, no
  // ownership, enrolled_by NULL. This is the final-round fixture.
  ins(`INSERT INTO agents (id,organization_id,name,os,status,enrolled_by_user_id,revoked_at,revoked_by_user_id,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    'agt_fk', ORG, 'agent', 'windows', 'revoked', null, NOW, 'usr_victim', NOW, NOW);
  ins(`INSERT INTO alerts (id,organization_id,alert_type,severity,status,title,message,dedup_key,first_fired_at,last_fired_at,acknowledged_at,acknowledged_by_user_id,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    'alr_fk', ORG, 'target_down', 'warning', 'acknowledged', 't', 'm', 'dk1', NOW, NOW, NOW, 'usr_victim', NOW, NOW);
  // F2 incident seed shape (last_transition_at NOT NULL) against schema.
  ins(`INSERT INTO monitoring_targets (id,organization_id,name,target_kind,address,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?)`, 'tgt_fk', ORG, 't', 'website', 'https://example.com', NOW, NOW);
  ins(`INSERT INTO incidents (id,organization_id,target_id,title,status,severity,started_at,last_transition_at,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    'inc_fk', ORG, 'tgt_fk', 'inc', 'warning', 'warning', NOW, NOW, NOW, NOW);
  assert(true, 'F2-fix: incident seed with last_transition_at inserts cleanly (live: NOT NULL 500)');
  db.prepare('DELETE FROM users WHERE id = ?').run('usr_victim');
  const agent = db.prepare('SELECT revoked_by_user_id FROM agents WHERE id = ?').get('agt_fk');
  const alert = db.prepare('SELECT acknowledged_by_user_id FROM alerts WHERE id = ?').get('alr_fk');
  assert(agent.revoked_by_user_id === null, 'C1-fix: FK-50 SET NULL exercised on isolated delete');
  assert(alert.acknowledged_by_user_id === null, 'C1-fix: FK-51 SET NULL exercised on isolated delete');
  let blocked = false;
  try { db.prepare('DELETE FROM users WHERE id = ?').run('usr_owner'); } catch { blocked = true; }
  assert(blocked, 'C1: owner delete still RESTRICT-blocked (explains live 7500; not weakened)');
  db.close();
}

// --- C2: journal canonical map format; list form fail-closed ---
{
  const backup = await exportBackup({
    readRows: async (t) => (t === 'users'
      ? [{ id: 'usr_keep', email: 'k@example.com' }, { id: 'usr_drop', email: 'd@example.com' }]
      : []),
    now: NOW,
  });
  const applied = await applyTombstones(backup, { deletedRowKeys: { users: ['usr_drop'] }, now: NOW });
  assert(applied.tables.users.length === 1 && applied.tables.users[0].id === 'usr_keep',
    'C2-fix: map journal {table:[ids]} applies, row dropped');
  let threw = false;
  try {
    await applyTombstones(backup, { deletedRowKeys: [{ table: 'users', id: 'usr_drop' }], now: NOW });
  } catch { threw = true; }
  assert(threw, 'C2: list-form journal still fail-closed (live 500 shape), never silently applied');
}

// --- F2: export kind valid shape ---
{
  const store = new MemoryStore();
  await store.insert('monitoring_results', { id: 'res_b', organization_id: 'org_b', execution_state: 'SUCCESS', measured_at: NOW, latency_ms: 10 });
  const ctx = { store, org: { id: 'org_b', name: 'B' }, body: { kind: 'results', format: 'json' }, requestId: 'req_test' };
  const out = await reportExport(ctx);
  assert(out.status === 200, 'F2-fix: export kind=results accepted (live sent invalid kind)', `status=${out.status}`);
  const bad = await reportExport({ ...ctx, body: { kind: 'measurements', format: 'json' } });
  assert(bad.status === 400, 'F2: invalid export kind still 400 (validation not weakened)');
}

console.log(`\nphase7-final-fix: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
