#!/usr/bin/env node
/**
 * FS AI NetMonitor — Round 2 incident correlation tests (Phase 5).
 * Phase 5 engine build, Round 2 (2026-12-09). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call, no real D1/Worker. MemoryStore only.
 *
 * Exercises incidents.mjs (evaluateResult + the pure decision helpers
 * shouldOpenIncident / shouldResolveIncident / countConsecutiveFailures).
 * Results are stored through history.mjs storeResult first, exactly as
 * the probe path does. Every assertion prints PASS/FAIL; the process
 * exits non-zero on any failure.
 *
 * Rule under test (P4-T17 §7.2 step 1 + §3.1): the engine confirms the
 * breach on 2 consecutive failures and creates/updates the incident +
 * alert (dedup + cooldown applied). Dedup: one open incident per check,
 * never a second. Re-fire while the alert is open updates dedup_count
 * and advances last_fired_at only after the cooldown expires (P4-T17 §2).
 */
import { MemoryStore } from './memoryStore.mjs';
import { storeResult } from '../src/history.mjs';
import {
  evaluateResult, shouldOpenIncident, shouldResolveIncident,
  countConsecutiveFailures, FAILURE_THRESHOLD,
} from '../src/incidents.mjs';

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

async function seedOrg(store) {
  await store.insert('monitoring_targets', { id: 'tgt_1', organization_id: ORG, name: 'example', target_kind: 'website', address: 'https://example.com', port: 443 });
  await store.insert('monitoring_checks', { id: 'chk_1', organization_id: ORG, project_id: null, target_id: 'tgt_1', name: 'example status', check_type: 'http_status', probe_source: 'cloud_probe', enabled: 1 });
}

function resultRow(overrides = {}) {
  const failed = overrides.execution_state && overrides.execution_state !== 'SUCCESS';
  return {
    target_id: 'tgt_1',
    check_id: 'chk_1',
    project_id: null,
    agent_id: null,
    job_id: 'job_1',
    probe_source: 'cloud_probe',
    execution_location: 'cloud_probe',
    method: 'https',
    measured_at: NOW,
    data_quality: 'MEASURED',
    execution_state: 'SUCCESS',
    confidence: failed ? 'none' : 'low',
    error_code: failed ? 'HTTP_500' : null,
    error_message: failed ? 'HTTP status 500' : null,
    latency_ms: 42,
    value: { status: failed ? 500 : 200, ok: !failed },
    sample_count: 1,
    success_count: failed ? 0 : 1,
    granularity: 'raw',
    ...overrides,
  };
}

async function storeAndEvaluate(store, row, now) {
  const stored = await storeResult({ store, orgId: ORG, result: row, now });
  if (!stored.ok) throw new Error(`storeResult failed in test: ${stored.errors.join('; ')}`);
  return evaluateResult({ store, orgId: ORG, checkId: 'chk_1', targetId: 'tgt_1', result: stored.result, now });
}

// ---------------------------------------------------------------------------
// 1. Pure decision helpers
// ---------------------------------------------------------------------------
{
  eq(FAILURE_THRESHOLD, 2, 'helpers: FAILURE_THRESHOLD is 2 (P4-T17 §7.2)');
  eq(shouldOpenIncident(0), false, 'helpers: 0 failures -> no incident');
  eq(shouldOpenIncident(1), false, 'helpers: 1 failure -> no incident');
  eq(shouldOpenIncident(2), true, 'helpers: 2 consecutive failures -> open incident');
  eq(shouldOpenIncident(3), true, 'helpers: 3 consecutive failures -> open incident');
  eq(shouldOpenIncident(2, { threshold: 3 }), false, 'helpers: threshold is configurable (3 not reached at 2)');
  eq(shouldResolveIncident({ execution_state: 'SUCCESS' }), true, 'helpers: SUCCESS resolves');
  eq(shouldResolveIncident({ execution_state: 'FAILED' }), false, 'helpers: FAILED does not resolve');
  eq(shouldResolveIncident({ execution_state: 'TIMEOUT' }), false, 'helpers: TIMEOUT does not resolve');
  eq(countConsecutiveFailures([]), 0, 'helpers: no results -> 0');
  eq(countConsecutiveFailures([
    { measured_at: 300, execution_state: 'FAILED' },
    { measured_at: 200, execution_state: 'FAILED' },
    { measured_at: 100, execution_state: 'SUCCESS' },
  ]), 2, 'helpers: stops counting at the first SUCCESS (newest first)');
  eq(countConsecutiveFailures([
    { measured_at: 300, execution_state: 'SUCCESS' },
    { measured_at: 200, execution_state: 'FAILED' },
  ]), 0, 'helpers: newest result SUCCESS -> 0');
}

