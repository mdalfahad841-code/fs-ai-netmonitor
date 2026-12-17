/**
 * FS AI NetMonitor — export-based backup / restore (Phase 7 Round 4,
 * deliverable 7.5; D-P7-5 (a) DELEGATED, privacy P-7).
 *
 * What this is: a deterministic, hash-verified export of the 18 product
 * tables (+ the login_lockouts counter table) and a restore into an
 * EMPTY target, performed and timed in the local harness. The live
 * throwaway-D1 rehearsal (export -> delete -> restore -> verify on real
 * D1) is prepared for the D-P7-14 batch round; nothing here runs live.
 *
 * Honesty rules built in:
 * - A backup contains credential hashes (password_hash, token_hash,
 *   bot_token_ciphertext, session/reset hashes). The manifest says so
 *   (`classification: 'sensitive-credential-hashes'`); a backup file must
 *   be encrypted at rest with an owner-held key before it leaves the
 *   operator's machine. This module never uploads anything.
 * - Restore refuses a non-empty target: merging a backup into live data
 *   is how deleted data resurrects (P-7). The only supported restore is
 *   into an empty database, followed by tombstone application for
 *   deletions/anonymisations that happened after the backup was taken.
 * - Truncation is a hard failure, never a silent partial backup: the
 *   row source must page (live D1: ORDER BY id LIMIT/OFFSET) and the
 *   manifest records per-table counts + SHA-256 over canonical JSON.
 */
import { TABLE_COLUMNS, assertTable, assertColumns } from './d1Store.mjs';
import { sha256Hex } from './auth.mjs';
import { RETENTION } from './constants.mjs';

// FK-safe insertion order (parents before children), matching migration
// 0001 topological order. login_lockouts is the counter table (ruled not
// a 19th product table, D-P6-14 (iii)); it is backed up so lockout state
// survives a restore, and restored last (no FKs).
export const BACKUP_TABLE_ORDER = Object.freeze([
  'users', 'organizations', 'memberships', 'projects',
  'monitoring_targets', 'monitoring_checks', 'monitoring_schedules',
  'agents', 'agent_tokens', 'agent_jobs', 'monitoring_results',
  'incidents', 'alert_rules', 'alerts', 'notification_channels',
  'audit_logs', 'usage_metrics', 'user_preferences',
]);
export const BACKUP_COUNTER_TABLE = 'login_lockouts';
export const BACKUP_FORMAT = 'fsai-netmonitor-backup/1';

// Columns whose presence makes a backup sensitive. Listed in the manifest
// so an operator cannot mistake the export for a shareable file.
export const SENSITIVE_COLUMNS = Object.freeze([
  'users.password_hash', 'users.session_token_hash',
  'users.recovery_code_hashes_json', 'users.reset_token_hash',
  'agent_tokens.token_hash', 'agent_tokens.device_binding_hash',
  'agents.device_fingerprint_hash',
  'notification_channels.bot_token_ciphertext',
  // config_json holds plaintext push endpoint + p256dh/auth keys.
  'notification_channels.config_json',
  // Idempotency material on the six key-accepting tables.
  ...['monitoring_targets', 'monitoring_checks', 'agent_jobs',
    'monitoring_results', 'alerts', 'alert_rules']
    .flatMap((table) => [`${table}.payload_hash`, `${table}.original_response_json`]),
  'monitoring_targets.idempotency_key', 'monitoring_checks.idempotency_key',
  'alert_rules.idempotency_key',
  'agent_jobs.idempotency_key', 'monitoring_results.idempotency_key',
  'alerts.idempotency_key',
]);

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

function rowKey(table, row) {
  if (table === BACKUP_COUNTER_TABLE) return row.account_key;
  return row.id;
}

function sortRows(table, rows) {
  return [...rows].sort((a, b) => String(rowKey(table, a)).localeCompare(String(rowKey(table, b))));
}

async function tableDigest(table, rows) {
  return sha256Hex(canonicalJson(sortRows(table, rows)));
}

/**
 * Export a backup. `readRows(table)` must return ALL rows of the table
 * (paged by the caller on live D1 — see backupPageSql). Returning a
 * truncated page is detected only if the caller reports `expectedCounts`;
 * the live procedure therefore always passes counts read first.
 */
