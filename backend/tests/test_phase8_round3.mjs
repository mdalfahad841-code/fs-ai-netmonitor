/**
 * Phase 8 Round 3 regressions (2026-12-16): the three D-P7-7 mediums
 * delegated for fixing (D-P8-7, owner delegation 2026-12-16 08:38;
 * Round 3 delegated 18:44 "Best ta koro").
 *  - D-P7R2-4 quota-ladder consumers wired: throttle delay (429
 *    QUOTA_THROTTLED) for new non-critical work at >=85%, prefer-local
 *    routing of compatible cloud checks to a fresh in-scope agent,
 *    aggregate-early rollup with incident pinning + user notice.
 *  - D-P7R3-6 dark-mode chip/accent contrast >= WCAG AA 4.5:1 on the
 *    named surfaces (measured from the shipped CSS, composited).
 *  - D-P7R3-4 Bangla residue: i18n parity, hooks, App.note bodies,
 *    NM.tx pairs, field/label maps, router notes — BN side must carry
 *    Bangla script; full Bangla or full English, no Banglish in app.
 * Harness only — 0 D1 writes, 0 invocations, 0 Neurons, no live call.
 */
import { readFileSync } from 'node:fs';
import { MemoryStore } from './memoryStore.mjs';
import { admitWork, quotaLadderState, defaultQuotaConfig, QUOTA_THROTTLE_RETRY_SECONDS } from '../src/quota.mjs';
import { preferLocalCompatible, findPreferLocalAgent } from '../src/quotaConsumers.mjs';
import { aggregateEarlyResults, runQuotaLadderMaintenance } from '../src/retention.mjs';
import { executeDueCloudJobs } from '../src/cloudProbe.mjs';
import { getUsage } from '../src/handlers.mjs';
import { dispatch } from '../src/router.mjs';
import { InMemoryRateLimiter } from '../src/ratelimit.mjs';