// ---------------------------------------------------------------------------
// 2. 1 failure -> no incident; 2nd consecutive failure -> incident + alert
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  await seedOrg(store);
  const first = await storeAndEvaluate(store, resultRow({ execution_state: 'FAILED', measured_at: NOW }), NOW);
  eq(first.action, 'none', '1 failure: no incident');
  eq(first.consecutiveFailures, 1, '1 failure: consecutiveFailures 1');
  eq(await store.count('incidents', { organization_id: ORG }), 0, '1 failure: no incident row');
  eq(await store.count('alerts', { organization_id: ORG }), 0, '1 failure: no alert row');

  const second = await storeAndEvaluate(store, resultRow({ execution_state: 'FAILED', measured_at: NOW + 1000 }), NOW + 1000);
  eq(second.action, 'incident-opened', '2nd failure: incident opened');
  eq(second.consecutiveFailures, 2, '2nd failure: consecutiveFailures 2');
  assert(second.incidentId, '2nd failure: incidentId returned');
  assert(second.alertId, '2nd failure: alertId returned');
  const incident = await store.get('incidents', second.incidentId, ORG);
  eq(incident.status, 'open', '2nd failure: incident status open');
  eq(incident.failure_count, 2, '2nd failure: incident failure_count 2');
  eq(incident.severity, 'critical', '2nd failure: severity critical (no rule — [DELEGATED] default)');
  const evidence = JSON.parse(incident.evidence_json);
  eq(evidence.length, 2, '2nd failure: evidence_json materialised from the failing results (2 entries)');
  eq(evidence[0].error_code, 'HTTP_500', '2nd failure: evidence carries the error code');
  const timeline = JSON.parse(incident.timeline_json);
  eq(timeline.length, 1, '2nd failure: timeline started (1 entry)');
  eq(timeline[0].state, 'opened', '2nd failure: timeline entry state opened');
  const alert = await store.get('alerts', second.alertId, ORG);
  eq(alert.status, 'firing', '2nd failure: alert firing');
  eq(alert.dedup_key, 'target_down:default:chk_1', '2nd failure: alert dedup_key target_down:default:chk_1');
  eq(alert.dedup_count, 1, '2nd failure: alert dedup_count 1');
  eq(alert.incident_id, second.incidentId, '2nd failure: alert linked to the incident');
  assert(alert.evidence_json, '2nd failure: alert carries evidence_json');
}

// ---------------------------------------------------------------------------
// 3. 3rd failure -> same incident updated (no duplicate); cooldown respected
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  await seedOrg(store);
  // Alert rule with a 300 s cooldown and warning severity.
  await store.insert('alert_rules', { id: 'rul_1', organization_id: ORG, target_id: 'tgt_1', check_id: 'chk_1', alert_type: 'target_down', threshold_json: '{}', severity: 'warning', cooldown_seconds: 300, enabled: 1, notify_channel_ids_json: '[]', created_by_user_id: null, created_at: NOW, updated_at: NOW });
  await storeAndEvaluate(store, resultRow({ execution_state: 'FAILED', measured_at: NOW }), NOW);
  const second = await storeAndEvaluate(store, resultRow({ execution_state: 'FAILED', measured_at: NOW + 1000 }), NOW + 1000);
  eq(second.incidentId, (await store.list('incidents', { organization_id: ORG }))[0].id, 'setup: incident exists after 2nd failure');
  const alertBefore = await store.get('alerts', second.alertId, ORG);
  eq(alertBefore.severity, 'warning', 'rule severity: alert uses the matching rule severity (warning)');

  // 3rd failure 60 s later: inside the 300 s cooldown.
  const third = await storeAndEvaluate(store, resultRow({ execution_state: 'FAILED', measured_at: NOW + 61000 }), NOW + 61000);
  eq(third.action, 'incident-updated', '3rd failure: same incident updated (no duplicate)');
  eq(third.incidentId, second.incidentId, '3rd failure: same incident id');
  eq(third.alertId, second.alertId, '3rd failure: same alert id');
  eq(third.cooldownElapsed, false, '3rd failure: cooldown NOT elapsed (60 s < 300 s)');
  eq(await store.count('incidents', { organization_id: ORG, status: 'open' }), 1, '3rd failure: still exactly one open incident');
  const incident = await store.get('incidents', second.incidentId, ORG);
  eq(incident.failure_count, 3, '3rd failure: incident failure_count 3');
  eq(JSON.parse(incident.evidence_json).length, 3, '3rd failure: evidence appended (3 entries)');
  const alert = await store.get('alerts', second.alertId, ORG);
  eq(alert.dedup_count, 2, '3rd failure: alert dedup_count incremented to 2');
  eq(alert.last_fired_at, alertBefore.last_fired_at, '3rd failure: last_fired_at NOT advanced inside cooldown');

  // 4th failure 400 s after the alert fired: cooldown elapsed.
  const fourth = await storeAndEvaluate(store, resultRow({ execution_state: 'FAILED', measured_at: NOW + 401000 }), NOW + 401000);
  eq(fourth.action, 'incident-updated', '4th failure: incident updated again');
  eq(fourth.cooldownElapsed, true, '4th failure: cooldown elapsed (400 s > 300 s)');
  const alertAfter = await store.get('alerts', second.alertId, ORG);
  eq(alertAfter.dedup_count, 3, '4th failure: alert dedup_count 3');
  eq(alertAfter.last_fired_at, NOW + 401000, '4th failure: last_fired_at advanced after cooldown');
}