export async function exportBackup({ readRows, now = Date.now(), expectedCounts = null } = {}) {
  if (typeof readRows !== 'function') throw new Error('exportBackup requires a readRows(table) function');
  const tables = {};
  const manifestTables = {};
  let totalRows = 0;
  for (const table of [...BACKUP_TABLE_ORDER, BACKUP_COUNTER_TABLE]) {
    const rows = sortRows(table, await readRows(table));
    if (expectedCounts && expectedCounts[table] !== undefined && expectedCounts[table] !== rows.length) {
      throw new Error(`backup truncated: ${table} expected ${expectedCounts[table]} rows, read ${rows.length}`);
    }
    tables[table] = rows;
    manifestTables[table] = { rows: rows.length, sha256: await tableDigest(table, rows) };
    totalRows += rows.length;
  }
  const manifest = {
    format: BACKUP_FORMAT,
    created_at: now,
    classification: 'sensitive-credential-hashes',
    sensitive_columns: [...SENSITIVE_COLUMNS],
    handling: 'Encrypt at rest with an owner-held key before storage or transfer. Never upload unencrypted. Restore only into an empty database, then apply post-backup tombstones.',
    tables: manifestTables,
    total_rows: totalRows,
  };
  manifest.manifest_sha256 = await sha256Hex(canonicalJson(manifest));
  return { manifest, tables };
}

/** Paged read SQL for the live D1 export (identifiers allowlisted). */
export function backupPageSql(table, { limit = 500, offset = 0 } = {}) {
  if (table !== BACKUP_COUNTER_TABLE) assertTable(table);
  const order = table === BACKUP_COUNTER_TABLE ? 'account_key' : 'id';
  const lim = Math.min(1000, Math.max(1, Math.floor(limit) || 500));
  const off = Math.max(0, Math.floor(offset) || 0);
  return { sql: `SELECT * FROM ${table} ORDER BY ${order} ASC LIMIT ? OFFSET ?`, params: [lim, off] };
}

export function backupCountSql(table) {
  if (table !== BACKUP_COUNTER_TABLE) assertTable(table);
  return { sql: `SELECT COUNT(*) AS n FROM ${table}`, params: [] };
}

/** Verify manifest hashes/counts and row shape. Throws on any mismatch. */
export async function verifyBackup(backup) {
  if (!backup || backup.manifest?.format !== BACKUP_FORMAT) throw new Error('not a fsai-netmonitor-backup/1 export');
  for (const table of [...BACKUP_TABLE_ORDER, BACKUP_COUNTER_TABLE]) {
    const rows = backup.tables?.[table];
    if (!Array.isArray(rows)) throw new Error(`backup missing table ${table}`);
    const entry = backup.manifest.tables?.[table];
    if (!entry || entry.rows !== rows.length) throw new Error(`backup count mismatch: ${table}`);
    const digest = await tableDigest(table, rows);
    if (digest !== entry.sha256) throw new Error(`backup hash mismatch: ${table}`);
    const seen = new Set();
    for (const row of rows) {
      const key = rowKey(table, row);
      if (key === undefined || key === null) throw new Error(`backup row without key in ${table}`);
      if (seen.has(key)) throw new Error(`backup duplicate key ${key} in ${table}`);
      seen.add(key);
      if (table !== BACKUP_COUNTER_TABLE) assertColumns(table, Object.keys(row));
    }
  }
  const { manifest_sha256, ...manifestBody } = backup.manifest;
  const manifestDigest = await sha256Hex(canonicalJson(manifestBody));
  if (manifestDigest !== manifest_sha256) throw new Error('backup manifest hash mismatch');
  const summed = Object.values(backup.manifest.tables).reduce((a, e) => a + e.rows, 0);
  if (summed !== backup.manifest.total_rows) throw new Error('backup total_rows mismatch');
  return { ok: true, total_rows: summed };
}

/**
 * Apply post-backup deletions so a restore cannot resurrect them (P-7):
 * - deletedExplanationIds: user_preferences rows keyed
 *   `ai_explanation:{id}` removed.
 * - anonymisedUserIds: personal fields scrubbed exactly as the
 *   anonymisation executor scrubs them; preferences of those users
 *   removed; audit rows keep the user_id as a stable pseudonym.
 * - deletedPreferenceIds / deletedRowKeys ({table: [ids]}): generic.
 * Returns a new backup object with a recomputed manifest.
 */
