#!/usr/bin/env node
/**
 * FS AI NetMonitor — Phase 7 SSRF fix regressions (2026-12-13).
 * Live D-P7-14 findings replayed in harness: T-SSRF-10 redirect-to-
 * metadata FAILED (not BLOCKED), T-SSRF-17 oversize truncated=false,
 * T-SSRF-15 flip not exercised (runner PUT 404; route is PATCH), Proof C2 entry bug
 * (prepare received {sql,params} object). $0, no live calls.
 */
import { probeHttp, executeDueCloudJobs } from '../src/cloudProbe.mjs';
import { createD1BackupReader, createD1RestoreTarget, exportBackupPaged, restoreBackup, BACKUP_TABLE_ORDER, BACKUP_COUNTER_TABLE } from '../src/backupRestore.mjs';
import { MemoryStore } from './memoryStore.mjs';

let passed = 0; let failed = 0;
function assert(cond, label, extra = '') {
  if (cond) { passed += 1; console.log(`PASS  ${label}`); }
  else { failed += 1; console.log(`FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
}
const PUBLIC = ['93.184.216.34'];
const resolvePublic = async () => PUBLIC;

// --- T-SSRF-10 live shapes -------------------------------------------------
{
  // (a) Normal 302 to metadata (seam shape that already passed).
  const r = await probeHttp({ url: 'https://example.com/', resolve: resolvePublic,
    fetchImpl: async () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } }) });
  assert(r.execution_state === 'BLOCKED', 'T-SSRF-10a: 302 to metadata BLOCKED', r.execution_state);
  // (b) Opaque redirect: status 0, type opaqueredirect, no Location.
  const opaque = { status: 0, type: 'opaqueredirect', headers: new Headers(), body: null };
  const r2 = await probeHttp({ url: 'https://example.com/', resolve: resolvePublic, fetchImpl: async () => opaque });
  assert(r2.execution_state === 'BLOCKED' && r2.error_code === 'SSRF_BLOCKED', 'T-SSRF-10b: opaque redirect BLOCKED (live FAILED shape)', `${r2.execution_state}/${r2.error_code}`);
  // (c) Redirect status without Location.
  const r3 = await probeHttp({ url: 'https://example.com/', resolve: resolvePublic,
    fetchImpl: async () => new Response(null, { status: 302 }) });
  assert(r3.execution_state === 'BLOCKED', 'T-SSRF-10c: 302 without Location BLOCKED', r3.execution_state);
  // (d) 304 is not a redirect: stays FAILED HTTP_304, not BLOCKED.
  const r4 = await probeHttp({ url: 'https://example.com/', resolve: resolvePublic,
    fetchImpl: async () => new Response(null, { status: 304 }) });
  assert(r4.execution_state === 'FAILED' && r4.error_code === 'HTTP_304', 'T-SSRF-10d: 304 stays FAILED', `${r4.execution_state}/${r4.error_code}`);
  // (e) Public redirect chain still works (no weakening / no over-block).
  let hop = 0;
  const r5 = await probeHttp({ url: 'https://example.com/', resolve: resolvePublic,
    fetchImpl: async () => { hop += 1; return hop === 1
      ? new Response(null, { status: 302, headers: { location: 'https://example.com/next' } })
      : new Response('ok', { status: 200 }); } });
  assert(r5.execution_state === 'SUCCESS' && r5.value.redirects === 1, 'T-SSRF-10e: public redirect SUCCESS', r5.execution_state);
  // (f) 304 with a Location is not followed (not a redirect status).
  let fetches304 = 0;
  const r6 = await probeHttp({ url: 'https://example.com/', resolve: resolvePublic,
    fetchImpl: async () => { fetches304 += 1; return new Response(null, { status: 304, headers: { location: 'https://example.com/next' } }); } });
  assert(r6.execution_state === 'FAILED' && fetches304 === 1, 'T-SSRF-10f: 304+Location not followed', `${r6.execution_state} fetches=${fetches304}`);
  // (g) Redirect status with unreadable headers -> BLOCKED, not FAILED.
  const noHeaders = { status: 302, type: 'basic', headers: {}, body: null };
  const r7 = await probeHttp({ url: 'https://example.com/', resolve: resolvePublic, fetchImpl: async () => noHeaders });
  assert(r7.execution_state === 'BLOCKED', 'T-SSRF-10g: 302 unreadable headers BLOCKED', r7.execution_state);
}

// --- T-SSRF-17 live shapes -------------------------------------------------
{
  const big = 'x'.repeat(200000);
  const r = await probeHttp({ url: 'https://example.com/', resolve: resolvePublic,
    fetchImpl: async () => new Response(big, { status: 200, headers: { 'content-type': 'text/plain' } }) });
  assert(r.value.response_truncated === true, 'T-SSRF-17a: oversize stream truncated=true', JSON.stringify(r.value));
  // Declared length over cap, stream ends early (short body).
  const r2 = await probeHttp({ url: 'https://example.com/', resolve: resolvePublic,
    fetchImpl: async () => new Response('short', { status: 200, headers: { 'content-length': '200000' } }) });
  assert(r2.value.response_truncated === true, 'T-SSRF-17b: declared>cap truncated=true even if stream short', JSON.stringify(r2.value));
  // Async-iterable body without getReader (runtime shape variance).
  async function* gen() { yield new TextEncoder().encode('x'.repeat(40000)); yield new TextEncoder().encode('x'.repeat(40000)); }
  const fake = { status: 200, type: 'basic', headers: new Headers(), body: gen() };
  const r3 = await probeHttp({ url: 'https://example.com/', resolve: resolvePublic, fetchImpl: async () => fake });
  assert(r3.value.response_truncated === true, 'T-SSRF-17c: async-iterable oversize truncated=true', JSON.stringify(r3.value));
  // Small body not truncated (no over-claim).
  const r4 = await probeHttp({ url: 'https://example.com/', resolve: resolvePublic,
    fetchImpl: async () => new Response('hello', { status: 200 }) });
  assert(r4.value.response_truncated === false && r4.execution_state === 'SUCCESS', 'T-SSRF-17d: small body truncated=false', JSON.stringify(r4.value));
}

// --- T-SSRF-15 exercisable flip --------------------------------------------
// Live failure: runner PUT (404; route is PATCH) and PATCH validation
// rejects private addresses by design, so an API flip cannot exercise
// the case. Follow-up design: proof-entry flip endpoint updates the
// stored address directly (simulating DNS/config change after creation),
// then the scheduled run must BLOCK with no fetch. Harness equivalent:
{
  const store = new MemoryStore(); const now = Date.now();
  await store.insert('monitoring_targets', { id: 'tgt_flip', organization_id: 'org_flip', name: 'flip', target_kind: 'website', address: 'https://example.com', port: null, scope_json: '{}', status: 'unknown', created_at: now, updated_at: now });
  await store.insert('monitoring_checks', { id: 'chk_flip', organization_id: 'org_flip', target_id: 'tgt_flip', name: 'c', check_type: 'http_status', probe_source: 'cloud_probe', interval_seconds: 300, enabled: 1, created_at: now, updated_at: now });
  await store.insert('monitoring_schedules', { id: 'sch_flip', organization_id: 'org_flip', check_id: 'chk_flip', interval_seconds: 300, enabled: 1, next_run_at: now - 1000, last_run_at: null, last_job_id: null, created_at: now, updated_at: now });
  // Direct stored-address flip (the proof-entry endpoint's job live).
  const row = await store.get('monitoring_targets', 'tgt_flip', 'org_flip');
  await store.update('monitoring_targets', 'tgt_flip', { address: 'http://192.168.1.1/' }, 'org_flip');
  assert(row.address === 'https://example.com', 'T-SSRF-15a: pre-flip address public');
  let fetched = false;
  const out = await executeDueCloudJobs({ store, now, resolve: resolvePublic,
    fetchImpl: async () => { fetched = true; return new Response('ok'); }, s1Passed: true });
  const results = await store.list('monitoring_results', { organization_id: 'org_flip' }, { limit: 10 });
  assert(!fetched, 'T-SSRF-15b: flipped-private scheduled run makes no fetch');
  assert(!results.some((x) => x.execution_state === 'SUCCESS'), 'T-SSRF-15c: no forged SUCCESS after flip');
  assert(out.executed === 0 && out.skipped === 1 && out.outcomes?.[0]?.reason === 'SSRF_BLOCKED',
    'T-SSRF-15d: flip outcome SSRF_BLOCKED, executed=0', JSON.stringify(out).slice(0, 200));
}

// --- Proof C2 entry path: D1 adapters --------------------------------------
{
  const prepared = [];
  const tables = Object.fromEntries([...BACKUP_TABLE_ORDER, BACKUP_COUNTER_TABLE].map((t) => [t, []]));
  tables.users = [{ id: 'usr_1', email: 'a@example.com' }];
  tables.login_lockouts = [{ account_key: 'h1', consecutive_failures: 1, locked_until: null, updated_at: 1700000000000 }];
  const fakeDb = {
    prepare(sql) {
      prepared.push(sql);
      if (typeof sql !== 'string') throw new Error('prepare expects string (C2 bug shape)');
      let params = [];
      const stmt = {
        bind(...p) { params = p; return stmt; },
        async all() {
          const m = sql.match(/FROM (\w+)/); const table = m[1];
          if (sql.startsWith('SELECT COUNT')) return { results: [{ n: tables[table].length }] };
          const [limit, offset] = params;
          return { results: tables[table].slice(offset, offset + limit) };
        },
        async run() { return { success: true, meta: { rows_written: 1 } }; },
      };
      return stmt;
    },
  };
  const reader = createD1BackupReader(fakeDb);
  const backup = await exportBackupPaged({ ...reader, now: 1700000000000, pageSize: 1 });
  assert(backup.manifest.total_rows === 2, 'C2a: export via D1 adapter rows=2', String(backup.manifest.total_rows));
  assert(prepared.every((s) => typeof s === 'string'), 'C2b: every prepare() received a string');
  // Restore into empty target via adapter (counter table through db).
  const store = new MemoryStore();
  const inserted = [];
  const origInsert = store.insert.bind(store);
  store.insert = async (t, row) => { inserted.push([t, row.id]); return origInsert(t, row); };
  const counterRows = [];
  const emptyDb = { prepare(sql) { prepared.push(sql); if (typeof sql !== 'string') throw new Error('prepare expects string');
    let params = [];
    const stmt = { bind(...p) { params = p; return stmt; },
      async all() { const m = sql.match(/FROM (\w+)/); const t = m[1];
        const n = t === 'login_lockouts' ? counterRows.length : (await store.list(t, {}, { limit: 1000 })).length;
        return { results: [{ n }] }; },
      async run() { if (sql.startsWith('INSERT INTO login_lockouts')) counterRows.push(params);
        if (sql.startsWith('DELETE FROM login_lockouts')) counterRows.length = 0;
        return { success: true }; } }; return stmt; } };
  const target = createD1RestoreTarget(emptyDb, store);
  const out = await restoreBackup({ target, backup });
  assert(out.restored === true && out.total_rows === 2, 'C2c: restore via D1 adapter', JSON.stringify(out));
  assert(prepared.every((s) => typeof s === 'string'), 'C2d: restore prepare() strings only');
}

{
  // Crafted counter column must be refused before SQL is built (M-2).
  const target2 = createD1RestoreTarget({ prepare() { throw new Error('must not prepare'); } }, new MemoryStore());
  let refused = false;
  try { await target2.insert('login_lockouts', { account_key: 'x', 'evil) VALUES (1); --': 1 }); }
  catch { refused = true; }
  assert(refused, 'C2e: crafted login_lockouts column refused (allowlist)');
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