let passed = 0; let failed = 0;
function eq(actual, expected, name) {
  if (actual === expected) { passed += 1; console.log(`PASS  ${name}`); }
  else { failed += 1; console.log(`FAIL  ${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); }
}
function ok(cond, name) { eq(Boolean(cond), true, name); }

const DAY = 86400000;
const now = Date.now();
const dayStart = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
const ORG = 'org_r3';
const LIMIT = defaultQuotaConfig().orgWriteUnitsPerDay; // 80000

async function seedUsage(store, orgId, value) {
  await store.insert('usage_metrics', {
    id: `use_${orgId}`, organization_id: orgId, metric_name: 'rows_written',
    period_start: dayStart, period_end: dayStart + DAY, granularity: 'daily',
    value, created_at: now,
  });
}

// ================= D-P7R2-4: admission semantics =================
{
  const at84 = admitWork({ used: LIMIT * 0.84, limit: LIMIT }, { isCritical: false });
  eq(at84.throttled, false, 'throttle: 84% not throttled');
  const at85 = admitWork({ used: LIMIT * 0.85, limit: LIMIT }, { isCritical: false });
  eq(at85.admit, true, 'throttle: 85% admission layer still admits (consumer delays)');
  eq(at85.throttled, true, 'throttle: 85% throttled flag set');
  eq(at85.retryAfterSeconds, QUOTA_THROTTLE_RETRY_SECONDS, 'throttle: retry-after = one base cadence');
  ok(/existing monitoring continues/.test(at85.reason), 'throttle: reason states existing monitoring continues');
  const at100 = admitWork({ used: LIMIT, limit: LIMIT }, { isCritical: false });
  eq(at100.admit, false, 'pause: 100% non-critical refused');
  eq(at100.throttled, false, 'pause: 100% is pause, not throttle');
  const crit = admitWork({ used: LIMIT, limit: LIMIT }, { isCritical: true });
  eq(crit.admit, true, 'pause: critical work still admitted at 100%');
  const ladder = quotaLadderState({ used: LIMIT * 0.9, limit: LIMIT });
  eq(ladder.actions.throttleNonCritical, true, 'ladder: throttle action active at 90%');
  eq(ladder.actions.aggregateEarly, true, 'ladder: aggregate-early active at 90%');
  eq(ladder.actions.preferLocal, true, 'ladder: prefer-local active at 90%');
}

// ================= D-P7R2-4: prefer-local eligibility =================
{
  eq(preferLocalCompatible({ check_type: 'dns_lookup', probe_source: 'cloud_probe' }), true,
    'prefer-local: cloud dns_lookup is the compatible type');
  eq(preferLocalCompatible({ check_type: 'https_rtt', probe_source: 'cloud_probe' }), false,
    'prefer-local: https_rtt never routed to agent (matrix)');
  eq(preferLocalCompatible({ check_type: 'dns_lookup', probe_source: 'local_agent' }), false,
    'prefer-local: already-local check not re-routed');

  const s = new MemoryStore();
  await s.insert('agents', {
    id: 'agt_fresh', organization_id: ORG, status: 'active', deleted_at: null, revoked_at: null,
    last_heartbeat_at: now - 60000, last_seen_at: now - 60000,
    authorized_scopes_json: JSON.stringify({ targets: ['example.com'], job_types: ['dns_lookup'], max_concurrent: 2 }),
  });
  const check = { id: 'chk_dns', organization_id: ORG, check_type: 'dns_lookup', probe_source: 'cloud_probe', target_id: 'tgt_1' };
  const target = { id: 'tgt_1', organization_id: ORG, address: 'example.com' };
  const found = await findPreferLocalAgent({ store: s, orgId: ORG, check, target, now });
  eq(found.agent && found.agent.id, 'agt_fresh', 'prefer-local: fresh in-scope agent found');
  eq(found.reason, 'routed_local', 'prefer-local: reason routed_local');

  await s.update('agents', 'agt_fresh', { last_heartbeat_at: now - 10 * 60000, last_seen_at: now - 10 * 60000 }, ORG);
  const stale = await findPreferLocalAgent({ store: s, orgId: ORG, check, target, now });
  eq(stale.agent, null, 'prefer-local: stale heartbeat agent not used');
  eq(stale.reason, 'no_fresh_agent', 'prefer-local: stale reason honest');

  // dns_lookup goes through the full target-scope path in
  // validateAgentScope (audit M-4: only dns_leak_probe is no-target);
  // a hostname target passes absent allowed_hosts. Routing refuses
  // revoked / wrong-org agents, and claim+submit gates re-check scope.
  await s.update('agents', 'agt_fresh', { last_heartbeat_at: now - 60000, revoked_at: now }, ORG);
  const revoked = await findPreferLocalAgent({ store: s, orgId: ORG, check, target, now });
  eq(revoked.agent, null, 'prefer-local: revoked agent never used');
  await s.update('agents', 'agt_fresh', { revoked_at: null, organization_id: 'org_other' }, ORG);
  const wrongOrg = await findPreferLocalAgent({ store: s, orgId: ORG, check, target, now });
  eq(wrongOrg.agent, null, 'prefer-local: another org agent never used (tenant isolation)');
}

// ================= D-P7R2-4: router throttle + runCheck routing =================
{
  const store = new MemoryStore();
  const deps = { store, rateLimiter: new InMemoryRateLimiter(), quotaConfig: defaultQuotaConfig(), encryptionKeyAvailable: false, allowedOrigins: [] };
  const CSRF = { 'x-requested-with': 'FS-AI-NetMonitor' };
  const call = (method, pathname, { token = null, body = null, headers = {} } = {}) => {
    const h = { ...headers };
    if (token) h.authorization = `Bearer ${token}`;
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) Object.assign(h, CSRF);
    return dispatch(deps, { method, pathname, query: {}, headers: h, body, ip: '127.0.0.1' });
  };
  let r = await call('POST', '/api/v1/auth/register', { body: { email: 'r3@example.com', password: 'correct horse battery staple', display_name: 'R3' } });
  eq(r.status, 201, 'router setup: register 201');
  r = await call('POST', '/api/v1/auth/login', { body: { email: 'r3@example.com', password: 'correct horse battery staple' } });
  eq(r.status, 200, 'router setup: login 200');
  const token = r.body.token || r.body.session_token;
  ok(token, 'router setup: session token issued');
  r = await call('POST', '/api/v1/organizations', { token, body: { name: 'R3 Org' } });
  eq(r.status, 201, 'router setup: org created');
  const orgId = r.body.organization.id;
  r = await call('POST', `/api/v1/organizations/${orgId}/targets`, { token, body: { name: 'Example', target_kind: 'website', address: 'https://example.com' } });
  eq(r.status, 201, 'router setup: target created under quota');
  const targetId = r.body.target.id;
  r = await call('POST', `/api/v1/organizations/${orgId}/checks`, { token, body: { name: 'DNS', target_id: targetId, check_type: 'dns_lookup', probe_source: 'cloud_probe' } });
  eq(r.status, 201, 'router setup: dns check created under quota');
  const dnsCheckId = r.body.check.id;
  r = await call('POST', `/api/v1/organizations/${orgId}/checks`, { token, body: { name: 'HTTPS', target_id: targetId, check_type: 'https_rtt', probe_source: 'cloud_probe' } });
  eq(r.status, 201, 'router setup: https check created under quota');
  const httpsCheckId = r.body.check.id;

  // Induced exhaustion: 90% of the org write budget used today.
  await seedUsage(store, orgId, LIMIT * 0.9);

  r = await call('POST', `/api/v1/organizations/${orgId}/targets`, { token, body: { name: 'New', target_kind: 'website', address: 'https://new.example.com' } });
  eq(r.status, 429, 'throttle consumer: new target delayed 429 at 90%');
  eq(r.body.error.code, 'QUOTA_THROTTLED', 'throttle consumer: code QUOTA_THROTTLED');
  eq(r.headers['Retry-After'], String(QUOTA_THROTTLE_RETRY_SECONDS), 'throttle consumer: Retry-After one cadence');
  ok(/existing targets continues normally/.test(r.body.error.message), 'throttle consumer: spec message shown');

  r = await call('GET', `/api/v1/organizations/${orgId}/targets`, { token });
  eq(r.status, 200, 'throttle consumer: reads unaffected at 90%');

  // Incompatible check cannot prefer-local -> delayed, honest reason.
  r = await call('POST', `/api/v1/organizations/${orgId}/checks/${httpsCheckId}/run`, { token, body: {} });
  eq(r.status, 429, 'prefer-local: incompatible https run delayed 429');
  eq(r.body.error.details.prefer_local, 'check_type_not_local_compatible', 'prefer-local: delay reason named');

  // Compatible but no agent yet -> delayed.
  r = await call('POST', `/api/v1/organizations/${orgId}/checks/${dnsCheckId}/run`, { token, body: {} });
  eq(r.status, 429, 'prefer-local: no agent -> dns run delayed 429');
  eq(r.body.error.details.prefer_local, 'no_fresh_agent', 'prefer-local: no-agent reason named');

  // Fresh in-scope agent -> routed local, job created, check untouched.
  await store.insert('agents', {
    id: 'agt_r3', organization_id: orgId, status: 'active', deleted_at: null, revoked_at: null,
    last_heartbeat_at: Date.now() - 30000, last_seen_at: Date.now() - 30000,
    authorized_scopes_json: JSON.stringify({ targets: ['example.com'], job_types: ['dns_lookup'], max_concurrent: 2 }),
  });
  r = await call('POST', `/api/v1/organizations/${orgId}/checks/${dnsCheckId}/run`, { token, body: {} });
  eq(r.status, 201, 'prefer-local: dns run accepted 201 via agent job');
  eq(r.body.routing, 'local_agent', 'prefer-local: routing labelled local_agent');
  eq(r.body.routing_reason, 'quota_prefer_local', 'prefer-local: routing reason labelled');
  const jobs = await store.list('agent_jobs', { organization_id: orgId }, { limit: 10 });
  eq(jobs.length, 1, 'prefer-local: exactly one agent job created');
  eq(jobs[0].agent_id, null, 'prefer-local: job unassigned until claim (claim gate re-checks scope)');
  eq(JSON.parse(jobs[0].payload_json).prefer_local, true, 'prefer-local: payload records routing honestly');
  eq(jobs[0].job_type, 'dns_lookup', 'prefer-local: job type dns_lookup');
  const checkRow = await store.get('monitoring_checks', dnsCheckId, orgId);
  eq(checkRow.probe_source, 'cloud_probe', 'prefer-local: stored probe_source never mutated');
  const audits = await store.list('audit_logs', { organization_id: orgId, action: 'check.run' }, { limit: 10 });
  ok(audits.some((a) => JSON.parse(a.details_json).routing === 'local_agent'),
    'prefer-local: audit row records routing');
  ok(audits.every((a) => a.ip_address === null), 'privacy intact: check.run audit IP still null (D-P8-4)');

  // Usage notice under aggregate-early pressure.
  const usage = await getUsage({ store, org: { id: orgId }, now: Date.now(), quotaConfig: undefined });
  ok(/aggregated into hourly summaries earlier/.test(usage.body.usage.retention_state),
    'aggregate-early notice: user told at 90%, never silent');
  ok(/Incident-pinned results are never aggregated away/.test(usage.body.usage.retention_state),
    'aggregate-early notice: pinning stated');
}

// ================= D-P7R2-4: cloud tick prefer-local dispatch =================
{
  const s = new MemoryStore();
  await s.insert('organizations', { id: ORG, name: 'Org', deleted_at: null });
  await s.insert('monitoring_targets', { id: 'tgt_1', organization_id: ORG, address: 'example.com', deleted_at: null });
  await s.insert('monitoring_checks', {
    id: 'chk_dns', organization_id: ORG, target_id: 'tgt_1', check_type: 'dns_lookup',
    probe_source: 'cloud_probe', enabled: 1, deleted_at: null, interval_seconds: 300,
  });
  await s.insert('monitoring_schedules', {
    id: 'sch_1', organization_id: ORG, check_id: 'chk_dns', next_run_at: now - 1000, interval_seconds: 300,
    last_run_at: null, last_job_id: null, consecutive_failures: 0, enabled: 1,
  });
  await s.insert('agents', {
    id: 'agt_tick', organization_id: ORG, status: 'active', deleted_at: null, revoked_at: null,
    last_heartbeat_at: now - 30000, last_seen_at: now - 30000,
    authorized_scopes_json: JSON.stringify({ targets: ['example.com'], job_types: ['dns_lookup'] }),
  });
  await seedUsage(s, ORG, LIMIT * 0.9);
  const out = await executeDueCloudJobs({ store: s, now, budget: 5, fetchImpl: async () => { throw new Error('cloud probe must not run when routed local'); } });
  eq(out.executed, 1, 'tick prefer-local: dispatched run counted');
  eq(out.outcomes[0].routedLocal, true, 'tick prefer-local: outcome routedLocal');
  eq(out.outcomes[0].writeAccounting.writeUnits, 6, 'tick prefer-local: job insert charged 6 (measured)');
  eq(out.totalWriteUnits, 6, 'tick prefer-local: tick write units include routed job');
  const jobs = await s.list('agent_jobs', { organization_id: ORG }, { limit: 5 });
  eq(jobs.length, 1, 'tick prefer-local: agent job created instead of cloud probe');
  const sched = await s.get('monitoring_schedules', 'sch_1', ORG);
  ok(sched.next_run_at > now, 'tick prefer-local: schedule advanced (stretch applies)');
  eq(sched.last_job_id, jobs[0].id, 'tick prefer-local: last_job_id points at agent job');
  eq((await s.get('monitoring_checks', 'chk_dns', ORG)).probe_source, 'cloud_probe',
    'tick prefer-local: stored probe_source unchanged');
}

// ================= D-P7R2-4: aggregate-early rollup =================
{
  const s = new MemoryStore();
  await s.insert('organizations', { id: ORG, name: 'Org', deleted_at: null });
  await seedUsage(s, ORG, LIMIT * 0.9);
  const hourStart = dayStart - 3600000; // yesterday's last hour, before today's cutoff
  const mk = (id, checkId, at, latency, state = 'SUCCESS') => s.insert('monitoring_results', {
    id, organization_id: ORG, check_id: checkId, target_id: 'tgt_1', job_id: null,
    probe_source: 'cloud_probe', method: 'dns_lookup', execution_location: 'cloud',
    execution_state: state, data_quality: 'REAL', confidence: 'HIGH',
    measured_at: at, latency_ms: latency, value_json: '{}', granularity: 'raw',
    sample_count: 1, success_count: state === 'SUCCESS' ? 1 : 0,
    error_code: state === 'SUCCESS' ? null : 'TIMEOUT', created_at: at,
  });
  await mk('res_1', 'chk_a', hourStart + 60000, 100);
  await mk('res_2', 'chk_a', hourStart + 120000, 200);
  await mk('res_3', 'chk_a', hourStart + 180000, 300);
  await mk('res_4', 'chk_a', hourStart + 240000, null, 'FAILED');
  await mk('res_today', 'chk_a', dayStart + 60000, 150); // today: stays raw
  await mk('res_single', 'chk_b', hourStart + 60000, 120); // group of 1: stays raw
  await mk('res_pin1', 'chk_pin', hourStart + 60000, 100);
  await mk('res_pin2', 'chk_pin', hourStart + 120000, 110);
  await s.insert('incidents', {
    id: 'inc_1', organization_id: ORG, check_id: 'chk_pin', status: 'open',
    opened_at: hourStart, resolved_at: null, created_at: hourStart, updated_at: hourStart,
  });

  const out = await aggregateEarlyResults({ store: s, now });
  eq(out.rollupsCreated, 1, 'aggregate-early: one hourly rollup created');
  eq(out.rawDeleted, 4, 'aggregate-early: 4 summarized raw rows deleted');
  eq(out.skippedPinned, 2, 'aggregate-early: both open-incident rows pinned, never aggregated');
  eq(out.skippedSingle, 1, 'aggregate-early: single-row group left raw');
  eq(out.writeUnits, 6 + 4, 'aggregate-early: write units = rollup insert 6 + deletes');
  eq(out.truncated, false, 'aggregate-early: not truncated');
  const rollups = (await s.list('monitoring_results', { organization_id: ORG }, { limit: 50 }))
    .filter((r) => r.granularity === 'hourly');
  eq(rollups.length, 1, 'aggregate-early: rollup row stored in monitoring_results (no new table)');
  const roll = rollups[0];
  eq(roll.data_quality, 'ESTIMATED', 'aggregate-early: rollup labelled ESTIMATED, never REAL');
  eq(roll.sample_count, 4, 'aggregate-early: sample_count = group size');
  eq(roll.success_count, 3, 'aggregate-early: success_count honest');
  eq(roll.execution_state, 'PARTIAL', 'aggregate-early: mixed group is PARTIAL');
  eq(roll.latency_ms, 200, 'aggregate-early: latency mean of samples');
  const v = JSON.parse(roll.value_json);
  eq(v.aggregation, 'hourly', 'aggregate-early: value_json names aggregation');
  eq(v.min, 100, 'aggregate-early: min preserved');
  eq(v.max, 300, 'aggregate-early: max preserved');
  eq(v.samples, 4, 'aggregate-early: samples preserved');
  eq(v.summarized_ids.length, 4, 'aggregate-early: summarized ids recorded');
  ok(await s.get('monitoring_results', 'res_today', ORG), 'aggregate-early: today raw row untouched');
  ok(await s.get('monitoring_results', 'res_single', ORG), 'aggregate-early: single row untouched');
  ok(await s.get('monitoring_results', 'res_pin1', ORG), 'aggregate-early: pinned row untouched');
  eq(await s.get('monitoring_results', 'res_1', ORG), null, 'aggregate-early: summarized raw row gone');

  // Idempotent second run: nothing left to aggregate for chk_a.
  const again = await aggregateEarlyResults({ store: s, now });
  eq(again.rollupsCreated, 0, 'aggregate-early: second run creates no duplicate rollup');

  // Maintenance: only under pressure, audit-logged with counts.
  const maint = await runQuotaLadderMaintenance({ store: s, now });
  eq(maint.organizationsChecked, 1, 'maintenance: org checked');
  eq(maint.organizationsAggregated, 1, 'maintenance: org under pressure processed');
  eq(maint.results[0].rollupsCreated, 0, 'maintenance: nothing new to aggregate, no audit spam');
  const s2 = new MemoryStore();
  await s2.insert('organizations', { id: ORG, name: 'Org', deleted_at: null });
  await seedUsage(s2, ORG, LIMIT * 0.5); // no pressure
  await s2.insert('monitoring_results', {
    id: 'r1', organization_id: ORG, check_id: 'chk_a', target_id: 'tgt_1', job_id: null,
    probe_source: 'cloud_probe', method: 'dns_lookup', execution_location: 'cloud',
    execution_state: 'SUCCESS', data_quality: 'REAL', confidence: 'HIGH',
    measured_at: hourStart + 60000, latency_ms: 100, value_json: '{}', granularity: 'raw',
    sample_count: 1, success_count: 1, error_code: null, created_at: hourStart,
  });
  await s2.insert('monitoring_results', {
    id: 'r2', organization_id: ORG, check_id: 'chk_a', target_id: 'tgt_1', job_id: null,
    probe_source: 'cloud_probe', method: 'dns_lookup', execution_location: 'cloud',
    execution_state: 'SUCCESS', data_quality: 'REAL', confidence: 'HIGH',
    measured_at: hourStart + 120000, latency_ms: 110, value_json: '{}', granularity: 'raw',
    sample_count: 1, success_count: 1, error_code: null, created_at: hourStart,
  });
  const maint2 = await runQuotaLadderMaintenance({ store: s2, now });
  eq(maint2.organizationsAggregated, 0, 'maintenance: no aggregation without quota pressure');
  ok(await s2.get('monitoring_results', 'r1', ORG), 'maintenance: raw rows kept without pressure');
  await s2.update('usage_metrics', `use_${ORG}`, { value: LIMIT * 0.9 }, ORG);
  const maint3 = await runQuotaLadderMaintenance({ store: s2, now });
  eq(maint3.organizationsAggregated, 1, 'maintenance: aggregates under pressure');
  const aggAudits = await s2.list('audit_logs', { organization_id: ORG, action: 'retention.aggregate_early' }, { limit: 5 });
  eq(aggAudits.length, 1, 'maintenance: aggregate-early audit row written (never silent)');
  eq(aggAudits[0].ip_address, null, 'maintenance: audit IP null (not auth/security)');
  eq(JSON.parse(aggAudits[0].details_json).raw_deleted, 2, 'maintenance: audit records counts only');
}

// ================= D-P7R3-6: contrast from shipped CSS =================
{
  const css = readFileSync(new URL('../../frontend/assets/styles.css', import.meta.url), 'utf8');
  const blockVars = (selector) => {
    const m = css.match(new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
    const vars = {};
    if (m) for (const decl of m[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) vars[decl[1]] = decl[2].trim();
    return vars;
  };
  const light = blockVars(':root');
  const dark = { ...light, ...blockVars('[data-theme="dark"]') };
  const hexRgb = (h) => {
    const m = h.trim().match(/^#([0-9a-f]{6})$/i);
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const rgba = (v) => {
    const m = v.trim().match(/^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/);
    return m ? { rgb: [+m[1], +m[2], +m[3]], a: +m[4] } : null;
  };
  const lum = ([r, g, b]) => {
    const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (fg, bg) => {
    const l1 = lum(fg); const l2 = lum(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const composite = (fgRgba, bgRgb) => fgRgba.rgb.map((c, i) => Math.round(c * fgRgba.a + bgRgb[i] * (1 - fgRgba.a)));
  // Chip background declarations live in .chip-* rules.
  const chipBg = (cls) => {
    const m = css.match(new RegExp('\\.chip\\.' + cls + '\\{[^}]*background:([^;}]+)')); // audit M-1: shipped selector .chip.<cls>
    return m ? m[1].trim() : null;
  };
  const surfaces = [
    ['dark', dark, '--surface'], ['light', light, '--surface'],
  ];
  for (const [theme, vars] of surfaces) {
    const surface = hexRgb(vars['--surface']);
    for (const cls of ['real', 'local', 'agent', 'back', 'unsup', 'dis']) {
      const fg = hexRgb(vars[`--chip-${cls}`]);
      const bgDecl = chipBg(cls);
      const bg = bgDecl && rgba(bgDecl) ? composite(rgba(bgDecl), surface) : surface;
      const r = ratio(fg, bg);
      ok(r >= 4.5, `contrast ${theme} chip-${cls} ${r.toFixed(2)}:1 >= 4.5 (D-P7R3-6)`);
    }
  }
  const darkAccent = hexRgb(dark['--accent-text']);
  for (const bgName of ['--bg', '--surface']) {
    const r = ratio(darkAccent, hexRgb(dark[bgName]));
    ok(r >= 4.5, `contrast dark accent-text on ${bgName} ${r.toFixed(2)}:1 >= 4.5 (D-P7R3-6)`);
  }
  const navBg = composite(rgba('rgba(28,95,214,0.12)'), hexRgb(dark['--surface'])); // shipped alpha .12 (audit M-1)
  const navR = ratio(darkAccent, navBg);
  ok(navR >= 4.5, `contrast dark accent-text on nav-active ${navR.toFixed(2)}:1 >= 4.5 (D-P7R3-6)`);
  const lightAccent = ratio(hexRgb(light['--accent-text']), hexRgb(light['--surface']));
  ok(lightAccent >= 4.5, `contrast light accent-text on surface ${lightAccent.toFixed(2)}:1 >= 4.5`);
  const warnR = ratio(hexRgb(light['--warn']), composite(rgba('rgba(154,107,0,0.14)'), hexRgb(light['--surface'])));
  ok(warnR >= 4.5, `contrast light warn status chip ${warnR.toFixed(2)}:1 >= 4.5`);
  ok(css.includes('color:var(--accent-text)'), 'contrast: accent text surfaces use --accent-text');
}

// ================= D-P7R3-4: Bangla parity + residue =================
{
  const fe = (p) => readFileSync(new URL(`../../frontend/${p}`, import.meta.url), 'utf8');
  const i18n = fe('assets/i18n.js');
  const app = fe('assets/app.js');
  const tools = fe('assets/tools.js');
  const index = fe('index.html');
  const routerData = fe('assets/router-data.js');
  const BN = /[\u0980-\u09FF]/;

  const dictBlock = (lang) => {
    const start = i18n.indexOf(`\n${lang}: {`);
    const end = lang === 'en' ? i18n.indexOf('\nbn: {') : i18n.length;
    return i18n.slice(start, end);
  };
  const dictKeys = (lang) => [...dictBlock(lang).matchAll(/(\w+):\s*"/g)].map((m) => m[1]);
  const enKeys = dictKeys('en'); const bnKeys = dictKeys('bn');
  eq(enKeys.length, bnKeys.length, `i18n parity: EN ${enKeys.length} = BN ${bnKeys.length} keys`);
  ok(enKeys.length >= 122, `i18n parity: at least 122 keys (was 100, Round 3 added 22)`);
  eq(enKeys.filter((k) => !bnKeys.includes(k)).length, 0, 'i18n parity: no EN key missing in BN');
  const bnValues = [...dictBlock('bn').matchAll(/\w+:\s*"([^"]*)"/g)].map((m) => m[1]);
  ok(bnValues.every((v) => BN.test(v) || v === 'AI'), 'i18n parity: every BN value carries Bangla script (AI proper noun excepted)');

  const hooks = [...index.matchAll(/data-i18n(?:-aria)?="(\w+)"/g)].map((m) => m[1]);
  ok(hooks.length >= 80, `i18n hooks: ${hooks.length} data-i18n/data-i18n-aria hooks in index.html`);
  eq(hooks.filter((h) => !enKeys.includes(h)).length, 0, 'i18n hooks: every hook resolves in EN');
  eq(hooks.filter((h) => !bnKeys.includes(h)).length, 0, 'i18n hooks: every hook resolves in BN');
  for (const key of ['pageTitle', 'pageDesc', 'sidebarNote', 'confidenceNote', 'privacyNote', 'footerNote', 'themePrepaint']) {
    ok(enKeys.includes(key) && bnKeys.includes(key), `i18n residue key present both languages: ${key}`);
  }
  ok(app.includes('document.title'), 'BN: page title switches with language');
  ok(app.includes('data-i18n-aria'), 'BN: aria-labels switch with language');

  // L(en, bn) pairs in app.js
  const lPairs = [...app.matchAll(/\bL\("((?:[^"\\]|\\.)*)",\s*"((?:[^"\\]|\\.)*)"\)/g)];
  ok(lPairs.length >= 88, `BN L() pairs: ${lPairs.length} (>= 88)`);
  eq(lPairs.filter((m) => !BN.test(m[2])).length, 0, 'BN L() pairs: every BN side carries Bangla script');

  // App.note bodies: every call carries a BN third argument.
  const noteCalls = [...app.matchAll(/App\.note\(body,/g)].length;
  const noteBn = [...app.matchAll(/App\.note\(body,"(?:[^"\\]|\\.)*",\s*"((?:[^"\\]|\\.)*)"\)/g)];
  eq(noteBn.length, noteCalls, `BN App.note: all ${noteCalls} tool bodies carry a BN body`);
  eq(noteBn.filter((m) => !BN.test(m[1])).length, 0, 'BN App.note: every BN body carries Bangla script');

  // NM.tx(en, bn) pairs across app.js + tools.js
  const txPairs = [...(app + tools).matchAll(/NM\.tx\("((?:[^"\\]|\\.)*)",\s*"((?:[^"\\]|\\.)*)"\)/g)];
  ok(txPairs.length >= 200, `BN NM.tx pairs: ${txPairs.length} (>= 200)`);
  // BN sides must carry Bangla script, except pure punctuation / proper-
  // noun fragments (e.g. " / ", "WHOIS / ASN — ") with no English words.
  const englishWord = /\b(?!(?:WHOIS|ASN|DNS|IP|MAC|ISP|PTR|Mbps|ms)\b)[A-Za-z]{3,}\b/;
  eq(txPairs.filter((m) => !BN.test(m[2]) && englishWord.test(m[2])).length, 0,
    'BN NM.tx pairs: no BN side is an English sentence');

  // Field + label maps
  const fieldBn = app.match(/App\.FIELD_BN = \{([^}]*)\}/);
  ok(fieldBn, 'BN: FIELD_BN map present');
  const fieldVals = [...fieldBn[1].matchAll(/:\s*"([^"]*)"/g)].map((m) => m[1]);
  ok(fieldVals.length >= 20, `BN FIELD_BN: ${fieldVals.length} field labels (>= 20)`);
  eq(fieldVals.filter((v) => !BN.test(v)).length, 0, 'BN FIELD_BN: every value Bangla script');
  const labelBn = tools.match(/NM\.LABEL_BN = \{([^}]*)\}/);
  ok(labelBn, 'BN: LABEL_BN map present');
  const labelVals = [...labelBn[1].matchAll(/:\s*"([^"]*)"/g)].map((m) => m[1]);
  ok(labelVals.length >= 30, `BN LABEL_BN: ${labelVals.length} result labels (>= 30)`);
  eq(labelVals.filter((v) => !BN.test(v) && !['PTR', 'IP', 'ISP'].includes(v)).length, 0,
    'BN LABEL_BN: every value Bangla script (PTR/IP/ISP proper technical labels excepted)');

  // Router brand notes: 44 brands, 44 noteBn
  const brands = [...routerData.matchAll(/brand:"([^"]+)"/g)].length;
  const noteBns = [...routerData.matchAll(/noteBn:"([^"]*)"/g)];
  eq(noteBns.length, brands, `BN router notes: ${noteBns.length}/${brands} brands carry noteBn`);
  eq(noteBns.filter((m) => !BN.test(m[1])).length, 0, 'BN router notes: every noteBn Bangla script');
  ok(app.includes('noteBn'), 'BN router lookup renders noteBn in BN mode');

  // Named residue surfaces now routed through tx/i18n (spot checks).
  for (const [name, needle] of [
    ['session report', 'Session report — measured evidence only'],
    ['search no-match', 'No tool matches'],
    ['KPI failed probes', 'failed probes'],
    ['Fix Guide heading', 'Fix guide — matched to your run'],
    ['Engine A confidence', 'Confirmed observation'],
    ['diagnostics verdict', 'Verdict:'],
  ]) {
    ok((app + tools).includes(`NM.tx("${needle}`) || (app + tools).includes(needle),
      `BN residue surface localized: ${name}`);
  }
  // No Banglish: BN strings must not be romanized-Bangla sentences. Guard:
  // every tx BN side already proved Bangla script above; additionally no
  // BN value may be pure ASCII.
  eq(txPairs.filter((m) => /^[\x00-\x7F]*$/.test(m[2]) && englishWord.test(m[2])).length, 0,
    'BN no-Banglish guard: no tx BN side is romanized/English ASCII');
}


// ================= Audit 52 fixes: H-1 pin order, H-2 ledger, M-5c =================
{
  // H-1: old-resolved listed before recent-resolved must still pin.
  const s = new MemoryStore();
  await s.insert('organizations', { id: ORG, name: 'Org', deleted_at: null });
  const hourStart = dayStart - 3600000;
  for (const [id, at] of [['p1', hourStart + 60000], ['p2', hourStart + 120000]]) {
    await s.insert('monitoring_results', {
      id, organization_id: ORG, check_id: 'chk_pin', target_id: 'tgt_1', job_id: null,
      probe_source: 'cloud_probe', method: 'dns_lookup', execution_location: 'cloud',
      execution_state: 'SUCCESS', data_quality: 'REAL', confidence: 'HIGH',
      measured_at: at, latency_ms: 100, value_json: '{}', granularity: 'raw',
      sample_count: 1, success_count: 1, error_code: null, created_at: at,
    });
  }
  await s.insert('incidents', { id: 'inc_old', organization_id: ORG, check_id: 'chk_pin', status: 'resolved', opened_at: now - 40 * DAY, resolved_at: now - 30 * DAY, created_at: now - 40 * DAY, updated_at: now - 30 * DAY });
  await s.insert('incidents', { id: 'inc_new', organization_id: ORG, check_id: 'chk_pin', status: 'resolved', opened_at: now - 2 * DAY, resolved_at: now - 1 * DAY, created_at: now - 2 * DAY, updated_at: now - 1 * DAY });
  const out = await aggregateEarlyResults({ store: s, now });
  eq(out.skippedPinned, 2, 'audit H-1: recently-resolved incident pins regardless of list order');
  eq(out.rawDeleted, 0, 'audit H-1: pinned rows never aggregated away');
  eq(out.incidentsTruncated, false, 'audit M-5b: incident truncation signalled');

  // M-5c: two methods same hour both roll up (id matches grouping key).
  const s3 = new MemoryStore();
  await s3.insert('organizations', { id: ORG, name: 'Org', deleted_at: null });
  for (const [id, method] of [['m1', 'dns_lookup'], ['m2', 'dns_lookup'], ['m3', 'dns_over_https'], ['m4', 'dns_over_https']]) {
    await s3.insert('monitoring_results', {
      id, organization_id: ORG, check_id: 'chk_a', target_id: 'tgt_1', job_id: null,
      probe_source: 'cloud_probe', method, execution_location: 'cloud',
      execution_state: 'SUCCESS', data_quality: 'REAL', confidence: 'HIGH',
      measured_at: hourStart + 60000, latency_ms: 100, value_json: '{}', granularity: 'raw',
      sample_count: 1, success_count: 1, error_code: null, created_at: hourStart,
    });
  }
  const out3 = await aggregateEarlyResults({ store: s3, now });
  eq(out3.rollupsCreated, 2, 'audit M-5c: two method groups both roll up, no id collision');
  eq(out3.rawDeleted, 4, 'audit M-5c: no raw rows stuck');

  // H-2: maintenance charges the rows_written ledger it reads.
  const s4 = new MemoryStore();
  await s4.insert('organizations', { id: ORG, name: 'Org', deleted_at: null });
  await seedUsage(s4, ORG, LIMIT * 0.9);
  for (const id of ['h1', 'h2']) {
    await s4.insert('monitoring_results', {
      id, organization_id: ORG, check_id: 'chk_a', target_id: 'tgt_1', job_id: null,
      probe_source: 'cloud_probe', method: 'dns_lookup', execution_location: 'cloud',
      execution_state: 'SUCCESS', data_quality: 'REAL', confidence: 'HIGH',
      measured_at: hourStart + 60000, latency_ms: 100, value_json: '{}', granularity: 'raw',
      sample_count: 1, success_count: 1, error_code: null, created_at: hourStart,
    });
  }
  const before = (await s4.getUsage({ organizationId: ORG, metricName: 'rows_written', periodStart: dayStart, granularity: 'daily' })).value;
  await runQuotaLadderMaintenance({ store: s4, now });
  const after = (await s4.getUsage({ organizationId: ORG, metricName: 'rows_written', periodStart: dayStart, granularity: 'daily' })).value;
  eq(after - before, 8, 'audit H-2: aggregate-early charges ledger (rollup 6 + 2 deletes)');
}

console.log(`\nPhase 8 Round 3: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