export async function applyTombstones(backup, {
  deletedExplanationIds = [], anonymisedUserIds = [], deletedRowKeys = {}, now = Date.now(),
} = {}) {
  await verifyBackup(backup);
  // Fail closed (audit H-2): a typo'd table or unmatched id must throw,
  // never silently restore deleted data.
  for (const table of Object.keys(deletedRowKeys)) {
    if (![...BACKUP_TABLE_ORDER, BACKUP_COUNTER_TABLE].includes(table)) {
      throw new Error(`tombstone for unknown table ${table} — refusing to apply`);
    }
  }
  const unmatched = [];
  for (const id of deletedExplanationIds) {
    if (!backup.tables.user_preferences.some((r) => r.pref_key === `ai_explanation:${id}`)) unmatched.push(`explanation:${id}`);
  }
  for (const id of anonymisedUserIds) {
    if (!backup.tables.users.some((u) => u.id === id)) unmatched.push(`user:${id}`);
  }
  for (const [table, keys] of Object.entries(deletedRowKeys)) {
    for (const key of keys) {
      if (!backup.tables[table].some((r) => rowKey(table, r) === key)) unmatched.push(`${table}:${key}`);
    }
  }
  if (unmatched.length) throw new Error(`unmatched tombstones (refusing restore): ${unmatched.join(', ')}`);
  const tables = {};
  for (const [table, rows] of Object.entries(backup.tables)) tables[table] = rows.map((r) => ({ ...r }));
  const explKeys = new Set(deletedExplanationIds.map((id) => `ai_explanation:${id}`));
  const anon = new Set(anonymisedUserIds);
  tables.user_preferences = tables.user_preferences.filter(
    (r) => !explKeys.has(r.pref_key) && !anon.has(r.user_id),
  );
  tables.users = tables.users.map((u) => (anon.has(u.id) ? scrubUserRow(u, now) : u));
  tables.memberships = tables.memberships.filter((m) => !anon.has(m.user_id));
  // Push/Telegram channels created by an anonymised user carry device
  // credentials (config_json endpoint + auth keys): removed, not restored.
  tables.notification_channels = tables.notification_channels.filter((c) => !anon.has(c.created_by_user_id));
  tables.audit_logs = tables.audit_logs.map((r) => (anon.has(r.user_id) ? { ...r, ip_address: null } : r));
  for (const [table, keys] of Object.entries(deletedRowKeys)) {
    const drop = new Set(keys);
    tables[table] = (tables[table] || []).filter((r) => !drop.has(rowKey(table, r)));
  }
  // Re-export through the same path so hashes/counts are recomputed.
  return exportBackup({ readRows: async (t) => tables[t] || [], now });
}

export function scrubUserRow(user, now = Date.now()) {
  return {
    ...user,
    email: `anonymised+${user.id}@invalid`,
    // NOT NULL column (0001_init.sql): placeholder, never the original
    // name and never null — null failed live restore 2026-12-14 (C2).
    display_name: 'Anonymised user',
    password_hash: 'anonymised',
    session_token_hash: null,
    session_expires_at: null,
    session_issued_at: null,
    recovery_code_hashes_json: null,
    reset_token_hash: null,
    reset_token_expires_at: null,
    reset_token_used_at: null,
    status: 'anonymised',
    updated_at: now,
  };
}

/**
 * Restore into an EMPTY target store (insert/deleteHard/count surface —
 * MemoryStore in harness, D1Store-shaped adapter live). Refuses a
 * non-empty target. On any failure, compensates by deleting what was
 * inserted, in reverse order, and rethrows with the rollback recorded.
 * Returns per-table inserted counts; caller times it.
 */
