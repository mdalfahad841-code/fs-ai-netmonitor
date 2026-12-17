/**
 * Phase 7 Round 4 tests (2026-12-11): backup/restore rehearsal (7.5,
 * D-P7-5 (a), P-7), user export + anonymisation (P-5/P-9), deployment +
 * rollback dry run (7.6), A-14 / S-3.3 / custody designs, Phase 8
 * readiness. Local harness only — 0 D1 writes, 0 Worker invocations,
 * 0 Neurons, no deploy. Live rehearsals are D-P7-14-gated.
 */
import { MemoryStore } from './memoryStore.mjs';
import {
  BACKUP_TABLE_ORDER, exportBackup, verifyBackup, restoreBackup,
  applyTombstones, rehearseBackupRestore, backupPageSql, backupCountSql,
  exportUserData, anonymiseUser, exportBackupPaged,
  extractTombstonesFromAudit, TOMBSTONE_SOURCE, SENSITIVE_COLUMNS,
} from '../src/backupRestore.mjs';
import {
  DEPLOYMENT_REHEARSAL_PLAN, dryRunRehearsal, A14_REHEARSAL_DESIGN,
  S33_ISOLATION_DESIGN, SIGNING_CUSTODY_RECORD, PHASE8_READINESS_CHECKLIST,
} from '../src/rehearsal.mjs';
import { AGENT_DISTRIBUTION_DESIGN } from '../src/advanced.mjs';
import { RETENTION } from '../src/constants.mjs';

