#!/usr/bin/env node
/**
 * FS AI NetMonitor — Round 2 Cloud Probe tests (Phase 5).
 * Phase 5 engine build, Round 2 (2026-12-09). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call, no real D1/Worker. Node test servers
 * on 127.0.0.1 only (node:net / node:http); NEVER an external network call.
 *
 * Exercises cloudProbe.mjs (probeTcp / probeHttp / executeProbeJob /
 * executeDueCloudJobs) against the in-memory test store. Every assertion
 * prints PASS/FAIL; the process exits non-zero on any failure.
 *
 * Recorded shapes (not measured here): the 5 s closed-port timeout is the
 * S-1 platform shape (file 21 — closed ports read as 5 s timeouts); these
 * tests assert the TIMEOUT behaviour with a short injected timeout, not
 * the 5 s value. The per-check charge is cloud 9 write-units at execution
 * (file 08 §(h): result INSERT 7 + schedule UPDATE 2); the steady-state
 * lifecycle cost 10 (9 + 1 DELETE at retention) is recorded alongside,
 * not charged twice. The 14-vs-10 gap is RESOLVED by the corrected
 * file 08 §(b) reading (history.mjs header): cloud checks have NO job
 * lifecycle (P4-T07 line 214), so no job row is created anywhere in
 * this module and executeProbeJob takes {check, target} directly.
 * A failed cloud check's retry is the next scheduled tick (attempt_index
 * 0); SSRF-rejected targets are not probed, not stored, and their
 * schedule is not advanced.
 */
import net from 'node:net';
import http from 'node:http';
import { MemoryStore } from './memoryStore.mjs';
import {
  probeTcp, probeHttp, executeProbeJob, executeDueCloudJobs,
  defaultTcpConnect, nodeTcpConnect, CLOUD_CHECK_WRITE_UNITS,
  CLOUD_CHECK_STEADY_STATE_WRITE_UNITS, SCHEDULE_UPDATE_WRITE_UNITS,
  DEFAULT_TCP_TIMEOUT_MS,
} from '../src/cloudProbe.mjs';
import { validateTargetAddress } from '../src/ssrf.mjs';