export async function restoreBackup({ target, backup } = {}) {
  await verifyBackup(backup);
  for (const table of [...BACKUP_TABLE_ORDER, BACKUP_COUNTER_TABLE]) {
    const n = await target.count(table, {});
    if (n > 0) throw new Error(`restore refused: target table ${table} is not empty (${n} rows) — merge-restore would resurrect deleted data (P-7)`);
  }
  const inserted = [];
  try {
    for (const table of [...BACKUP_TABLE_ORDER, BACKUP_COUNTER_TABLE]) {
      for (const row of sortRows(table, backup.tables[table])) {
        await target.insert(table, { ...row });
        inserted.push([table, rowKey(table, row)]);
      }
    }
  } catch (err) {
    let rolledBack = 0;
    for (const [table, key] of [...inserted].reverse()) {
      try { await target.deleteHard(table, key); rolledBack += 1; } catch { /* recorded below */ }
    }
    err.message = `restore failed (${err.message}); compensating rollback deleted ${rolledBack}/${inserted.length} inserted rows`;
    err.rolledBack = rolledBack;
    err.insertedBeforeFailure = inserted.length;
    throw err;
  }
  // Post-restore verification: counts must match the manifest exactly.
  // Verification failure compensates like any other failure (audit M-4).
  const counts = {};
  try {
    for (const table of [...BACKUP_TABLE_ORDER, BACKUP_COUNTER_TABLE]) {
      counts[table] = await target.count(table, {});
      if (counts[table] !== backup.manifest.tables[table].rows) {
        throw new Error(`restore verification failed: ${table} ${counts[table]} != manifest ${backup.manifest.tables[table].rows}`);
      }
    }
  } catch (err) {
    let rolledBack = 0;
    for (const [table, key] of [...inserted].reverse()) {
      try { await target.deleteHard(table, key); rolledBack += 1; } catch { /* recorded below */ }
    }
    err.message = `${err.message}; compensating rollback deleted ${rolledBack}/${inserted.length} inserted rows`;
    err.rolledBack = rolledBack;
    throw err;
  }
  return { restored: true, counts, total_rows: backup.manifest.total_rows };
}

/** Timed harness rehearsal: export -> verify -> restore -> re-export compare. */
export async function rehearseBackupRestore({ source, makeTarget, now = Date.now() } = {}) {
  const t0 = performance.now();
  const backup = await exportBackup({ readRows: async (t) => source.rows(t), now });
  const tExport = performance.now();
  await verifyBackup(backup);
  const target = makeTarget();
  const result = await restoreBackup({ target, backup });
  const tRestore = performance.now();
  const reExport = await exportBackup({ readRows: async (t) => target.rows(t), now });
  const identical = reExport.manifest.manifest_sha256 === backup.manifest.manifest_sha256;
  return {
    backup, result, identical,
    export_ms: tExport - t0,
    restore_ms: tRestore - tExport,
    total_ms: tRestore - t0,
    note: 'Local harness timing (MemoryStore). Proves procedure + integrity + tombstone handling; does NOT prove live D1 export/restore time, rows-written cost, or FK behaviour — that is the D-P7-14 throwaway rehearsal.',
  };
}

// --- User data export + anonymisation (7.5, P-5/P-9) ---------------------

const USER_EXPORT_SECRET_FIELDS = Object.freeze([
  'password_hash', 'session_token_hash', 'recovery_code_hashes_json',
  'reset_token_hash', 'reset_token_expires_at', 'reset_token_used_at',
]);

/**
 * A user's own data export: profile (secrets stripped), memberships,
 * preferences incl. stored AI explanations, and their audit rows.
 * Scope is stated in the export itself; org monitoring data belongs to
 * the organization and is exported via the org report/export paths.
 */
export function exportUserData({ tables, userId, now = Date.now() } = {}) {
  const user = (tables.users || []).find((u) => u.id === userId);
  if (!user) throw new Error('user not found');
  const profile = { ...user };
  for (const f of USER_EXPORT_SECRET_FIELDS) delete profile[f];
  return {
    format: 'fsai-netmonitor-user-export/1',
    exported_at: now,
    scope: 'profile (credential material stripped), memberships, preferences incl. stored AI explanations, audit rows naming this user. Organization monitoring data is exported through the organization export paths, not here.',
    profile,
    memberships: (tables.memberships || []).filter((m) => m.user_id === userId),
    preferences: (tables.user_preferences || []).filter((r) => r.user_id === userId),
    audit_logs: (tables.audit_logs || []).filter((r) => r.user_id === userId),
  };
}