let passed = 0; let failed = 0;
function eq(actual, expected, name) {
  if (actual === expected) { passed += 1; console.log(`PASS  ${name}`); }
  else { failed += 1; console.log(`FAIL  ${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); }
}
function ok(cond, name) { eq(Boolean(cond), true, name); }
async function throws(fn, pattern, name) {
  try { await fn(); eq('no throw', 'throw', name); }
  catch (e) { ok(pattern.test(e.message), `${name} (threw: ${e.message.slice(0, 80)})`); }
}

const NOW = 1765450000000;
async function seed() {
  const s = new MemoryStore();
  await s.insert('users', { id: 'usr_1', email: 'owner@example.com', password_hash: 'pbkdf2$hash', display_name: 'Owner', session_token_hash: 'sesshash', status: 'active', created_at: NOW, updated_at: NOW });
  await s.insert('users', { id: 'usr_2', email: 'gone@example.com', password_hash: 'pbkdf2$hash2', display_name: 'Gone', status: 'suspended', created_at: NOW, updated_at: NOW });
  await s.insert('organizations', { id: 'org_1', name: 'Org', slug: 'org', owner_user_id: 'usr_1', plan: 'free', created_at: NOW, updated_at: NOW, deleted_at: null });
  await s.insert('memberships', { id: 'mem_1', organization_id: 'org_1', user_id: 'usr_1', role: 'owner', status: 'active', created_at: NOW, updated_at: NOW });
  await s.insert('memberships', { id: 'mem_2', organization_id: 'org_1', user_id: 'usr_2', role: 'member', status: 'active', created_at: NOW, updated_at: NOW });
  await s.insert('projects', { id: 'prj_1', organization_id: 'org_1', name: 'P', created_at: NOW, updated_at: NOW });
  await s.insert('monitoring_targets', { id: 'tgt_1', organization_id: 'org_1', project_id: 'prj_1', name: 'T', target_kind: 'https', address: 'example.com', status: 'active', created_at: NOW, updated_at: NOW });
  await s.insert('monitoring_checks', { id: 'chk_1', organization_id: 'org_1', project_id: 'prj_1', target_id: 'tgt_1', name: 'C', check_type: 'https_rtt', probe_source: 'cloud', interval_seconds: 300, enabled: 1, created_at: NOW, updated_at: NOW });
  await s.insert('monitoring_schedules', { id: 'sch_1', organization_id: 'org_1', check_id: 'chk_1', interval_seconds: 300, enabled: 1, next_run_at: NOW, created_at: NOW, updated_at: NOW });
  await s.insert('agents', { id: 'agt_1', organization_id: 'org_1', name: 'A', status: 'active', authorized_scopes_json: '[]', created_at: NOW, updated_at: NOW });
  await s.insert('agent_tokens', { id: 'tok_1', agent_id: 'agt_1', organization_id: 'org_1', token_hash: 'tokhash', token_type: 'device_credential', created_at: NOW });
  await s.insert('agent_jobs', { id: 'job_1', organization_id: 'org_1', agent_id: 'agt_1', check_id: 'chk_1', target_id: 'tgt_1', job_type: 'https_rtt', status: 'completed', result_summary_json: '{"state":"SUCCESS","latency_ms":42}', created_at: NOW, updated_at: NOW });
  await s.insert('monitoring_results', { id: 'res_1', organization_id: 'org_1', target_id: 'tgt_1', check_id: 'chk_1', method: 'https_rtt', measured_at: NOW, latency_ms: 42, granularity: 'raw', created_at: NOW });
  await s.insert('incidents', { id: 'inc_1', organization_id: 'org_1', target_id: 'tgt_1', check_id: 'chk_1', title: 'I', status: 'resolved', started_at: NOW, created_at: NOW, updated_at: NOW });
  await s.insert('alert_rules', { id: 'rul_1', organization_id: 'org_1', target_id: 'tgt_1', check_id: 'chk_1', alert_type: 'down', severity: 'warning', cooldown_seconds: 900, enabled: 1, created_at: NOW, updated_at: NOW });
  await s.insert('alerts', { id: 'alr_1', organization_id: 'org_1', target_id: 'tgt_1', check_id: 'chk_1', incident_id: 'inc_1', alert_rule_id: 'rul_1', alert_type: 'down', severity: 'warning', status: 'resolved', title: 'A', message: 'm', dedup_key: 'k', dedup_count: 1, first_fired_at: NOW, last_fired_at: NOW, created_at: NOW, updated_at: NOW });
  await s.insert('notification_channels', { id: 'chn_1', organization_id: 'org_1', channel_type: 'telegram', name: 'TG', config_json: '{"chat_id":"1"}', bot_token_ciphertext: 'cipher', enabled: 1, created_at: NOW, updated_at: NOW });
  await s.insert('audit_logs', { id: 'aud_1', organization_id: 'org_1', user_id: 'usr_1', actor_type: 'user', action: 'organization.create', details_json: '{}', ip_address: null, created_at: NOW });
  await s.insert('audit_logs', { id: 'aud_2', organization_id: 'org_1', user_id: 'usr_2', actor_type: 'user', action: 'user.delete_requested', details_json: '{"grace_days":30}', ip_address: '203.0.113.9', created_at: NOW });
  await s.insert('usage_metrics', { id: 'use_1', organization_id: 'org_1', metric_name: 'rows_written', period_start: NOW, period_end: NOW + 3600000, granularity: 'hourly', value: 10, created_at: NOW });
  await s.insert('user_preferences', { id: 'prf_1', user_id: 'usr_1', organization_id: 'org_1', pref_key: 'ai_explanation:exp_1', pref_value_json: '{"text":"keep"}', updated_at: NOW });
  await s.insert('user_preferences', { id: 'prf_2', user_id: 'usr_1', organization_id: 'org_1', pref_key: 'ai_explanation:exp_deleted', pref_value_json: '{"text":"deleted after backup"}', updated_at: NOW });
  await s.insert('user_preferences', { id: 'prf_3', user_id: 'usr_2', organization_id: 'org_1', pref_key: 'theme', pref_value_json: '"dark"', updated_at: NOW });
  await s.insert('login_lockouts', { account_key: 'usr_1', consecutive_failures: 1, locked_until: null, updated_at: NOW });
  return s;
}

const source = await seed();
eq(BACKUP_TABLE_ORDER.length, 18, 'backup: 18 product tables in order');

// --- Export + verify + timed restore rehearsal ---
const rehearsal = await rehearseBackupRestore({ source, makeTarget: () => new MemoryStore(), now: NOW });
ok(rehearsal.identical, 'rehearsal: re-export manifest identical after restore');
eq(rehearsal.result.total_rows, 24, 'rehearsal: 24 rows restored (23 product + 1 lockout)');
ok(rehearsal.export_ms >= 0 && rehearsal.restore_ms >= 0, 'rehearsal: export/restore timed');
eq(rehearsal.backup.manifest.classification, 'sensitive-credential-hashes', 'backup: sensitive classification stated');
ok(rehearsal.backup.manifest.sensitive_columns.includes('users.password_hash'), 'backup: sensitive columns listed');
ok(/Encrypt at rest/.test(rehearsal.backup.manifest.handling), 'backup: handling instruction in manifest');
ok(/does NOT prove live D1/.test(rehearsal.note), 'rehearsal: local timing limits stated');

// Tamper detection
const tampered = JSON.parse(JSON.stringify(rehearsal.backup));
tampered.tables.users[0].email = 'attacker@example.com';
await throws(() => verifyBackup(tampered), /hash mismatch/, 'verify: tampered row detected');
const truncated = JSON.parse(JSON.stringify(rehearsal.backup));
truncated.tables.monitoring_results = [];
await throws(() => verifyBackup(truncated), /count mismatch/, 'verify: truncated table detected');
await throws(
  () => exportBackup({ readRows: async (t) => source.rows(t).slice(0, 1), expectedCounts: { users: 2 }, now: NOW }),
  /backup truncated/, 'export: expected-count truncation is a hard failure',
);

// Non-empty target refused (P-7 merge-resurrect guard)
await throws(
  () => restoreBackup({ target: source, backup: rehearsal.backup }),
  /not empty/, 'restore: non-empty target refused',
);

// Compensating rollback on mid-restore failure
class FailingStore extends MemoryStore {
  async insert(table, row) {
    if (table === 'alerts') throw new Error('injected insert failure');
    return super.insert(table, row);
  }
}
const failTarget = new FailingStore();
await throws(() => restoreBackup({ target: failTarget, backup: rehearsal.backup }), /compensating rollback/, 'restore: failure rolls back inserted rows');
eq(await failTarget.count('users', {}), 0, 'restore: rollback leaves target empty (users)');
eq(await failTarget.count('monitoring_results', {}), 0, 'restore: rollback leaves target empty (results)');

// --- Tombstones: deleted explanation + anonymised user do not resurrect ---
const tombstoned = await applyTombstones(rehearsal.backup, {
  deletedExplanationIds: ['exp_deleted'], anonymisedUserIds: ['usr_2'], now: NOW,
});
const tTarget = new MemoryStore();
await restoreBackup({ target: tTarget, backup: tombstoned });
eq(tTarget.rows('user_preferences').some((r) => r.pref_key === 'ai_explanation:exp_deleted'), false, 'tombstone: deleted explanation not resurrected');
eq(tTarget.rows('user_preferences').some((r) => r.pref_key === 'ai_explanation:exp_1'), true, 'tombstone: kept explanation restored');
const gone = tTarget.rows('users').find((u) => u.id === 'usr_2');
eq(gone.email, 'anonymised+usr_2@invalid', 'tombstone: anonymised email scrubbed');
eq(gone.password_hash, 'anonymised', 'tombstone: anonymised password hash scrubbed');
eq(tTarget.rows('memberships').some((m) => m.user_id === 'usr_2'), false, 'tombstone: anonymised memberships removed');
eq(tTarget.rows('user_preferences').some((r) => r.user_id === 'usr_2'), false, 'tombstone: anonymised preferences removed');
eq(tTarget.rows('audit_logs').some((r) => r.user_id === 'usr_2'), true, 'tombstone: audit row kept with stable-pseudonym user_id (P-5)');

// Paged live-read SQL shape (allowlisted identifiers, bound params)
const page = backupPageSql('monitoring_results', { limit: 5000, offset: 1000 });
ok(page.sql.includes('ORDER BY id ASC LIMIT ? OFFSET ?'), 'live export: paged SQL shape');
eq(page.params[0], 1000, 'live export: page limit clamped');
await throws(async () => backupPageSql('users; DROP TABLE users'), /unknown table/, 'live export: identifier injection rejected');
ok(backupCountSql('users').sql.startsWith('SELECT COUNT(*)'), 'live export: count SQL for truncation check');

// --- User export + anonymisation executor ---
const tables = {};
for (const t of [...BACKUP_TABLE_ORDER, 'login_lockouts']) tables[t] = source.rows(t);
const userExport = exportUserData({ tables, userId: 'usr_1', now: NOW });
eq(userExport.profile.password_hash, undefined, 'user export: password hash stripped');
eq(userExport.profile.session_token_hash, undefined, 'user export: session hash stripped');
eq(userExport.preferences.length, 2, 'user export: preferences incl. AI explanations included');
eq(userExport.audit_logs.length, 1, 'user export: own audit rows only');
ok(/Organization monitoring data/.test(userExport.scope), 'user export: scope stated');

const anonStore = await seed();
const early = await anonymiseUser({ store: anonStore, userId: 'usr_2', requestedAt: NOW, now: NOW + 10 * 86400000 });
eq(early.anonymised, false, 'anonymise: inside 30-day grace refused');
const done = await anonymiseUser({ store: anonStore, userId: 'usr_2', requestedAt: NOW, now: NOW + 31 * 86400000 });
eq(done.anonymised, true, 'anonymise: after grace executed');
eq(done.membershipsRemoved, 1, 'anonymise: memberships removed');
eq(done.preferencesRemoved, 1, 'anonymise: preferences removed');
const anonUser = await anonStore.get('users', 'usr_2');
eq(anonUser.status, 'anonymised', 'anonymise: status anonymised');
eq(anonUser.display_name, 'Anonymised user', 'anonymise: display name placeholder (NOT NULL; close-out conforming change, live C2)');
const again = await anonymiseUser({ store: anonStore, userId: 'usr_2', requestedAt: NOW, now: NOW + 60 * 86400000 });
eq(again.already, true, 'anonymise: idempotent');
eq(RETENTION.AUDIT_LOGS_DAYS, 180, 'privacy: audit retention 180d owner-ruled (D-P8-3, P-3)');

// --- Deployment / rollback dry run (7.6) ---
const dryOk = dryRunRehearsal();
eq(dryOk.outcome, 'rehearsal-complete', 'dry run: all steps pass completes');
eq(dryOk.promoted, false, 'dry run: rehearsal never promotes (Phase 8)');
for (const failAt of ['backup', 'migrate', 'deploy-worker', 'smoke', 'monitor']) {
  const dry = dryRunRehearsal({ failAt });
  eq(dry.outcome, 'rolled-back', `dry run: failure at ${failAt} rolls back`);
  eq(dry.promoted, false, `dry run: failure at ${failAt} never promotes`);
}
const stepIds = DEPLOYMENT_REHEARSAL_PLAN.steps.map((s) => s.id);
ok(stepIds.indexOf('backup') < stepIds.indexOf('migrate'), 'plan: backup precedes migration');
eq(DEPLOYMENT_REHEARSAL_PLAN.abort_thresholds.production_writes_allowed, 0, 'plan: zero production writes');
eq(DEPLOYMENT_REHEARSAL_PLAN.abort_thresholds.smoke_failures_allowed, 0, 'plan: zero smoke failures allowed');
ok(/does not prove Cloudflare/.test(DEPLOYMENT_REHEARSAL_PLAN.does_not_prove), 'plan: dry-run limits stated');

// --- A-14 / S-3.3 / custody / readiness honesty ---
ok(/throwaway D1 only/.test(A14_REHEARSAL_DESIGN.scope), 'A-14: rehearsal throwaway only');
ok(A14_REHEARSAL_DESIGN.what_production_needs.some((s) => s.includes('FK-50')), 'A-14: FK-50/51 named');
ok(A14_REHEARSAL_DESIGN.what_production_needs.some((s) => s.includes('B-G8')), 'A-14: B-G8 not pre-decided');
eq(S33_ISOLATION_DESIGN.caps_proposal.neurons, 0, 'S-3.3: probe uses 0 Neurons');
eq(S33_ISOLATION_DESIGN.caps_proposal.worker_invocations, 50, 'S-3.3: invocation cap 50 proposed');
ok(S33_ISOLATION_DESIGN.attribution_method.some((s) => s.includes('scriptName')), 'S-3.3: script-filtered attribution required');
ok(/UNCHECKED/.test(S33_ISOLATION_DESIGN.fallback), 'S-3.3: fallback keeps box UNCHECKED');
eq(SIGNING_CUSTODY_RECORD.status.includes('no key generated'), true, 'custody: no key generated');
ok(/Ed25519/.test(SIGNING_CUSTODY_RECORD.algorithm), 'custody: Ed25519 recorded');
ok(SIGNING_CUSTODY_RECORD.rollover.length >= 3, 'custody: rollover steps recorded');
ok(/never be presented as signed/.test(SIGNING_CUSTODY_RECORD.no_unsigned_rule), 'custody: no-unsigned rule recorded');
eq(AGENT_DISTRIBUTION_DESIGN.keys_generated, false, 'custody: distribution design keys_generated false');
ok(/Ed25519/.test(AGENT_DISTRIBUTION_DESIGN.signing_algorithm), 'custody: advanced.mjs record completed');
ok(PHASE8_READINESS_CHECKLIST.some((c) => c.item.includes('Gate 8-A')), 'readiness: Gate 8-A listed');
ok(PHASE8_READINESS_CHECKLIST.some((c) => c.item.includes('B-G8')), 'readiness: B-G8 listed');
ok(PHASE8_READINESS_CHECKLIST.every((c) => !/approved|authorized to deploy/i.test(c.state)), 'readiness: nothing claims deploy approval');

// --- Audit-fix regressions (H-1/H-2/M-1..M-5/L-4) ---
// H-1: >500 preferences paged to empty; retry after partial repairs.
const bigStore = await seed();
for (let i = 0; i < 501; i += 1) {
  await bigStore.insert('user_preferences', { id: `prf_big_${i}`, user_id: 'usr_2', organization_id: 'org_1', pref_key: `ai_explanation:big_${i}`, pref_value_json: '{}', updated_at: NOW });
}
const bigDone = await anonymiseUser({ store: bigStore, userId: 'usr_2', requestedAt: NOW, now: NOW + 31 * 86400000 });
eq(bigDone.preferencesRemoved, 502, 'H-1: 502 preferences removed (paged past 500)');
eq(bigStore.rows('user_preferences').some((r) => r.user_id === 'usr_2'), false, 'H-1: no preference remains');
eq(bigDone.channelsRemoved, 0, 'H-1: channels counted');
const chanStore = await seed();
await chanStore.insert('notification_channels', { id: 'chn_usr2', organization_id: 'org_1', channel_type: 'browser_push', name: 'P', config_json: '{"endpoint":"https://fcm.googleapis.com/x","keys":{"p256dh":"k","auth":"a"}}', enabled: 1, created_by_user_id: 'usr_2', created_at: NOW, updated_at: NOW });
const chanDone = await anonymiseUser({ store: chanStore, userId: 'usr_2', requestedAt: NOW, now: NOW + 31 * 86400000 });
eq(chanDone.channelsRemoved, 1, 'H-1: user push channel removed');
eq(chanDone.auditIpsNulled, 1, 'H-1: audit IP nulled');
const retryDone = await anonymiseUser({ store: chanStore, userId: 'usr_2', requestedAt: NOW, now: NOW + 32 * 86400000 });
eq(retryDone.anonymised, true, 'H-1: retry still runs cleanup (no permanent partial)');
// M-3: grace fails closed
eq((await anonymiseUser({ store: await seed(), userId: 'usr_2', now: NOW })).anonymised, false, 'M-3: missing requestedAt refused');
// H-2: tombstones fail closed
await throws(() => applyTombstones(rehearsal.backup, { deletedRowKeys: { user_preference: ['prf_1'] } }), /unknown table/, 'H-2: typo table throws');
await throws(() => applyTombstones(rehearsal.backup, { deletedExplanationIds: ['exp_TYPO'] }), /unmatched tombstones/, 'H-2: unmatched explanation throws');
await throws(() => applyTombstones(rehearsal.backup, { anonymisedUserIds: ['usr_TYPO'] }), /unmatched tombstones/, 'H-2: unmatched user throws');
ok(/journal/.test(TOMBSTONE_SOURCE.primary), 'H-2: durable tombstone journal named');
const extracted = extractTombstonesFromAudit([
  { action: 'ai.explanation_deleted', details_json: '{"explanation_id":"exp_9"}' },
  { action: 'user.anonymised', user_id: 'usr_9', details_json: '{}' },
]);
eq(extracted.deletedExplanationIds[0], 'exp_9', 'H-2: audit extractor explanation');
eq(extracted.anonymisedUserIds[0], 'usr_9', 'H-2: audit extractor user');
// M-1: manifest body inside hash; total_rows recomputed
const manifestTamper = JSON.parse(JSON.stringify(rehearsal.backup));
manifestTamper.manifest.classification = 'public-shareable';
manifestTamper.manifest.handling = 'Share freely';
await throws(() => verifyBackup(manifestTamper), /manifest hash mismatch/, 'M-1: classification tamper detected');
// M-2: sensitive inventory complete
ok(SENSITIVE_COLUMNS.includes('notification_channels.config_json'), 'M-2: config_json listed sensitive');
ok(SENSITIVE_COLUMNS.includes('agent_jobs.payload_hash'), 'M-2: payload_hash listed sensitive');
// M-4: verification failure rolls back
class DroppingStore extends MemoryStore {
  async insert(table, row) { if (table === 'alerts') return row; return super.insert(table, row); }
}
const dropTarget = new DroppingStore();
await throws(() => restoreBackup({ target: dropTarget, backup: rehearsal.backup }), /verification failed.*rollback/, 'M-4: verification failure rolls back');
eq(await dropTarget.count('users', {}), 0, 'M-4: target empty after verification rollback');
// M-5: paged export count-first, truncation hard-stops
const paged = await exportBackupPaged({
  countRows: async (t) => source.rows(t).length,
  readPage: async (t, { limit, offset }) => source.rows(t).slice(offset, offset + limit),
  now: NOW, pageSize: 2,
});
eq(paged.manifest.total_rows, 24, 'M-5: paged export complete');
await throws(() => exportBackupPaged({
  countRows: async () => 5,
  readPage: async () => [],
  now: NOW,
}), /truncated/, 'M-5: paged truncation hard-stops');
// L-4: unknown dry-run step throws
await throws(async () => dryRunRehearsal({ failAt: 'smok' }), /unknown rehearsal step/, 'L-4: typo failAt throws');

// Re-audit H-1 residual: >500 audit IPs all nulled, retry completes.
const ipStore = await seed();
for (let i = 0; i < 601; i += 1) {
  await ipStore.insert('audit_logs', { id: `aud_ip_${i}`, organization_id: 'org_1', user_id: 'usr_2', actor_type: 'user', action: 'x', details_json: '{}', ip_address: '203.0.113.1', created_at: NOW });
}
const ipDone = await anonymiseUser({ store: ipStore, userId: 'usr_2', requestedAt: NOW, now: NOW + 31 * 86400000 });
eq(ipDone.auditIpsNulled, 602, 'H-1 residual: 602 audit IPs nulled (offset paging)');
eq(ipStore.rows('audit_logs').some((r) => r.user_id === 'usr_2' && r.ip_address), false, 'H-1 residual: no audit IP remains');
ok(SENSITIVE_COLUMNS.includes('monitoring_checks.idempotency_key'), 'M-2 residual: checks idempotency_key listed');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
