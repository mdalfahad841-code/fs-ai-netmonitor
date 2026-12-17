/**
 * Phase 8 deploy audit H-1 regression (2026-12-17): API-created check
 * must insert a monitoring_schedules row (due now) or the cloud tick
 * can never execute it. Patch syncs interval/enabled; delete disables.
 */
import { MemoryStore } from './memoryStore.mjs';
import { dispatch } from '../src/router.mjs';
import { InMemoryRateLimiter } from '../src/ratelimit.mjs';
import { defaultQuotaConfig } from '../src/quota.mjs';
import { executeDueCloudJobs } from '../src/cloudProbe.mjs';

let passed = 0; let failed = 0;
function ok(cond, name) {
  if (cond) { passed += 1; console.log(`PASS  ${name}`); }
  else { failed += 1; console.log(`FAIL  ${name}`); }
}
const store = new MemoryStore();
const deps = { store, rateLimiter: new InMemoryRateLimiter(),
  quotaConfig: defaultQuotaConfig(), encryptionKeyAvailable: false,
  allowedOrigins: [], resolve: async () => ['93.184.216.34'], s1Passed: true };
const call = (method, pathname, body, token) => dispatch(deps, {
  method, pathname, query: {}, body: body || null, ip: '203.0.113.1',
  headers: { 'x-requested-with': 'FS-AI-NetMonitor',
    ...(token ? { authorization: `Bearer ${token}` } : {}) },
});
const reg = await call('POST', '/api/v1/auth/register',
  { email: 'sched@example.com', password: 'long-password-123', display_name: 'Sched' });
ok(reg.status === 201, `register 201 (${reg.status})`);
const login = await call('POST', '/api/v1/auth/login',
  { email: 'sched@example.com', password: 'long-password-123' });
const token = login.body.session_token || login.body.token;
ok(Boolean(token), 'login token');
const org = await call('POST', '/api/v1/organizations', { name: 'Sched Org' }, token);
const orgId = org.body.organization.id;
const tgt = await call('POST', `/api/v1/organizations/${orgId}/targets`,
  { name: 'Example', target_kind: 'website', address: 'https://example.com' }, token);
ok(tgt.status === 201, `target 201 (${tgt.status})`);
const chk = await call('POST', `/api/v1/organizations/${orgId}/checks`,
  { name: 'HTTPS', check_type: 'http_status', probe_source: 'cloud_probe',
    target_id: tgt.body.target.id, interval_seconds: 300 }, token);
ok(chk.status === 201, `check 201 (${chk.status})`);
const schedule = await store.getScheduleByCheckId(chk.body.check.id, orgId);
ok(Boolean(schedule), 'schedule row created with check');
ok(schedule && schedule.enabled === 1 && schedule.interval_seconds === 300,
  'schedule enabled + interval synced');
ok(schedule && schedule.next_run_at <= Date.now(), 'schedule due now (first tick executes)');
const tick = await executeDueCloudJobs({ store, now: Date.now(), orgId, budget: 10,
  s1Passed: true, resolve: async () => ['93.184.216.34'],
  fetchImpl: async () => new Response('ok', { status: 200 }) });
ok(tick.executed >= 1, `cloud tick executes API-created check (executed=${tick.executed})`);
const results = await store.list('monitoring_results', { organization_id: orgId }, { limit: 10 });
ok(results.length >= 1, `result stored (${results.length})`);
const patch = await call('PATCH', `/api/v1/organizations/${orgId}/checks/${chk.body.check.id}`,
  { interval_seconds: 600, enabled: 0 }, token);
ok(patch.status === 200, `patch 200 (${patch.status})`);
const schedule2 = await store.getScheduleByCheckId(chk.body.check.id, orgId);
ok(schedule2.interval_seconds === 600 && schedule2.enabled === 0, 'patch syncs schedule');
console.log(`\nPhase 8 deploy H-1: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