/**
 * Anonymisation executor (P-5): the step deleteMe schedules. Runs only
 * after the 30-day grace (RETENTION.USER_ANONYMISE_GRACE_DAYS) from the
 * delete request; scrubs personal fields, removes memberships and
 * preferences, keeps audit rows with the stable-pseudonym user_id.
 * Idempotent. `requestedAt` is the delete-request timestamp.
 */
export async function anonymiseUser({ store, userId, requestedAt, now = Date.now() } = {}) {
  // Fail closed (audit M-3): a missing/invalid request timestamp or a
  // caller-shortened grace must never anonymise early. The grace figure
  // is RETENTION.USER_ANONYMISE_GRACE_DAYS, not a caller parameter.
  if (!Number.isFinite(requestedAt) || !Number.isFinite(now)) {
    return { anonymised: false, reason: 'delete-request timestamp missing or invalid — refusing' };
  }
  const graceDays = RETENTION.USER_ANONYMISE_GRACE_DAYS;
  const user = await store.get('users', userId);
  if (!user) return { anonymised: false, reason: 'user not found' };
  if (now < requestedAt + graceDays * 24 * 60 * 60 * 1000) {
    return { anonymised: false, reason: `inside ${graceDays}-day grace period` };
  }
  const already = user.status === 'anonymised';
  // Cleanup runs even when status is already 'anonymised' (audit H-1):
  // a partial first run must be resumable, never permanently stuck.
  // Every table is paged until empty — no 500-row bound.
  async function purgeRows(table, filter, orgOf) {
    let removed = 0;
    for (;;) {
      const rows = await store.list(table, filter, { limit: 500 });
      if (!rows.length) return removed;
      for (const row of rows) { await store.deleteHard(table, row.id, orgOf(row)); removed += 1; }
    }
  }
  const membershipsRemoved = await purgeRows('memberships', { user_id: userId }, (r) => r.organization_id);
  const preferencesRemoved = await purgeRows('user_preferences', { user_id: userId }, (r) => r.organization_id);
  // Channels created by the user carry device credentials in config_json.
  const channelsRemoved = await purgeRows('notification_channels', { created_by_user_id: userId }, (r) => r.organization_id);
  // Audit rows keep the stable-pseudonym user_id (P-5); IP is nulled (P-4).
  let auditIpsNulled = 0;
  // Offset paging over ALL of the user's audit rows (re-audit H-1
  // residual): filtering a fixed first page in memory stops at 500
  // because nulled rows refill the page. Offset walks the whole set.
  for (let offset = 0; ; offset += 500) {
    const rows = await store.list('audit_logs', { user_id: userId }, { limit: 500, offset });
    if (!rows.length) break;
    for (const row of rows) {
      if (row.ip_address !== null && row.ip_address !== undefined) {
        await store.update('audit_logs', row.id, { ip_address: null }, row.organization_id);
        auditIpsNulled += 1;
      }
    }
    if (rows.length < 500) break;
  }
  // Personal fields scrubbed LAST, after cleanup succeeded.
  const scrubbed = scrubUserRow(user, now);
  const { id, ...patch } = scrubbed;
  await store.update('users', userId, patch);
  return {
    anonymised: true, already,
    membershipsRemoved, preferencesRemoved, channelsRemoved, auditIpsNulled,
    auditRowsKept: 'user_id retained as stable pseudonym (P-5)',
    note: 'organizations.owner_user_id keeps the pseudonym id (ownership record); no personal field remains on the user row',
  };
}

// --- Tombstone source (audit H-2) -----------------------------------------
// A restore is only as safe as its deletion list. The durable source is
// an operator-held tombstone journal stored SEPARATELY from the database
// (with the encrypted backup), appended on every explanation deletion /
// anonymisation, so it survives the disaster the restore exists for.
// Audit rows inside the database are a secondary source (extractor
// below) usable only when the database itself survives. Proof C2 must
// rehearse with the journal, not an operator-compiled list.
export const TOMBSTONE_SOURCE = Object.freeze({
  primary: 'operator-held tombstone journal stored with the encrypted backup, outside the database; appended on ai.explanation_deleted and anonymisation; applied fail-closed (unknown table / unmatched id throws)',
  secondary: 'audit_logs extractor (extractTombstonesFromAudit) when the database survives',
  disaster_note: 'post-backup audit rows inside a lost database cannot tombstone anything; without the journal, restore must be refused or the resurrection risk owner-accepted in writing',
});