let passed = 0;
let failed = 0;
const failures = [];
function assert(condition, label, extra = '') {
  if (condition) {
    passed += 1;
    console.log(`PASS  ${label}`);
  } else {
    failed += 1;
    failures.push(label);
    console.log(`FAIL  ${label}${extra ? ` — ${extra}` : ''}`);
  }
}
function eq(a, b, label) {
  assert(a === b, label, `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
}

const NOW = 1_700_000_000_000;
const ORG = 'org_1';

// Fixture validator: the real validator blocks 127.0.0.1 by design, so the
// harness injects this for localhost fixtures only (see cloudProbe.mjs).
const fixtureValidate = async () => ({ ok: true });

// --- Localhost test servers (127.0.0.1, ephemeral ports) -------------------
const tcpServer = net.createServer();
await new Promise((r) => tcpServer.listen(0, '127.0.0.1', r));
const tcpPort = tcpServer.address().port;

const httpServer = http.createServer((req, res) => {
  if (req.url === '/ok') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok'); }
  else if (req.url === '/missing') { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('no'); }
  else if (req.url === '/redir') { res.writeHead(302, { Location: '/ok' }); res.end(); }
  else if (req.url === '/redir-blocked') { res.writeHead(302, { Location: 'http://127.0.0.1:1/gone' }); res.end(); }
  else { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok'); }
});
await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
const httpPort = httpServer.address().port;

// ---------------------------------------------------------------------------
// 1. TCP connect success — truth contract (S-1 shape, localhost fixture)
// ---------------------------------------------------------------------------
{
  const r = await probeTcp({ host: '93.184.216.34', port: 443, connect: async () => true }); // public literal; private hosts are SSRF-blocked (Round 1)
  eq(r.method, 'tcp_connect', 'tcp success: method is tcp_connect (the method actually used)');
  eq(r.probe_source, 'cloud_probe', 'tcp success: probe_source cloud_probe');
  eq(r.execution_location, 'cloud_probe', 'tcp success: execution_location cloud_probe');
  eq(r.execution_state, 'SUCCESS', 'tcp success: execution_state SUCCESS');
  eq(r.data_quality, 'MEASURED', 'tcp success: data_quality MEASURED');
  eq(r.confidence, 'low', 'tcp success: confidence low (1 sample, fixed rule)');
  assert(typeof r.latency_ms === 'number' && r.latency_ms >= 0, 'tcp success: latency_ms is a measured number >= 0');
  assert(r.latency_ms !== null, 'tcp success: latency_ms is not null on success');
  eq(r.value.connected, true, 'tcp success: value.connected true');
  assert(r.error_code === null && r.error_message === null, 'tcp success: no error info on SUCCESS');
}

// ---------------------------------------------------------------------------
// 2. TCP closed port — connection refused (fast) + timeout shape (stubbed)
// ---------------------------------------------------------------------------
{
  // A closed localhost port refuses immediately (ECONNREFUSED), not a
  // timeout — the 5 s timeout shape (S-1) applies to unresponsive hosts.
  const r = await probeTcp({ host: '93.184.216.34', port: 443, connect: async () => { const e = new Error('connect ECONNREFUSED'); e.code = 'ECONNREFUSED'; throw e; } });
  eq(r.execution_state, 'FAILED', 'tcp closed port: execution_state FAILED');
  eq(r.error_code, 'ECONNREFUSED', 'tcp closed port: error_code ECONNREFUSED');
  assert(typeof r.latency_ms === 'number' && r.latency_ms >= 0, 'tcp closed port: latency_ms measured (attempt was made)');
  eq(r.value.connected, false, 'tcp closed port: value.connected false');
  eq(r.confidence, 'none', 'tcp closed port: confidence none on failure');
}
{
  // Timeout behaviour shape: an injected transport that never resolves
  // within the window rejects ETIMEDOUT — the probe reports TIMEOUT.
  // (The 5 s value itself is the S-1 platform shape, not measured here.)
  const hangingConnect = () => new Promise((_, reject) => {
    setTimeout(() => { const e = new Error('TCP connect timed out after 50 ms'); e.code = 'ETIMEDOUT'; reject(e); }, 50);
  });
  const r = await probeTcp({ host: '93.184.216.34', port: 443, timeoutMs: 50, connect: hangingConnect });
  eq(r.execution_state, 'TIMEOUT', 'tcp timeout shape: execution_state TIMEOUT');
  eq(r.error_code, 'TIMEOUT', 'tcp timeout shape: error_code TIMEOUT');
  eq(DEFAULT_TCP_TIMEOUT_MS, 5000, 'tcp default timeout is 5000 ms (S-1 closed-port shape)');
}
{
  const r = await probeTcp({ host: '93.184.216.34', port: 0, connect: nodeTcpConnect });
  eq(r.execution_state, 'BLOCKED', 'tcp invalid port: execution_state BLOCKED');
  eq(r.error_code, 'INVALID_PORT', 'tcp invalid port: error_code INVALID_PORT');
  eq(r.latency_ms, null, 'tcp invalid port: latency_ms null (no attempt was made)');
}

// ---------------------------------------------------------------------------
// 3. HTTP status check via localhost (real fetch, fixture validator)
// ---------------------------------------------------------------------------
{
  const r = await probeHttp({ url: `http://127.0.0.1:${httpPort}/ok`, validateTarget: fixtureValidate });
  eq(r.method, 'http', 'http success: method is http (the method actually used)');
  eq(r.execution_state, 'SUCCESS', 'http success: execution_state SUCCESS');
  eq(r.value.status, 200, 'http success: value.status 200');
  eq(r.value.ok, true, 'http success: value.ok true');
  assert(typeof r.latency_ms === 'number' && r.latency_ms >= 0, 'http success: latency_ms measured');
  assert(!('body' in r.value), 'http success: no response body stored (ssrf §4)');
}
{
  const r = await probeHttp({ url: `http://127.0.0.1:${httpPort}/missing`, validateTarget: fixtureValidate });
  eq(r.execution_state, 'FAILED', 'http 404: execution_state FAILED');
  eq(r.error_code, 'HTTP_404', 'http 404: error_code HTTP_404');
  eq(r.value.status, 404, 'http 404: value.status 404');
  assert(typeof r.latency_ms === 'number', 'http 404: latency_ms still measured on HTTP error');
}
{
  const r = await probeHttp({ url: `http://127.0.0.1:${httpPort}/redir`, validateTarget: fixtureValidate });
  eq(r.execution_state, 'SUCCESS', 'http redirect: follows to /ok, SUCCESS');
  eq(r.value.redirects, 1, 'http redirect: redirects counted (1)');
  eq(r.value.status, 200, 'http redirect: final status 200');
}

// ---------------------------------------------------------------------------
// 4. SSRF-blocked target rejected (real validator — no fetch happens)
// ---------------------------------------------------------------------------
{
  let fetchCalled = false;
  const neverFetch = async () => { fetchCalled = true; throw new Error('fetch must not run for a blocked target'); };
  const r = await probeHttp({ url: 'http://example.com:2375/v1.41/containers/json', fetchImpl: neverFetch, validateTarget: validateTargetAddress });
  eq(r.execution_state, 'BLOCKED', 'ssrf :2375: execution_state BLOCKED (port outside HTTP allowlist 80/443/8080/8443)');
  eq(r.error_code, 'SSRF_BLOCKED', 'ssrf :2375: error_code SSRF_BLOCKED');
  eq(r.latency_ms, null, 'ssrf :2375: latency_ms null (no attempt was made)');
  assert(!fetchCalled, 'ssrf :2375: fetch never called for a blocked target');
}
{
  const r = await probeHttp({ url: `http://127.0.0.1:${httpPort}/ok`, validateTarget: validateTargetAddress });
  eq(r.execution_state, 'BLOCKED', 'ssrf loopback: real validator blocks 127.0.0.1');
  eq(r.error_code, 'SSRF_BLOCKED', 'ssrf loopback: error_code SSRF_BLOCKED');
}
{
  // Redirect hop to a blocked destination stops the chain (ssrf §3).
  // Selective validator: allows the localhost fixture as the initial
  // target, blocks only the hop destination (127.0.0.1:1) — proving the
  // hop itself is re-validated, not just the initial URL.
  const hopBlockingValidate = async ({ address }) => {
    const u = new URL(address);
    if (u.hostname === '127.0.0.1' && u.port === '1') {
      return { ok: false, code: 'SSRF_BLOCKED', reason: 'address 127.0.0.1 is blocked (loopback 127.0.0.0/8)' };
    }
    return { ok: true };
  };
  const r = await probeHttp({ url: `http://127.0.0.1:${httpPort}/redir-blocked`, validateTarget: hopBlockingValidate });
  eq(r.execution_state, 'BLOCKED', 'ssrf redirect hop: chain to 127.0.0.1:1 blocked');
  eq(r.error_code, 'SSRF_BLOCKED', 'ssrf redirect hop: error_code SSRF_BLOCKED');
}

// ---------------------------------------------------------------------------
// 5. Per-check write accounting (file 08 §(h): cloud 9 at execution,
//    steady-state lifecycle 10 recorded alongside, not charged twice).
//    Direct execution: executeProbeJob takes {check, target} — NO job row.
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  await store.insert('monitoring_targets', { id: 'tgt_1', organization_id: ORG, name: 'local http', target_kind: 'website', address: 'http://127.0.0.1', port: httpPort });
  await store.insert('monitoring_checks', { id: 'chk_1', organization_id: ORG, project_id: null, target_id: 'tgt_1', name: 'local status', check_type: 'http_status', probe_source: 'cloud_probe', enabled: 1 });
  const check = await store.get('monitoring_checks', 'chk_1', ORG);
  const target = await store.get('monitoring_targets', 'tgt_1', ORG);
  const out = await executeProbeJob({ check, target, store, now: NOW, validateTarget: fixtureValidate });
  eq(out.ok, true, 'probe job: ok');
  eq(out.executed, true, 'probe job: executed');
  eq(out.writeAccounting.writeUnits, 9, 'probe job: charged writeUnits = cloud 9 at execution (file 08 §(h): 7 + 2)');
  eq(out.writeAccounting.writeUnits, CLOUD_CHECK_WRITE_UNITS, 'probe job: charged figure equals CLOUD_CHECK_WRITE_UNITS');
  eq(CLOUD_CHECK_WRITE_UNITS, 9, 'probe job: CLOUD_CHECK_WRITE_UNITS is 9');
  eq(out.writeAccounting.resultInsertWriteUnits, 7, 'probe job: result INSERT component is 7 (file 08 §(a))');
  eq(out.writeAccounting.scheduleUpdateWriteUnits, 2, 'probe job: schedule UPDATE component is 2 (file 08 §(d))');
  eq(out.writeAccounting.steadyStateWriteUnits, 10, 'probe job: steady-state lifecycle cost 10 recorded (9 + 1 DELETE at retention, file 08 §(h))');
  eq(CLOUD_CHECK_STEADY_STATE_WRITE_UNITS, 10, 'probe job: CLOUD_CHECK_STEADY_STATE_WRITE_UNITS is 10');
  eq(SCHEDULE_UPDATE_WRITE_UNITS, 2, 'probe job: SCHEDULE_UPDATE_WRITE_UNITS is 2');
  assert(!('historyWriteUnits' in out.writeAccounting), 'probe job: no history-11 component (corrected reading — no per-result usage charge)');
  assert(!('jobCompleteWriteUnits' in out.writeAccounting), 'probe job: no job-completion component (cloud path has no job lifecycle)');
  eq(await store.count('agent_jobs', { organization_id: ORG }), 0, 'probe job: NO job row created (direct cloud execution)');
  const results = await store.list('monitoring_results', { organization_id: ORG });
  eq(results.length, 1, 'probe job: exactly one result stored');
  eq(results[0].attempt_index, 0, 'probe job: attempt_index 0 (direct execution, no retry row — next tick is the retry)');
  eq(results[0].job_id, null, 'probe job: stored job_id null (no job row exists)');
  eq(results[0].method, 'http', 'probe job: stored method http');
  eq(results[0].execution_state, 'SUCCESS', 'probe job: stored execution_state SUCCESS');
  eq(await store.count('usage_metrics', { organization_id: ORG }), 0, 'probe job: NO usage-ledger row written per result (ledger is hourly aggregation, P4-T07 line 146)');
}

