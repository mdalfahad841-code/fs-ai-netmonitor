/**
 * Phase 7 close-out regressions (2026-12-16): genuine product findings
 * from the final live round 2026-12-14, fixed harness-first.
 * (a) C2: anonymised-user restore nulled display_name vs NOT NULL.
 * (b) A: purge audit row written but untraceable after org-link null.
 * Harness only — 0 D1 writes, 0 invocations, 0 Neurons.
 */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { MemoryStore } from './memoryStore.mjs';
import { scrubUserRow, exportBackup, applyTombstones, restoreBackup } from '../src/backupRestore.mjs';
import { runOrganizationPurge } from '../src/retention.mjs';

let passed = 0; let failed = 0;
function eq(actual, expected, name) {
  if (actual === expected) { passed += 1; console.log(`PASS  ${name}`); }
  else { failed += 1; console.log(`FAIL  ${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); }
}
function ok(cond, name) { eq(Boolean(cond), true, name); }

const NOW = 1765450000000;
const DAY_MS = 86400000;

// --- (a) display_name placeholder, never null, never original ---
{
  const scrubbed = scrubUserRow(
    { id: 'usr_9', email: 'real@example.com', display_name: 'Real Name', password_hash: 'h', status: 'active' }, NOW);
  eq(scrubbed.display_name, 'Anonymised user', 'C2-fix: display_name placeholder, not null');
  ok(scrubbed.display_name !== 'Real Name', 'C2-fix: original name not resurrected');
  eq(scrubbed.email, 'anonymised+usr_9@invalid', 'C2-fix: email scrub unchanged');
  // Real schema: placeholder inserts, null is refused (live 500 shape).
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8'));
  db.prepare('INSERT INTO users (id,email,password_hash,display_name,created_at,updated_at) VALUES (?,?,?,?,?,?)')
    .run(scrubbed.id, scrubbed.email, scrubbed.password_hash, scrubbed.display_name, NOW, NOW);
  eq(db.prepare('SELECT display_name FROM users WHERE id=?').get('usr_9').display_name,
    'Anonymised user', 'C2-fix: scrubbed row inserts on real NOT NULL schema');
  let threw = false;
  try {
    db.prepare('INSERT INTO users (id,email,password_hash,display_name,created_at,updated_at) VALUES (?,?,?,?,?,?)')
      .run('usr_null', 'n@example.com', 'h', null, NOW, NOW);
  } catch { threw = true; }
  ok(threw, 'C2: null display_name still refused by schema (not weakened)');
  // Full path: export -> tombstone anonymised user -> restore empty target.
  const s = new MemoryStore();
  await s.insert('users', { id: 'usr_1', email: 'o@example.com', password_hash: 'h', display_name: 'Owner', status: 'active', created_at: NOW, updated_at: NOW });
  await s.insert('users', { id: 'usr_2', email: 'g@example.com', password_hash: 'h2', display_name: 'Gone Person', status: 'suspended', created_at: NOW, updated_at: NOW });
  await s.insert('organizations', { id: 'org_1', name: 'Org', slug: 'org-co', owner_user_id: 'usr_1', plan: 'free', created_at: NOW, updated_at: NOW, deleted_at: null });
  const backup = await exportBackup({ readRows: async (t) => s.rows(t), now: NOW });
  const applied = await applyTombstones(backup, { anonymisedUserIds: ['usr_2'], now: NOW });
  const target = new MemoryStore();
  const restored = await restoreBackup({ target, backup: applied });
  ok(restored.restored, 'C2-fix: tombstone restore completes into empty target');
  const gone = await target.get('users', 'usr_2');
  eq(gone.display_name, 'Anonymised user', 'C2-fix: restored anonymised user carries placeholder');
  ok(!JSON.stringify(gone).includes('Gone Person'), 'C2-fix: no original identity anywhere in restored row');
}

// --- (b) purge audit retention traceable after org-link null ---
{
  const ORG = 'org_purge_co';
  const old = NOW - 500 * DAY_MS;
  const store = new MemoryStore();
  await store.insert('organizations', { id: ORG, name: 'P', slug: 'purge-co', owner_user_id: 'usr_1', created_at: old, updated_at: old, deleted_at: NOW - 100 * DAY_MS });
  await store.insert('memberships', { id: 'mem_1', organization_id: ORG, user_id: 'usr_1', role: 'owner', status: 'active', created_at: old, updated_at: old });
  await store.insert('agents', { id: 'agt_1', organization_id: ORG, name: 'a', status: 'revoked', revoked_at: NOW - 100 * DAY_MS, created_at: old, updated_at: old, deleted_at: NOW - 100 * DAY_MS });
  await store.insert('agent_tokens', { id: 'tok_1', organization_id: ORG, agent_id: 'agt_1', token_hash: 'h1', token_type: 'device_credential', revoked_at: NOW - 100 * DAY_MS, created_at: old });
  await store.insert('notification_channels', { id: 'chn_1', organization_id: ORG, channel_type: 'telegram', name: 'tg', config_json: '{}', enabled: 0, created_at: old, updated_at: old });
  const out = await runOrganizationPurge({ store, orgId: ORG, now: NOW });
  ok(out.done, 'A-fix: purge completes');
  eq(await store.get('organizations', ORG), null, 'A-fix: organization deleted');
  ok(out.auditRowsWritten >= 3, `A-fix: audit rows written (got ${out.auditRowsWritten})`);
  eq(out.auditRowIds.length, out.auditRowsWritten, 'A-fix: every written audit row id reported');
  // The live failure shape: count by organization_id is 0 by design
  // (link nulled); retention must be provable by id + details org id.
  eq(await store.count('audit_logs', { organization_id: ORG }), 0,
    'A: org-link nulled by design (live count-0 shape reproduced)');
  for (const id of out.auditRowIds) {
    const row = await store.get('audit_logs', id);
    ok(row, `A-fix: audit row retained after purge (${id.slice(0, 40)}…)`);
    eq(row.organization_id, null, 'A-fix: retained row org link nulled, row not deleted');
    eq(JSON.parse(row.details_json).organization_id, ORG,
      'A-fix: retained row traceable to org via details_json');
  }
  const again = await runOrganizationPurge({ store, orgId: ORG, now: NOW, state: out.state });
  ok(again.done && again.auditRowsWritten === 0, 'A-fix: re-run no-op, no duplicate audit rows');
}

console.log(`\nphase7-closeout: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