export function extractTombstonesFromAudit(auditRows = []) {
  const deletedExplanationIds = [];
  const anonymisedUserIds = [];
  for (const row of auditRows) {
    let details = {};
    try { details = JSON.parse(row.details_json || '{}'); } catch { details = {}; }
    if (row.action === 'ai.explanation_deleted' && details.explanation_id) {
      deletedExplanationIds.push(details.explanation_id);
    }
    if (row.action === 'user.anonymised' && row.user_id) anonymisedUserIds.push(row.user_id);
  }
  return { deletedExplanationIds, anonymisedUserIds };
}

// --- Paged export procedure (audit M-5) -----------------------------------
// Count-first paging as code, not prose: read the count, page until the
// count is reached, hard-stop on any mismatch. The live D1 adapter
// supplies countRows/readPage over backupCountSql/backupPageSql.
export async function exportBackupPaged({ countRows, readPage, now = Date.now(), pageSize = 500 } = {}) {
  const expectedCounts = {};
  const collected = {};
  for (const table of [...BACKUP_TABLE_ORDER, BACKUP_COUNTER_TABLE]) {
    const expected = await countRows(table);
    expectedCounts[table] = expected;
    const rows = [];
    while (rows.length < expected) {
      const page = await readPage(table, { limit: pageSize, offset: rows.length });
      if (!page.length) throw new Error(`backup truncated: ${table} expected ${expected} rows, paged ${rows.length}`);
      rows.push(...page);
    }
    if (rows.length !== expected) throw new Error(`backup count mismatch: ${table} expected ${expected}, paged ${rows.length}`);
    collected[table] = rows;
  }
  return exportBackup({ readRows: async (t) => collected[t], now, expectedCounts });
}

// --- D1 adapters (live entry path) ----------------------------------------
// The D-P7-14 Proof C2 entry passed the {sql, params} object returned by
// backupCountSql/backupPageSql straight to db.prepare(), which expects a
// string; export and restore 500'd and the built code never ran live
// (2026-12-11). These adapters are the ONLY supported way to wire a D1
// binding into export/restore: prepare receives .sql, params are bound.
function prepareBound(db, { sql, params }) {
  const stmt = db.prepare(sql);
  return params && params.length ? stmt.bind(...params) : stmt;
}

export function createD1BackupReader(db) {
  if (!db || typeof db.prepare !== 'function') throw new Error('createD1BackupReader requires a D1 binding');
  return {
    countRows: async (table) => {
      const out = await prepareBound(db, backupCountSql(table)).all();
      return out.results[0].n;
    },
    readPage: async (table, { limit, offset }) => {
      const out = await prepareBound(db, backupPageSql(table, { limit, offset })).all();
      return out.results;
    },
  };
}

export function createD1RestoreTarget(db, store) {
  if (!db || typeof db.prepare !== 'function') throw new Error('createD1RestoreTarget requires a D1 binding');
  if (!store || typeof store.insert !== 'function') throw new Error('createD1RestoreTarget requires a store');
  const { countRows } = createD1BackupReader(db);
  return {
    count: countRows,
    insert: async (table, row) => {
      if (table === BACKUP_COUNTER_TABLE) {
        // Column allowlist (audit M-2): row keys come from a backup file;
        // never interpolate unallowlisted identifiers into SQL.
        const ALLOWED = ['account_key', 'consecutive_failures', 'locked_until', 'updated_at'];
        const cols = Object.keys(row);
        const bad = cols.filter((c) => !ALLOWED.includes(c));
        if (bad.length) throw new Error(`login_lockouts restore refused: unallowlisted columns ${bad.join(', ')}`);
        await db.prepare(`INSERT INTO login_lockouts (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
          .bind(...cols.map((c) => row[c])).run();
        return row;
      }
      return store.insert(table, row);
    },
    deleteHard: async (table, key) => {
      if (table === BACKUP_COUNTER_TABLE) {
        await db.prepare('DELETE FROM login_lockouts WHERE account_key = ?').bind(key).run();
        return { success: true };
      }
      return store.deleteHard(table, key, null);
    },
  };
}