// ---------------------------------------------------------------------------
// 6. SSRF-blocked check: rejected, nothing probed, nothing stored, no job
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  await store.insert('monitoring_targets', { id: 'tgt_9', organization_id: ORG, name: 'docker', target_kind: 'http', address: 'example.com', port: 2375 });
  await store.insert('monitoring_checks', { id: 'chk_9', organization_id: ORG, project_id: null, target_id: 'tgt_9', name: 'docker api', check_type: 'http_status', probe_source: 'cloud_probe', enabled: 1 });
  const check = await store.get('monitoring_checks', 'chk_9', ORG);
  const target = await store.get('monitoring_targets', 'tgt_9', ORG);
  const out = await executeProbeJob({ check, target, store, now: NOW }); // real validator
  eq(out.executed, false, 'ssrf job: not executed');
  eq(out.reason, 'SSRF_BLOCKED', 'ssrf job: reason SSRF_BLOCKED');
  eq(await store.count('monitoring_results', { organization_id: ORG }), 0, 'ssrf job: no result stored');
  eq(await store.count('agent_jobs', { organization_id: ORG }), 0, 'ssrf job: no job row created for a rejected target');
}

// ---------------------------------------------------------------------------
// 7. executeDueCloudJobs end-to-end: due cloud schedule executes directly
//    (no job row); agent, disabled and SSRF-rejected schedules are skipped
//    without advancing; only the executed check advances its schedule.
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  await store.insert('monitoring_targets', { id: 'tgt_2', organization_id: ORG, name: 'local http', target_kind: 'website', address: 'http://127.0.0.1', port: httpPort });
  await store.insert('monitoring_checks', { id: 'chk_2', organization_id: ORG, project_id: null, target_id: 'tgt_2', name: 'local status', check_type: 'http_status', probe_source: 'cloud_probe', enabled: 1 });
  await store.insert('monitoring_schedules', { id: 'sch_2', organization_id: ORG, check_id: 'chk_2', interval_seconds: 300, enabled: 1, next_run_at: NOW - 1000, last_run_at: null, last_job_id: null, created_at: NOW, updated_at: NOW });
  // A disabled check's schedule must be disabled by the tick, not
  // advanced and not skipped forever (2026-12-18 lag self-heal).
  await store.insert('monitoring_checks', { id: 'chk_off', organization_id: ORG, project_id: null, target_id: 'tgt_2', name: 'off', check_type: 'http_status', probe_source: 'cloud_probe', enabled: 0 });
  await store.insert('monitoring_schedules', { id: 'sch_off', organization_id: ORG, check_id: 'chk_off', interval_seconds: 300, enabled: 1, next_run_at: NOW - 2000, last_run_at: null, last_job_id: null, created_at: NOW, updated_at: NOW });
  // An agent check's schedule belongs to the dispatcher tick — skipped
  // here with no job created and no advance.
  await store.insert('monitoring_checks', { id: 'chk_agent', organization_id: ORG, project_id: null, target_id: 'tgt_2', name: 'agent ping', check_type: 'icmp_ping', probe_source: 'local_agent', enabled: 1 });
  await store.insert('monitoring_schedules', { id: 'sch_agent', organization_id: ORG, check_id: 'chk_agent', interval_seconds: 300, enabled: 1, next_run_at: NOW - 3000, last_run_at: null, last_job_id: null, created_at: NOW, updated_at: NOW });
  // An SSRF-rejected target's schedule is skipped without advancing —
  // the run did not happen (Engine §4.2 step 5).
  await store.insert('monitoring_targets', { id: 'tgt_bad', organization_id: ORG, name: 'docker', target_kind: 'http', address: 'example.com', port: 2375 });
  await store.insert('monitoring_checks', { id: 'chk_bad', organization_id: ORG, project_id: null, target_id: 'tgt_bad', name: 'docker api', check_type: 'http_status', probe_source: 'cloud_probe', enabled: 1 });
  await store.insert('monitoring_schedules', { id: 'sch_bad', organization_id: ORG, check_id: 'chk_bad', interval_seconds: 300, enabled: 1, next_run_at: NOW - 4000, last_run_at: null, last_job_id: null, created_at: NOW, updated_at: NOW });

  // Selective validator for this tick: allows the localhost fixture,
  // blocks the docker-API target (example.com:2375) — so the SSRF
  // rejection is exercised without any live network call.
  const tickValidate = async ({ address }) => {
    if (String(address).includes('example.com')) {
      return { ok: false, code: 'SSRF_BLOCKED', reason: 'port 2375 is outside the HTTP allowlist 80/443/8080/8443' };
    }
    return { ok: true };
  };
  const tick = await executeDueCloudJobs({ store, now: NOW, budget: 10, orgId: ORG, validateTarget: tickValidate });
  eq(tick.executed, 1, 'due jobs: 1 cloud check executed directly');
  eq(tick.skipped, 1, 'due jobs: SSRF-rejected skipped (counted, not advanced); agent schedule outside window (2026-12-14 filter)');
  eq(tick.disabledSchedules, 1, 'due jobs: disabled-check schedule disabled by tick (2026-12-18 lag self-heal, was skip-forever)');
  eq(tick.dueRemaining, 0, 'due jobs: dueRemaining 0');
  eq(tick.totalWriteUnits, 9, 'due jobs: totalWriteUnits = 9 (1 executed check x cloud 9)');
  eq(tick.outcomes.length, 2, 'due jobs: 2 outcomes (executed + SSRF-rejected; skipped schedules carry no outcome)');
  eq(tick.outcomes.find((o) => o.checkId === 'chk_2').executed, true, 'due jobs: cloud outcome executed');
  eq(tick.outcomes.find((o) => o.checkId === 'chk_bad').reason, 'SSRF_BLOCKED', 'due jobs: rejected outcome carries SSRF_BLOCKED');
  assert(!('created' in tick), 'due jobs: no created field — the cloud tick creates no jobs');
  eq(await store.count('agent_jobs', { organization_id: ORG }), 0, 'due jobs: NO job rows created by the cloud tick');
  const sched = await store.get('monitoring_schedules', 'sch_2', ORG);
  eq(sched.next_run_at, NOW + 300 * 1000, 'due jobs: executed schedule next_run_at advanced by interval');
  eq(sched.last_run_at, NOW, 'due jobs: executed schedule last_run_at is the tick time');
  eq(sched.last_job_id, null, 'due jobs: executed schedule last_job_id untouched (no job row exists to link)');
  const schedOff = await store.get('monitoring_schedules', 'sch_off', ORG);
  eq(schedOff.next_run_at, NOW - 2000, 'due jobs: repaired (disabled) schedule next_run_at NOT advanced');
  eq(schedOff.enabled, 0, 'due jobs: disabled-check schedule enabled=0 after tick (2026-12-18)');
  const schedAgent = await store.get('monitoring_schedules', 'sch_agent', ORG);
  eq(schedAgent.next_run_at, NOW - 3000, 'due jobs: agent schedule next_run_at NOT advanced (dispatcher owns it)');
  const schedBad = await store.get('monitoring_schedules', 'sch_bad', ORG);
  eq(schedBad.next_run_at, NOW - 4000, 'due jobs: SSRF-rejected schedule next_run_at NOT advanced (run did not happen)');
  eq(await store.count('monitoring_results', { organization_id: ORG }), 1, 'due jobs: result stored');
  // Audit H-2 producer (pre-existing, not the 2026-12-18 lag fix): an
  // executed cloud check charges one daily rows_written usage row.
  eq(await store.count('usage_metrics', { organization_id: ORG }), 1, 'due jobs: 1 daily rows_written usage row charged for the executed check (audit H-2)');
}

// ---------------------------------------------------------------------------
// 8. Default transport loads in Node (no static Workers-only import)
// ---------------------------------------------------------------------------
{
  const mod = await import('../src/cloudProbe.mjs');
  assert(typeof mod.defaultTcpConnect === 'function', 'default transport: defaultTcpConnect exported (dynamic import, loads in Node)');
  const ok = await defaultTcpConnect('127.0.0.1', tcpPort, 2000);
  eq(ok, true, 'default transport: node:net fallback connects to localhost fixture');
}

// --- Cleanup ----------------------------------------------------------------
tcpServer.close();
httpServer.close();

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total.`);
if (failed > 0) {
  console.log(`Failures: ${failures.join('; ')}`);
  process.exit(1);
}
console.log('ALL TESTS PASSED');
