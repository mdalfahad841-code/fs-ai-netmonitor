/**
 * Duplicate-measurement dedupe tests (owner decision 2026-12-18).
 * Same measurement identity saved repeatedly = 1 row; genuinely new
 * measurement (different measured_at / value / attempt) = new row;
 * cross-org identical content = separate rows. No schema change.
 */
import { storeResult, measurementIdentityHash } from '../src/history.mjs';
import { MemoryStore } from './memoryStore.mjs';

let passed = 0; let failed = 0;
function ok(cond, name) {
  if (cond) { passed += 1; console.log(`PASS  ${name}`); }
  else { failed += 1; console.log(`FAIL  ${name}`); }
}

const NOW = 1766000000000;
const meas = (over = {}) => ({
  target_id: 'tgt_1', check_id: 'chk_1', probe_source: 'cloud_probe',
  execution_location: 'cloud_probe', method: 'https', measured_at: NOW,
  data_quality: 'MEASURED', execution_state: 'SUCCESS', confidence: 'low',
  latency_ms: 42, value: { status: 200 }, sample_count: 1, success_count: 1,
  ...over,
});

{
  const store = new MemoryStore();
  const a = await storeResult({ store, orgId: 'org_a', result: meas(), now: NOW });
  ok(a.ok && !a.deduplicated, 'dedupe: first save stores');
  const b = await storeResult({ store, orgId: 'org_a', result: meas(), now: NOW + 5000 });
  ok(b.ok && b.deduplicated === true, 'dedupe: identical re-save deduplicated');
  ok(b.result.id === a.result.id, 'dedupe: existing row returned');
  ok(b.accounting.writeUnits === 0, 'dedupe: no write charge on re-save');
  ok(await store.count('monitoring_results', { organization_id: 'org_a' }) === 1,
    'dedupe: same save twice = 1 row');

  const c = await storeResult({ store, orgId: 'org_a', result: meas({ measured_at: NOW + 60000 }), now: NOW + 60000 });
  ok(c.ok && !c.deduplicated, 'dedupe: different measured_at saves (real history kept)');
  const d = await storeResult({ store, orgId: 'org_a', result: meas({ latency_ms: 43 }), now: NOW });
  ok(d.ok && !d.deduplicated, 'dedupe: different value at same time saves');
  const e = await storeResult({ store, orgId: 'org_a', result: meas(), attemptIndex: 1, now: NOW });
  ok(e.ok && !e.deduplicated, 'dedupe: different attempt saves');
  ok(await store.count('monitoring_results', { organization_id: 'org_a' }) === 4,
    'dedupe: 4 distinct measurements = 4 rows');

  const f = await storeResult({ store, orgId: 'org_b', result: meas(), now: NOW });
  ok(f.ok && !f.deduplicated, 'dedupe: cross-org identical content saves separately');
  ok(await store.count('monitoring_results', { organization_id: 'org_b' }) === 1,
    'dedupe: org_b has its own row');

  // Legacy row (payload_hash null, pre-fix) still dedupes by recompute.
  const legacy = { ...a.result, id: 'res_legacy', target_id: 'tgt_legacy', payload_hash: null };
  await store.insert('monitoring_results', legacy);
  const g = await storeResult({
    store, orgId: 'org_a',
    result: meas({ target_id: 'tgt_legacy' }), now: NOW,
  });
  ok(g.ok && g.deduplicated === true && g.result.id === 'res_legacy',
    'dedupe: legacy null-hash row matched by recomputed identity');

  // Same explicit id + identical content returns existing; same id +
  // different content conflicts, never silently eaten (audit 65 M-1).
  const h1 = await storeResult({ store, orgId: 'org_a', result: meas({ id: 'res_fixed', measured_at: NOW + 120000 }), now: NOW });
  const h2 = await storeResult({ store, orgId: 'org_a', result: meas({ id: 'res_fixed', measured_at: NOW + 120000 }), now: NOW });
  ok(h1.ok && h2.ok && h2.deduplicated === true && h2.result.id === 'res_fixed',
    'dedupe: same explicit id + same content returns existing row');
  const h3 = await storeResult({ store, orgId: 'org_a', result: meas({ id: 'res_fixed', measured_at: NOW + 180000, latency_ms: 99 }), now: NOW });
  ok(h3.ok === false && h3.conflict === true,
    'dedupe: same explicit id + different content conflicts (M-1)');

  // Identity hash stability: field order in value does not matter.
  const hA = await measurementIdentityHash({ organization_id: 'o', target_id: 't', measured_at: 1, value_json: '{"a":1,"b":2}' });
  const hB = await measurementIdentityHash({ organization_id: 'o', target_id: 't', measured_at: 1, value_json: '{"b":2,"a":1}' });
  ok(hA === hB, 'dedupe: value key order does not change identity');
}

console.log(`\ntest_duplicate_dedupe: ${passed} PASS / ${failed} FAIL`);
if (failed > 0) process.exit(1);