// ---------------------------------------------------------------------------
// 4. Passing result -> incident + alert resolved
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  await seedOrg(store);
  await storeAndEvaluate(store, resultRow({ execution_state: 'FAILED', measured_at: NOW }), NOW);
  await storeAndEvaluate(store, resultRow({ execution_state: 'FAILED', measured_at: NOW + 1000 }), NOW + 1000);
  const firstPass = await storeAndEvaluate(store, resultRow({ execution_state: 'SUCCESS', measured_at: NOW + 2000 }), NOW + 2000);
  eq(firstPass.action, 'none', 'first passing result: not yet resolved (2-success recovery)');
  const resolved = await storeAndEvaluate(store, resultRow({ execution_state: 'SUCCESS', measured_at: NOW + 3000 }), NOW + 3000);
  eq(resolved.action, 'resolved', 'passing result: incident resolved');
  const incident = await store.get('incidents', resolved.incidentId, ORG);
  eq(incident.status, 'resolved', 'passing result: incident status resolved');
  eq(incident.resolved_at, NOW + 3000, 'passing result: resolved_at set');
  const timeline = JSON.parse(incident.timeline_json);
  eq(timeline[timeline.length - 1].state, 'resolved', 'passing result: timeline appended with resolved');
  const alerts = await store.list('alerts', { organization_id: ORG });
  eq(alerts.length, 1, 'passing result: still one alert row');
  eq(alerts[0].status, 'resolved', 'passing result: alert resolved');
  eq(alerts[0].resolved_at, NOW + 3000, 'passing result: alert resolved_at set');
  eq(resolved.resolvedAlerts, 1, 'passing result: resolvedAlerts 1');
}
{
  // Passing result with no open incident: nothing to resolve.
  const store = new MemoryStore();
  await seedOrg(store);
  const out = await storeAndEvaluate(store, resultRow({ execution_state: 'SUCCESS', measured_at: NOW }), NOW);
  eq(out.action, 'none', 'passing result, no open incident: action none');
  eq(await store.count('incidents', { organization_id: ORG }), 0, 'passing result, no open incident: no incident created');
}

// ---------------------------------------------------------------------------
// 5. Interleaved success resets the consecutive count
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  await seedOrg(store);
  await storeAndEvaluate(store, resultRow({ execution_state: 'FAILED', measured_at: NOW }), NOW);
  await storeAndEvaluate(store, resultRow({ execution_state: 'SUCCESS', measured_at: NOW + 1000 }), NOW + 1000);
  const third = await storeAndEvaluate(store, resultRow({ execution_state: 'FAILED', measured_at: NOW + 2000 }), NOW + 2000);
  eq(third.action, 'none', 'fail-success-fail: no incident (count reset by the passing result)');
  eq(third.consecutiveFailures, 1, 'fail-success-fail: consecutiveFailures 1');
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total.`);
if (failed > 0) {
  console.log(`Failures: ${failures.join('; ')}`);
  process.exit(1);
}
console.log('ALL TESTS PASSED');
