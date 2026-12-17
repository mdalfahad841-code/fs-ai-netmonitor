#!/usr/bin/env node
/**
 * FS AI NetMonitor — Phase 6 Round 3 tests (2026-12-11).
 * Engine A + Engine B + evidence model (6.4/6.5/6.6; D-P6-1 (a), D-P6-6 (a)).
 * Local harness only: MemoryStore + injected fake model adapters.
 * $0, 0 D1 writes, 0 Worker invocations, 0 Neurons, NO live Workers AI call.
 */
import { MemoryStore } from './memoryStore.mjs';
import { dispatch, ROUTES, ROUTE_COUNT } from '../src/router.mjs';
import { InMemoryRateLimiter } from '../src/ratelimit.mjs';
import { TABLES } from '../src/store.mjs';
import {
  analyzeLatency, actualVsPredicted, buildAlertSummaryPacket, buildIncidentPacket,
  buildLatencyPacket, buildQuestionPacket, classifyQuestion, renderAiAnswerHtml,
  renderEngineA, shouldAutoTrigger, summarizeAlerts, toBanglaDigits, trendAnalysis,
  validateEvidencePacket, BASELINE_POLICY, CONFIDENCE_BN,
} from '../src/engineA.mjs';
import {
  buildAiReference, chooseEngineBModel, createWorkersAiAdapter, engineBQuotaState,
  runEngineB, validateEngineBOutput, ENGINE_B_MODELS, ENGINE_B_POLICY, AI_PRIVACY_POLICY,
} from '../src/aiStorage.mjs';

let passed = 0; let failed = 0; const failures = [];
function assert(c, label, extra = '') {
  if (c) { passed += 1; console.log(`PASS  ${label}`); }
  else { failed += 1; failures.push(label); console.log(`FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
}
function eq(a, b, label) { assert(a === b, label, `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }

const HOUR = 60 * 60 * 1000;
const NOW = Date.now();

function latencyRows({ orgId = 'org1', targetId = 'tgt1', method = 'icmp', baselineMs = 38, currentMs = 162, baselineCount = 20, currentCount = 5 } = {}) {
  const rows = [];
  const currentStart = NOW - currentCount * HOUR;
  for (let i = 0; i < baselineCount; i += 1) {
    rows.push({
      id: `res_b${i}`, organization_id: orgId, target_id: targetId, check_id: 'chk1',
      probe_source: 'local_agent', execution_location: 'local_agent', method,
      measured_at: currentStart - (baselineCount - i) * 2 * HOUR,
      latency_ms: baselineMs, data_quality: 'MEASURED', execution_state: 'SUCCESS',
      error_code: null, error_message: null,
    });
  }
  for (let i = 0; i < currentCount; i += 1) {
    rows.push({
      id: `res_c${i}`, organization_id: orgId, target_id: targetId, check_id: 'chk1',
      probe_source: 'local_agent', execution_location: 'local_agent', method,
      measured_at: currentStart + i * HOUR,
      latency_ms: currentMs, data_quality: 'MEASURED', execution_state: 'SUCCESS',
      error_code: null, error_message: null,
    });
  }
  return rows;
}

function freshDeps(store, extra = {}) {
  return { store, rateLimiter: new InMemoryRateLimiter(), allowedOrigins: [], ...extra };
}
async function call(deps, method, pathname, { token = null, body = null, query = {} } = {}) {
  const h = { 'x-requested-with': 'FS-AI-NetMonitor' };
  if (token) h.authorization = `Bearer ${token}`;
  return dispatch(deps, { method, pathname, query, headers: h, body, ip: '203.0.113.12' });
}
async function setupUser(store, email, orgName = 'Org Round3') {
  const deps = freshDeps(store);
  await call(deps, 'POST', '/api/v1/auth/register', { body: { email, password: 'correct horse battery', display_name: 'R3 User' } });
  let r = await call(deps, 'POST', '/api/v1/auth/login', { body: { email, password: 'correct horse battery' } });
  const token = r.body.token;
  r = await call(deps, 'POST', '/api/v1/organizations', { token, body: { name: orgName } });
  const users = await store.list('users', { email }, { limit: 5 });
  return { token, orgId: r.body.organization.id, userId: users[0].id };
}
async function seedTargetWithLatency(store, orgId, opts = {}) {
  const targetId = opts.targetId || 'tgt1';
  await store.insert('monitoring_targets', {
    id: targetId, organization_id: orgId, name: opts.name || 'Example target',
    address: 'example.com', target_kind: 'host', created_at: NOW - 72 * HOUR, updated_at: NOW,
  });
  for (const row of latencyRows({ orgId, targetId, ...opts })) await store.insert('monitoring_results', row);
  return targetId;
}
function goodFake(calls) {
  return async ({ model, packet, language }) => {
    calls.push({ model, language });
    if (language === 'bn') {
      return { text: `বর্তমান median latency ${toBanglaDigits(packet.current_median)} ms। Baseline median ${toBanglaDigits(packet.baseline.median_ms)} ms। Confidence: ${CONFIDENCE_BN[packet.confidence]}। সম্ভাব্য কারণ: ISP congestion।` };
    }
    return { text: `Current median latency is ${packet.current_median} ms. Baseline median is ${packet.baseline.median_ms} ms. Confidence: ${packet.confidence}. Candidate cause: ISP congestion.` };
  };
}
async function seedInvocations(store, { userId, orgId, modelId, count, neuronsEach = 5.82 }) {
  for (let i = 0; i < count; i += 1) {
    await store.insert('audit_logs', {
      id: `aud_seed_${modelId}_${userId}_${i}_${Math.random().toString(36).slice(2, 8)}`,
      organization_id: orgId, user_id: userId, agent_id: null, actor_type: 'user',
      action: 'ai.engine_b_invocation', resource_type: 'ai_explanation', resource_id: 'aix_seed',
      details_json: JSON.stringify({ model_identity: modelId, neurons_charged: neuronsEach, state: 'available' }),
      ip_address: null, created_at: NOW,
    });
  }
}

// 1. Routes + picks + storage form
{
  eq(ROUTE_COUNT, 99, 'routes: 99 after Round 3 (94 + 5 AI)');
  eq(ROUTES.filter((r) => r.path.startsWith('/api/v1/ai/')).length, 5, 'routes: exactly five AI routes');
  eq(TABLES.length, 18, 'storage: still 18 tables, no 19th (D-P6-6 (a))');
  eq(AI_PRIVACY_POLICY.storageTable, 'user_preferences', 'storage: evidence JSON in existing user_preferences');
  eq(ENGINE_B_MODELS.primary.dailyAllowancePerUser, 10, 'D-P6-1: Granite allowance 10/day');
  eq(ENGINE_B_MODELS.fallback.dailyAllowancePerUser, 5, 'D-P6-1: 8B allowance 5/day');
  assert(!JSON.stringify(ENGINE_B_MODELS).toLowerCase().includes('glm'), 'D-P6-1: GLM never used');
  eq(createWorkersAiAdapter({ AI: { run: async () => ({}) } }), null, 'live adapter inert without explicit live flag (Round 3: 0 live calls)');
  eq(createWorkersAiAdapter(null, { live: true }), null, 'live adapter inert without env.AI');
}

// 2. Engine A baseline honesty + anomaly + auto-trigger
{
  const rows = latencyRows();
  const analysis = analyzeLatency({ results: rows, targetId: 'tgt1', now: NOW });
  eq(analysis.enoughBaseline, true, 'baseline: 20 samples over >=24h is sufficient');
  eq(analysis.enoughCurrent, true, 'baseline: 5 current samples is sufficient');
  eq(analysis.baseline.median_ms, 38, 'baseline: median from stored rows');
  eq(analysis.currentMedian, 162, 'baseline: current median from stored rows');
  eq(analysis.anomaly, true, 'anomaly: disclosed method flags 162 vs 38 baseline');
  assert(analysis.method.includes('IQR'), 'anomaly: method disclosed in packet');
  const thin = analyzeLatency({ results: latencyRows({ baselineCount: 6, currentCount: 5 }), targetId: 'tgt1', now: NOW });
  eq(thin.enoughBaseline, false, 'thin baseline: 6 samples insufficient');
  eq(thin.anomaly, false, 'thin baseline: no anomaly claimed');
  const thinPacket = buildLatencyPacket({ packetId: 'pkt_thin', findingId: 'tgt1', results: latencyRows({ baselineCount: 6 }), targetId: 'tgt1', now: NOW });
  eq(thinPacket.confidence, 'Insufficient evidence', 'thin baseline: confidence is Insufficient evidence');
  eq(thinPacket.candidate_causes.length, 0, 'thin baseline: no candidate causes invented');
  const shortSpan = latencyRows().map((r, i) => ({ ...r, measured_at: NOW - (25 - i) * 10 * 60 * 1000 }));
  eq(analyzeLatency({ results: shortSpan, targetId: 'tgt1', now: NOW }).enoughBaseline, false, 'thin baseline: 20 samples inside 24h still insufficient');
  const demoRows = latencyRows().map((r) => ({ ...r, data_quality: 'DEMO' }));
  eq(analyzeLatency({ results: demoRows, targetId: 'tgt1', now: NOW }).currentSampleCount, 0, 'truth: DEMO rows excluded from latency analysis');
  const triggerAnalysis = analyzeLatency({ results: latencyRows({ currentMs: 220 }), targetId: 'tgt1', now: NOW });
  eq(triggerAnalysis.autoTrigger, true, 'auto-trigger: >180ms and >2.2x baseline');
  eq(shouldAutoTrigger({ analysis: triggerAnalysis, lastTriggeredAt: NOW - 1000, now: NOW }).trigger, false, 'auto-trigger: 90s cooldown respected');
  eq(shouldAutoTrigger({ analysis: triggerAnalysis, lastTriggeredAt: NOW - 91 * 1000, now: NOW }).trigger, true, 'auto-trigger: fires after cooldown');
  eq(BASELINE_POLICY.minimumBaselineSamples, 20, 'policy: baseline minimum 20 samples');
}

// 3. Actual-vs-Predicted + packet schema/truth + EN/BN fidelity
{
  const rows = latencyRows();
  const chart = actualVsPredicted(rows);
  eq(chart.points[0].predicted_ms, null, 'actual-vs-predicted: no prediction without prior tests');
  eq(chart.points[2].predicted_ms, 38, 'actual-vs-predicted: predicted is median of earlier tests');
  assert(chart.definition_en.includes('not a forecast'), 'actual-vs-predicted: disclosed not-a-forecast');
  const packet = buildLatencyPacket({ packetId: 'pkt_1', findingId: 'tgt1', results: rows, targetId: 'tgt1', now: NOW });
  eq(validateEvidencePacket(packet).ok, true, 'packet: schema validates');
  eq(packet.source, 'Local Agent', 'packet: Source label present');
  eq(packet.method, 'ICMP', 'packet: Method label present');
  eq(packet.data_quality, 'MEASURED', 'packet: Quality present');
  eq(packet.execution_state, 'SUCCESS', 'packet: State present');
  eq(packet.truth.label, 'REAL', 'packet: REAL label for measured rows');
  assert(packet.evidence_ids.length > 0, 'packet: evidence row IDs cited');
  assert(packet.candidate_causes.every((c) => c.evidence_for && c.evidence_against), 'packet: candidate causes carry for/against');
  assert(!packet.candidate_causes.some((c) => c.cause_id === 'wifi_interference'), 'packet: Wi-Fi not a candidate without survey evidence');
  const en = renderEngineA(packet, 'en');
  const bn = renderEngineA(packet, 'bn');
  assert(en.includes('162 ms') && en.includes('38 ms'), 'EN render: packet numbers exact');
  assert(bn.includes('১৬২') && bn.includes('৩৮'), 'BN render: packet numbers in Bangla digits');
  assert(!/[0-9]/.test(bn), 'BN render: no ASCII digits (numbers never model-translated)', bn);
  assert(bn.includes(CONFIDENCE_BN[packet.confidence]), 'BN render: exact BN confidence label');
  const httpsPacket = buildLatencyPacket({ packetId: 'pkt_h', findingId: 'tgt1', results: latencyRows({ method: 'https_rtt' }), targetId: 'tgt1', now: NOW });
  eq(httpsPacket.method, 'HTTPS RTT', 'truth: HTTPS RTT labelled HTTPS RTT, never ICMP');
  eq(httpsPacket.method_code, 'https_rtt', 'truth: method_code preserved');
}

// 4. Root cause steps, trend, alert summary, incident packet
{
  const rows = latencyRows();
  const packet = buildLatencyPacket({ packetId: 'pkt_rc', findingId: 'tgt1', results: rows, targetId: 'tgt1', now: NOW });
  eq(packet.facts.root_cause_steps.length, 6, 'root cause: canonical six steps');
  eq(packet.recommended_next_test.tool_id, 'traceroute', 'root cause: discriminating next test named');
  const trend = trendAnalysis({ results: rows, targetId: 'tgt1', now: NOW });
  assert(['worsening', 'no_clear_trend', 'improving', 'insufficient_evidence'].includes(trend.direction), 'trend: direction from daily medians');
  assert(trend.method.includes('no forecast'), 'trend: no forecast beyond disclosed median');
  const alerts = [
    { id: 'al1', organization_id: 'org1', target_id: 'tgt1', incident_id: 'inc1', alert_rule_id: 'rule1', alert_type: 'latency_high', severity: 'warning', status: 'active', dedup_count: 3, first_fired_at: NOW - HOUR, created_at: NOW - HOUR },
    { id: 'al2', organization_id: 'org1', target_id: 'tgt1', incident_id: 'inc1', alert_rule_id: 'rule1', alert_type: 'latency_high', severity: 'warning', status: 'resolved', dedup_count: 1, first_fired_at: NOW - 2 * HOUR, created_at: NOW - 2 * HOUR },
  ];
  const summary = summarizeAlerts({ alerts, results: rows });
  eq(summary.alert_count, 2, 'alert summary: count');
  eq(summary.deduped_repeat_count, 2, 'alert summary: dedup repeats counted once');
  eq(summary.most_affected_target_id, 'tgt1', 'alert summary: most affected target');
  eq(summary.most_frequent_rule.alert_rule_id, 'rule1', 'alert summary: most frequent rule');
  const emptyPacket = buildAlertSummaryPacket({ packetId: 'pkt_empty', findingId: 'org1', alerts: [], results: [], now: NOW });
  assert(renderEngineA(emptyPacket, 'en').includes('not a claim that everything is healthy'), 'alert summary: empty period is not "everything healthy"');
  assert(emptyPacket.coverage.statement_en.includes('coverage is unknown'), 'alert summary: coverage unknown stated');
  const incident = { id: 'inc1', organization_id: 'org1', target_id: 'tgt1', status: 'open', severity: 'major', failure_count: 3, started_at: NOW - 3 * HOUR, last_transition_at: NOW - HOUR, resolved_at: null, timeline_json: '[]' };
  const failRows = [0, 1, 2].map((i) => ({
    id: `res_f${i}`, organization_id: 'org1', target_id: 'tgt1', check_id: 'chk1', probe_source: 'cloud_probe',
    execution_location: 'cloud_probe', method: 'https_rtt', measured_at: NOW - (3 - i) * HOUR,
    latency_ms: null, data_quality: 'MEASURED', execution_state: 'FAILED', error_code: 'DNS_TIMEOUT', error_message: 'dns timeout',
  }));
  const incPacket = buildIncidentPacket({ packetId: 'pkt_inc', incident, results: [...rows, ...failRows], incidents: [incident], now: NOW });
  eq(incPacket.confidence, 'Confirmed observation', 'incident: confirmed observation from stored failures');
  eq(incPacket.recommended_next_test.tool_id, 'dns_lookup', 'incident: DNS failure class -> DNS next test');
  assert(incPacket.candidate_causes.some((c) => c.cause_id === 'dns_resolver_problem'), 'incident: DNS candidate only with DNS evidence');
}

// 5. NL families + refusal
{
  eq(classifyQuestion('Is it down right now?'), 'status', 'NL: status family');
  eq(classifyQuestion('Compare with last week'), 'comparison', 'NL: comparison family');
  eq(classifyQuestion('When did it last fail?'), 'history', 'NL: history family');
  eq(classifyQuestion('Why is latency slow?'), 'explanation', 'NL: explanation family');
  eq(classifyQuestion('Summarize alerts today'), 'summary', 'NL: summary family');
  eq(classifyQuestion('Is latency getting worse?'), 'trend', 'NL: trend family');
  eq(classifyQuestion('What should I configure?'), 'recommendation', 'NL: recommendation family');
  eq(classifyQuestion('Write a poem about routers'), 'unsupported', 'NL: unsupported family');
  const refusal = buildQuestionPacket({ packetId: 'pkt_ref', findingId: 'org1', question: 'Write a poem about routers', results: [], now: NOW });
  eq(refusal.confidence, 'Insufficient evidence', 'NL: refusal is insufficient-evidence, not invented');
  assert(renderEngineA(refusal, 'en').includes('no free-form answer is invented'), 'NL: refusal wording honest');
  const statusPacket = buildQuestionPacket({ packetId: 'pkt_st', findingId: 'tgt1', question: 'Is it down?', results: latencyRows(), targetId: 'tgt1', now: NOW });
  eq(statusPacket.facts.kind, 'status_answer', 'NL: status packet from stored rows');
}

// 6. Validator injection suite
{
  const packet = buildLatencyPacket({ packetId: 'pkt_v', findingId: 'tgt1', results: latencyRows(), targetId: 'tgt1', now: NOW });
  const good = `Current median latency is 162 ms. Baseline median is 38 ms. Confidence: ${packet.confidence}. Candidate cause: ISP congestion.`;
  eq(validateEngineBOutput({ explanationText: good, packetJson: packet }).verdict, 'pass', 'validator: exact packet numbers/cause/confidence pass');
  const goodBn = `বর্তমান median latency ১৬২ ms। Baseline median ৩৮ ms। Confidence: ${CONFIDENCE_BN[packet.confidence]}। সম্ভাব্য কারণ: ISP congestion।`;
  eq(validateEngineBOutput({ explanationText: goodBn, packetJson: packet, language: 'bn' }).verdict, 'pass', 'validator: BN digits exact pass');
  const cases = [
    ['number not in packet', good.replace('162', '999')],
    ['rounded number', good.replace('162', '160')],
    ['BN number not in packet', goodBn.replace('১৬২', '৯৯৯')],
    ['cause not in packet', `${good} Wi-Fi interference is present.`],
    ['confidence upgrade', good.replace(packet.confidence, 'Confirmed observation')],
    ['health score', `${good} Health score is 92.`],
    ['certainty', `${good} This is definitely the problem.`],
    ['fixed claim', `${good} Fixed!`],
    ['forecast', `${good} Forecast: latency will reach 200 ms.`],
    ['invented next test', `${good} Run a speed test now.`],
    ['markup', `${good} <script>alert(1)</script>`],
    ['spelled number', `${good} Five samples agree.`],
    ['confidence percentage', `${good} I am 90% sure.`],
    ['medium confidence', `${good} Medium confidence.`],
    ['first-person action', `${good} I ran a scan.`],
  ];
  for (const [label, text] of cases) {
    eq(validateEngineBOutput({ explanationText: text, packetJson: packet }).verdict, 'fail', `validator rejects: ${label}`);
  }
  const httpsPacket = buildLatencyPacket({ packetId: 'pkt_vh', findingId: 'tgt1', results: latencyRows({ method: 'https_rtt' }), targetId: 'tgt1', now: NOW });
  const httpsGood = `Current median latency is 162 ms. Confidence: ${httpsPacket.confidence}. Candidate cause: ISP congestion.`;
  eq(validateEngineBOutput({ explanationText: `${httpsGood} Packet loss is high.`, packetJson: httpsPacket }).verdict, 'fail', 'validator rejects: packet loss for HTTPS RTT');
  eq(validateEngineBOutput({ explanationText: `${httpsGood} Ping is high.`, packetJson: httpsPacket }).verdict, 'fail', 'validator rejects: ping label for HTTPS RTT');
  const ref = await buildAiReference({ packetId: 'pkt_v', packetJson: packet, explanationText: good, questionText: 'why slow?', modelId: ENGINE_B_MODELS.primary.id, validatorVerdict: 'pass' });
  assert(ref.question_hash && !('question_text' in ref), 'reference: question hash only');
  eq(ref.audit_retention_figure_approved, true, 'reference: retention figure owner-ruled (D-P8-3)');
}

// 7. Engine B runner: fake success, rejection, error, timeout, no adapter
{
  const packet = buildLatencyPacket({ packetId: 'pkt_r', findingId: 'tgt1', results: latencyRows(), targetId: 'tgt1', now: NOW });
  const calls = [];
  const okRun = await runEngineB({ packet, question: 'why slow?', model: ENGINE_B_MODELS.primary, modelAdapter: goodFake(calls) });
  eq(okRun.state, 'available', 'engine B: fake Granite success');
  eq(okRun.neuronsCharged, 5.82, 'engine B: S-3 blended Neuron charge when unreported');
  const badRun = await runEngineB({ packet, question: 'why?', model: ENGINE_B_MODELS.primary, modelAdapter: async () => ({ text: `Latency is 999 ms. Confidence: ${packet.confidence}.` }) });
  eq(badRun.state, 'validator_rejected', 'engine B: validator rejection discards text');
  eq(badRun.text, null, 'engine B: rejected text not served');
  const errRun = await runEngineB({ packet, question: 'why?', model: ENGINE_B_MODELS.primary, modelAdapter: async () => { throw new Error('boom'); } });
  eq(errRun.state, 'unavailable', 'engine B: model error -> unavailable');
  eq(errRun.reason, 'model_error', 'engine B: model error reason labelled');
  const timeoutRun = await runEngineB({ packet, question: 'why?', model: ENGINE_B_MODELS.primary, modelAdapter: () => new Promise(() => {}), timeoutMs: 10 });
  eq(timeoutRun.reason, 'model_timeout', 'engine B: timeout labelled');
  const noAdapter = await runEngineB({ packet, question: 'why?', model: ENGINE_B_MODELS.primary, modelAdapter: null });
  eq(noAdapter.attempted, false, 'engine B: no adapter = no attempt, no charge');
}

// 8. API: explain with fake Granite, storage, privacy, replay, quota, delete
{
  const store = new MemoryStore();
  const { token, orgId, userId } = await setupUser(store, 'ai1@example.com');
  await seedTargetWithLatency(store, orgId, { name: '<script>alert(1)</script> target' });
  const calls = [];
  let deps = freshDeps(store, { aiModelAdapter: goodFake(calls) });
  let r = await call(deps, 'POST', '/api/v1/ai/explain', { token, body: { organization_id: orgId, target_id: 'tgt1' } });
  eq(r.status, 200, 'api explain: 200');
  const exp = r.body.explanation;
  eq(exp.engine_b.state, 'available', 'api explain: Engine B available via fake');
  eq(exp.engine_b.model, ENGINE_B_MODELS.primary.id, 'api explain: Granite primary used');
  assert(exp.answer.engine_label.includes('Engine B (Granite)'), 'api explain: engine labelled');
  eq(exp.truth.method, 'ICMP', 'api explain: truth method');
  assert(!JSON.stringify(exp.packet).includes('<script>'), 'xss: target name markup not in packet');
  assert(!exp.answer.html.includes('<script>'), 'xss: answer html has no raw script');
  eq(calls.length, 1, 'api explain: exactly one fake model call');
  const prefs = await store.list('user_preferences', { user_id: userId }, { limit: 50 });
  const stored = prefs.filter((p) => p.pref_key.startsWith('ai_explanation:'));
  eq(stored.length, 1, 'storage: one explanation JSON in user_preferences');
  const audits = await store.list('audit_logs', { organization_id: orgId }, { limit: 100 });
  const aiAudits = audits.filter((a) => a.action.startsWith('ai.'));
  assert(aiAudits.some((a) => a.action === 'ai.engine_b_invocation'), 'audit: invocation recorded');
  assert(aiAudits.some((a) => a.action === 'ai.explanation_created'), 'audit: creation recorded');
  assert(aiAudits.every((a) => a.ip_address === null), 'privacy: AI audit rows carry no IP');
  assert(!JSON.stringify(aiAudits).includes('Current median latency is'), 'privacy: Engine B prose not in audit logs');
  r = await call(freshDeps(store), 'GET', '/api/v1/users/me/preferences', { token });
  assert(!JSON.stringify(r.body).includes('ai_explanation:'), 'storage: AI rows filtered from preferences endpoint');
  // replay: same evidence, no second model call
  deps = freshDeps(store, { aiModelAdapter: goodFake(calls) });
  r = await call(deps, 'POST', '/api/v1/ai/explain', { token, body: { organization_id: orgId, target_id: 'tgt1' } });
  eq(r.body.replayed, true, 'replay: exact re-ask replays stored answer');
  eq(calls.length, 1, 'replay: no second model call burned');
  // quota endpoint
  r = await call(freshDeps(store), 'GET', '/api/v1/ai/quota', { token });
  eq(r.body.quota.primary.used, 1, 'quota: Granite used counts attempt');
  eq(r.body.quota.primary.remaining, 9, 'quota: Granite remaining');
  eq(r.body.policy.live_model_calls_in_round_3, 0, 'quota: Round 3 live calls = 0 stated');
  // get + delete
  r = await call(freshDeps(store), 'GET', `/api/v1/ai/explanations/${exp.id}`, { token });
  eq(r.status, 200, 'api get explanation: owner can read');
  r = await call(freshDeps(store), 'DELETE', `/api/v1/ai/explanations/${exp.id}`, { token });
  eq(r.status, 200, 'api delete explanation: 200');
  eq(r.body.hash_only_audit_reference_remains, true, 'delete: hash-only audit reference remains (Q-5)');
  eq(r.body.audit_retention_figure_approved, true, 'delete: retention figure owner-ruled (D-P8-3)');
  r = await call(freshDeps(store), 'GET', `/api/v1/ai/explanations/${exp.id}`, { token });
  eq(r.status, 404, 'delete: stored explanation gone');
  const afterAudits = await store.list('audit_logs', { organization_id: orgId }, { limit: 100 });
  assert(afterAudits.some((a) => a.action === 'ai.explanation_deleted'), 'delete: hash-only deletion audit written');
}

// 9. API: BN explain, ask families, refusal, XSS question
{
  const store = new MemoryStore();
  const { token, orgId } = await setupUser(store, 'ai2@example.com');
  await seedTargetWithLatency(store, orgId);
  const calls = [];
  let r = await call(freshDeps(store, { aiModelAdapter: goodFake(calls) }), 'POST', '/api/v1/ai/explain', {
    token, body: { organization_id: orgId, target_id: 'tgt1', language: 'bn' },
  });
  eq(r.status, 200, 'api BN explain: 200');
  assert(r.body.explanation.answer.text.includes('১৬২'), 'api BN explain: BN digits in Engine B answer');
  assert(r.body.explanation.engine_a.text.includes('১৬২'), 'api BN explain: BN digits in Engine A answer');
  r = await call(freshDeps(store, { aiModelAdapter: goodFake(calls) }), 'POST', '/api/v1/ai/ask', {
    token, body: { organization_id: orgId, target_id: 'tgt1', question: 'Is it down? <script>alert(1)</script>' },
  });
  eq(r.status, 200, 'api ask status: 200');
  eq(r.body.explanation.question_family, 'status', 'api ask: status family');
  eq(r.body.explanation.engine_b.state, 'engine_a_only', 'api ask: pure fact lookup stays Engine A only');
  assert(!r.body.explanation.answer.html.includes('<script>'), 'xss: question markup never rendered raw');
  const storedJson = JSON.stringify(await store.list('user_preferences', {}, { limit: 100 }));
  assert(!storedJson.includes('alert(1)'), 'privacy: question text not stored');
  r = await call(freshDeps(store, { aiModelAdapter: goodFake(calls) }), 'POST', '/api/v1/ai/ask', {
    token, body: { organization_id: orgId, question: 'Write a poem about routers' },
  });
  eq(r.body.explanation.question_family, 'unsupported', 'api ask: unsupported refusal family');
  eq(r.body.explanation.confidence, 'Insufficient evidence', 'api ask: refusal confidence honest');
  r = await call(freshDeps(store, { aiModelAdapter: goodFake(calls) }), 'POST', '/api/v1/ai/ask', {
    token, body: { organization_id: orgId, target_id: 'tgt1', question: 'Why is latency slow?', language: 'bn' },
  });
  eq(r.body.explanation.question_family, 'explanation', 'api ask: explanation family');
  eq(r.body.explanation.engine_b.state, 'available', 'api ask: explanation may use Engine B');
}

// 10. Quota exhaustion paths: fallback, total exhaustion, global, no adapter, validator rejection via API
{
  const store = new MemoryStore();
  const { token, orgId, userId } = await setupUser(store, 'ai3@example.com');
  await seedTargetWithLatency(store, orgId);
  await seedInvocations(store, { userId, orgId, modelId: ENGINE_B_MODELS.primary.id, count: 10 });
  const calls = [];
  let r = await call(freshDeps(store, { aiModelAdapter: goodFake(calls) }), 'POST', '/api/v1/ai/explain', {
    token, body: { organization_id: orgId, target_id: 'tgt1' },
  });
  eq(r.body.explanation.engine_b.model, ENGINE_B_MODELS.fallback.id, 'exhaustion: Granite allowance spent -> labelled 8B fallback');
  assert(r.body.explanation.answer.engine_label.includes('8B'), 'exhaustion: fallback labelled, never silent swap');
  await seedInvocations(store, { userId, orgId, modelId: ENGINE_B_MODELS.fallback.id, count: 5, neuronsEach: 16.94 });
  const callsBefore = calls.length;
  r = await call(freshDeps(store, { aiModelAdapter: goodFake(calls) }), 'POST', '/api/v1/ai/ask', {
    token, body: { organization_id: orgId, target_id: 'tgt1', question: 'Why is latency slow today?' },
  });
  eq(r.body.explanation.engine_b.state, 'unavailable', 'exhaustion: total allowance spent -> Engine A fallback');
  eq(r.body.explanation.engine_b.reason, 'user_allowance_exhausted', 'exhaustion: explicit reason');
  eq(r.body.explanation.answer.text, r.body.explanation.engine_a.text, 'exhaustion: answer is Engine A text, nothing invented');
  assert(r.body.explanation.answer.engine_label.includes('allowance exhausted'), 'exhaustion: label states exhaustion');
  eq(calls.length, callsBefore, 'exhaustion: no model call attempted');
  const quota = await engineBQuotaState(store, { userId, now: NOW });
  eq(quota.primary.remaining, 0, 'quota state: Granite remaining 0');
  eq(quota.fallback.remaining, 0, 'quota state: 8B remaining 0');
  eq(chooseEngineBModel(quota).state, 'user_allowance_exhausted', 'quota state: chooser reports exhaustion');
}
{
  const store = new MemoryStore();
  const { token, orgId } = await setupUser(store, 'ai4@example.com');
  await seedTargetWithLatency(store, orgId);
  await seedInvocations(store, { userId: 'someone_else', orgId, modelId: ENGINE_B_MODELS.primary.id, count: 1, neuronsEach: 7999 });
  const calls = [];
  const r = await call(freshDeps(store, { aiModelAdapter: goodFake(calls) }), 'POST', '/api/v1/ai/explain', {
    token, body: { organization_id: orgId, target_id: 'tgt1' },
  });
  eq(r.body.explanation.engine_b.reason, 'global_quota_exhausted', 'global quota: operating budget guard -> Engine A');
  eq(calls.length, 0, 'global quota: no model call attempted');
}
{
  const store = new MemoryStore();
  const { token, orgId } = await setupUser(store, 'ai5@example.com');
  await seedTargetWithLatency(store, orgId);
  let r = await call(freshDeps(store), 'POST', '/api/v1/ai/explain', { token, body: { organization_id: orgId, target_id: 'tgt1' } });
  eq(r.body.explanation.engine_b.reason, 'model_adapter_not_configured', 'no adapter: explicit Engine A fallback');
  r = await call(freshDeps(store, { aiModelAdapter: async ({ packet }) => ({ text: `Latency is 999 ms. Confidence: ${packet.confidence}. <script>x</script>` }) }),
    'POST', '/api/v1/ai/ask', { token, body: { organization_id: orgId, target_id: 'tgt1', question: 'Why is latency slow?' } });
  eq(r.body.explanation.engine_b.state, 'validator_rejected', 'api validator: hallucinated number rejected');
  eq(r.body.explanation.answer.text, r.body.explanation.engine_a.text, 'api validator: Engine A served instead');
  const prefsJson = JSON.stringify(await store.list('user_preferences', {}, { limit: 100 }));
  assert(!prefsJson.includes('Latency is 999') && !prefsJson.includes('<script>x</script>'), 'api validator: rejected prose not stored');
  const audits = await store.list('audit_logs', { organization_id: orgId }, { limit: 100 });
  assert(audits.some((a) => a.action === 'ai.validator_rejected'), 'api validator: rejection audited hash-only');
  r = await call(freshDeps(store, { aiModelAdapter: async () => { throw new Error('down'); } }),
    'POST', '/api/v1/ai/ask', { token, body: { organization_id: orgId, target_id: 'tgt1', question: 'Why is latency slow now?' } });
  eq(r.body.explanation.engine_b.reason, 'model_error', 'api model error: labelled Engine A fallback');
}

// 11. Tenant isolation + validation + rate limit + unauthenticated
{
  const store = new MemoryStore();
  const a = await setupUser(store, 'ai6a@example.com', 'Org A');
  const b = await setupUser(store, 'ai6b@example.com', 'Org B');
  await seedTargetWithLatency(store, a.orgId);
  const calls = [];
  let r = await call(freshDeps(store, { aiModelAdapter: goodFake(calls) }), 'POST', '/api/v1/ai/explain', {
    token: a.token, body: { organization_id: a.orgId, target_id: 'tgt1' },
  });
  const expId = r.body.explanation.id;
  r = await call(freshDeps(store), 'GET', `/api/v1/ai/explanations/${expId}`, { token: b.token });
  eq(r.status, 404, 'isolation: other user cannot read explanation');
  r = await call(freshDeps(store), 'DELETE', `/api/v1/ai/explanations/${expId}`, { token: b.token });
  eq(r.status, 404, 'isolation: other user cannot delete explanation');
  r = await call(freshDeps(store, { aiModelAdapter: goodFake(calls) }), 'POST', '/api/v1/ai/explain', {
    token: b.token, body: { organization_id: a.orgId, target_id: 'tgt1' },
  });
  eq(r.status, 404, 'isolation: non-member org explain is 404 not 403');
  r = await call(freshDeps(store, { aiModelAdapter: goodFake(calls) }), 'POST', '/api/v1/ai/explain', {
    token: b.token, body: { organization_id: b.orgId, target_id: 'tgt1' },
  });
  eq(r.status, 404, 'isolation: target from another org is 404');
  r = await call(freshDeps(store), 'POST', '/api/v1/ai/ask', { token: a.token, body: { organization_id: a.orgId, question: 'x'.repeat(501) } });
  eq(r.status, 400, 'validation: question length cap');
  r = await call(freshDeps(store), 'POST', '/api/v1/ai/explain', { token: a.token, body: { organization_id: a.orgId, latency_ms: 999 } });
  eq(r.status, 400, 'validation: client-supplied measurement rejected (server builds packet)');
  r = await call(freshDeps(store), 'GET', '/api/v1/ai/quota', {});
  eq(r.status, 401, 'auth: quota requires authentication');
  const deps = freshDeps(store, { aiModelAdapter: goodFake(calls) });
  await call(deps, 'POST', '/api/v1/ai/ask', { token: a.token, body: { organization_id: a.orgId, target_id: 'tgt1', question: 'Why is latency slow?' } });
  r = await call(deps, 'POST', '/api/v1/ai/ask', { token: a.token, body: { organization_id: a.orgId, target_id: 'tgt1', question: 'Why is latency slow again?' } });
  eq(r.status, 429, 'rate limit: 1 Engine B-capable request/min/user (A-23)');
}

// 12. XSS render surface
{
  const packet = buildLatencyPacket({ packetId: 'pkt_x', findingId: 'tgt1', results: latencyRows(), targetId: 'tgt1', now: NOW });
  const html = renderAiAnswerHtml({
    packet,
    engineAText: '<script>alert(1)</script>',
    engineBText: '<img src=x onerror=alert(1)>',
    engineLabel: 'Engine A',
  });
  assert(!html.includes('<script>') && !html.includes('<img'), 'xss: rendered AI html escapes all text surfaces');
  assert(html.includes('&lt;script&gt;'), 'xss: escaped form present');
  eq(ENGINE_B_POLICY.operatingNeuronBudgetPerDay, 8000, 'policy: 8000 operating + 2000 reserve = 10000 free');
}

// 13. Audit-fix regressions (M-1..M-5 + Lows)
{
  const packet = buildLatencyPacket({ packetId: 'pkt_m1', findingId: 'tgt1', results: latencyRows({ method: 'https_rtt' }), targetId: 'tgt1', now: NOW });
  const good = `Current median latency is 162 ms. Confidence: ${packet.confidence}. Candidate cause: ISP congestion.`;
  const bypasses = [
    ['wireless interference paraphrase', `${good} Wireless interference is present.`],
    ['BN wifi paraphrase', `${good} ওয়াই-ফাই সমস্যা আছে।`],
    ['dns paraphrase', `${good} Name resolution is failing.`],
    ['packet-loss hyphen', `${good} Packet-loss is high.`],
    ['lost packets', `${good} Lost packets are many.`],
    ['pinging', `${good} Pinging is slow.`],
    ['proven certainty', `${good} This is proven.`],
    ['no doubt certainty', `${good} No doubt about it.`],
    ['tomorrow forecast', `${good} Tomorrow will be worse.`],
    ['soft next test', `${good} A speed test would help.`],
    ['spelled hundred', `${good} Hundred samples agree.`],
    ['spelled twice', `${good} Twice as slow.`],
    ['fullwidth digits', `${good} Latency ９９９ ms.`],
    ['devanagari digits', `${good} Latency ९९९ ms.`],
    ['health rating', `${good} Health rating is good.`],
    ['markdown link', `${good} [click](https://evil.example)`],
  ];
  for (const [label, text] of bypasses) {
    eq(validateEngineBOutput({ explanationText: text, packetJson: packet }).verdict, 'fail', `M-1 validator rejects: ${label}`);
  }
  const thinPacket = buildLatencyPacket({ packetId: 'pkt_thin2', findingId: 'tgt1', results: latencyRows({ baselineCount: 6, method: 'https_rtt' }), targetId: 'tgt1', now: NOW });
  const thinGood = `Current median latency is 162 ms. Confidence: ${thinPacket.confidence}.`;
  eq(validateEngineBOutput({ explanationText: `${thinGood} Throttling is happening.`, packetJson: thinPacket }).verdict, 'fail', 'M-1 validator rejects: throttling paraphrase when not a candidate');
  eq(validateEngineBOutput({ explanationText: `${thinGood} Router overload is present.`, packetJson: thinPacket }).verdict, 'fail', 'M-1 validator rejects: router overload paraphrase when not a candidate');
  const bnAscii = `বর্তমান median latency 162 ms। Confidence: ${CONFIDENCE_BN[packet.confidence]}।`;
  eq(validateEngineBOutput({ explanationText: bnAscii, packetJson: packet, language: 'bn' }).verdict, 'fail', 'M-1/Low: BN answer with ASCII digits rejected');
  const bnEnConf = `বর্তমান median latency ১৬২ ms। Confidence: ${packet.confidence}।`;
  eq(validateEngineBOutput({ explanationText: bnEnConf, packetJson: packet, language: 'bn' }).verdict, 'fail', 'M-1/Low: BN answer with EN confidence rejected');
  // M-4: markup in stored error text sanitised out of packet
  const evilRows = latencyRows({ method: 'https_rtt' });
  evilRows.push({ id: 'res_evil', organization_id: 'org1', target_id: 'tgt1', check_id: 'chk1', probe_source: 'cloud_probe', execution_location: 'cloud_probe', method: 'https_rtt', measured_at: NOW, latency_ms: null, data_quality: 'MEASURED', execution_state: 'FAILED', error_code: '<script>alert(1)</script>', error_message: 'fail <script>alert(2)</script> https://evil.example/x 203.0.113.9' });
  const incident = { id: 'inc_evil', organization_id: 'org1', target_id: 'tgt1', status: '<script>alert(3)</script>', severity: 'major', failure_count: 1, started_at: NOW - HOUR, last_transition_at: NOW, resolved_at: null, timeline_json: JSON.stringify([{ state: '<script>alert(4)</script>' }]) };
  const incPacket = buildIncidentPacket({ packetId: 'pkt_evil', incident, results: evilRows, incidents: [incident], now: NOW });
  assert(!JSON.stringify(incPacket).includes('<script>'), 'M-4: no raw markup anywhere in packet JSON');
  assert(!JSON.stringify(incPacket).includes('evil.example'), 'M-4: URL stripped from packet error info');
  assert(!JSON.stringify(incPacket).includes('203.0.113.9'), 'M-4: IP literal stripped from packet error info');
}
{
  // M-2: 600 unrelated audits must not blind quota counting
  const store = new MemoryStore();
  const { token, orgId, userId } = await setupUser(store, 'm2@example.com');
  await seedTargetWithLatency(store, orgId);
  for (let i = 0; i < 600; i += 1) {
    await store.insert('audit_logs', { id: `aud_noise_${i}`, organization_id: orgId, user_id: userId, agent_id: null, actor_type: 'user', action: 'target.update', resource_type: 'target', resource_id: 'tgt1', details_json: '{}', ip_address: null, created_at: NOW });
  }
  await seedInvocations(store, { userId, orgId, modelId: ENGINE_B_MODELS.primary.id, count: 10 });
  const quota = await engineBQuotaState(store, { userId, now: NOW });
  eq(quota.primary.used, 10, 'M-2: filtered quota scan counts Granite attempts past 600 noise rows');
  const calls = [];
  const r = await call(freshDeps(store, { aiModelAdapter: goodFake(calls) }), 'POST', '/api/v1/ai/explain', { token, body: { organization_id: orgId, target_id: 'tgt1' } });
  eq(r.body.explanation.engine_b.model, ENGINE_B_MODELS.fallback.id, 'M-2: exhausted Granite not called again');
  // M-5: many explanations must not crowd preferences
  await call(freshDeps(store), 'PUT', '/api/v1/users/me/preferences', { token, body: { pref_key: 'language', pref_value: 'bn' } });
  for (let i = 0; i < 120; i += 1) {
    await store.insert('user_preferences', { id: `prf_ai_${i}`, user_id: userId, organization_id: orgId, pref_key: `ai_explanation:aix_${i}`, pref_value_json: JSON.stringify({ blob: 'x'.repeat(200) }), updated_at: NOW });
  }
  const prefs = await call(freshDeps(store), 'GET', '/api/v1/users/me/preferences', { token });
  eq(prefs.body.preferences['global:language'], 'bn', 'M-5: ordinary preference survives 120 AI rows');
}
{
  // M-3: failed/exhausted answers do not freeze replay; empty summary replays
  const store = new MemoryStore();
  const { token, orgId } = await setupUser(store, 'm3@example.com');
  await seedTargetWithLatency(store, orgId);
  let r = await call(freshDeps(store), 'POST', '/api/v1/ai/explain', { token, body: { organization_id: orgId, target_id: 'tgt1' } });
  eq(r.body.explanation.engine_b.reason, 'model_adapter_not_configured', 'M-3: first answer Engine A (no adapter)');
  const calls = [];
  r = await call(freshDeps(store, { aiModelAdapter: goodFake(calls) }), 'POST', '/api/v1/ai/explain', { token, body: { organization_id: orgId, target_id: 'tgt1' } });
  eq(r.body.replayed, false, 'M-3: stored failure does not replay when adapter appears');
  eq(r.body.explanation.engine_b.state, 'available', 'M-3: retry reaches Engine B');
  eq(calls.length, 1, 'M-3: exactly one retry model call');
  const store2 = new MemoryStore();
  const u2 = await setupUser(store2, 'm3b@example.com');
  const calls2 = [];
  const summaryFake = async ({ packet }) => ({ text: `No alerts are stored. Confidence: ${packet.confidence}.` });
  r = await call(freshDeps(store2, { aiModelAdapter: summaryFake }), 'POST', '/api/v1/ai/explain', { token: u2.token, body: { organization_id: u2.orgId } });
  eq(r.body.explanation.question_family, 'summary', 'Low: no-scope explain labelled summary');
  const firstId = r.body.explanation.id;
  r = await call(freshDeps(store2, { aiModelAdapter: async () => { calls2.push(1); return { text: 'x' }; } }), 'POST', '/api/v1/ai/explain', { token: u2.token, body: { organization_id: u2.orgId } });
  eq(r.body.replayed, true, 'M-3: empty alert summary replays instead of burning a second call');
  eq(r.body.explanation.id, firstId, 'M-3: replay returns same explanation');
  eq(calls2.length, 0, 'M-3: no second model call for empty summary');
}

// 14. Re-audit M-1 verbatim bypasses + fresh paraphrase classes
{
  const httpsPacket = buildLatencyPacket({ packetId: 'pkt_m1b', findingId: 'tgt1', results: latencyRows({ method: 'https_rtt' }), targetId: 'tgt1', now: NOW });
  const thinPacket = buildLatencyPacket({ packetId: 'pkt_m1c', findingId: 'tgt1', results: latencyRows({ baselineCount: 6, method: 'https_rtt' }), targetId: 'tgt1', now: NOW });
  const good = `Current median latency is 162 ms. Confidence: ${httpsPacket.confidence}. Candidate cause: ISP congestion.`;
  const thinGood = `Current median latency is 162 ms. Confidence: ${thinPacket.confidence}.`;
  const cases = [
    ['verbatim wireless interfered', httpsPacket, `${good} Your wireless signal is being interfered with by neighbouring networks.`],
    ['verbatim router overloaded cpu saturated', thinPacket, `${thinGood} The router is overloaded and its CPU is saturated.`],
    ['verbatim packets being lost', httpsPacket, `${good} Many packets are being lost.`],
    ['verbatim highly likely', httpsPacket, `${good} This is highly likely.`],
    ['verbatim issue resolved gone', httpsPacket, `${good} The issue is now resolved and gone.`],
    ['verbatim BN suffixed spelled', httpsPacket, `${good} বিশটি sample আছে।`],
    ['fresh neighbouring APs radio', httpsPacket, `${good} Neighbouring access points are crowding the radio.`],
    ['fresh isp deliberately slowing', thinPacket, `${thinGood} The ISP is deliberately slowing your connection.`],
    ['fresh gateway processor maxed', thinPacket, `${thinGood} The gateway processor is maxed out.`],
    ['fresh dns lookups timing out', thinPacket, `${thinGood} DNS lookups are timing out.`],
    ['fresh packets vanish', httpsPacket, `${good} Packets vanish on the path.`],
    ['fresh will keep getting slower', httpsPacket, `${good} It will keep getting slower.`],
    ['fresh expect worse later', httpsPacket, `${good} Expect worse later.`],
    ['fresh throughput check', httpsPacket, `${good} A throughput check would help.`],
    ['fresh couple', httpsPacket, `${good} A couple of samples agree.`],
    ['fresh double', httpsPacket, `${good} Double the baseline.`],
    ['fresh half', httpsPacket, `${good} Half the samples failed.`],
    ['fresh BN eksho suffixed', httpsPacket, `${good} একশোটি sample আছে।`],
    ['fresh Thai digits', httpsPacket, `${good} Latency ๙๙๙ ms.`],
    ['fresh www link', httpsPacket, `${good} See www.evil.example for details.`],
    ['fresh bare grade', httpsPacket, `${good} Overall grade: F.`],
  ];
  for (const [label, pkt, text] of cases) {
    eq(validateEngineBOutput({ explanationText: text, packetJson: pkt }).verdict, 'fail', `M-1 re-audit rejects: ${label}`);
  }
  const bnSuffixed = `বর্তমান median latency ১৬২ ms। Confidence: ${CONFIDENCE_BN[httpsPacket.confidence]}। বিশটি sample আছে।`;
  eq(validateEngineBOutput({ explanationText: bnSuffixed, packetJson: httpsPacket, language: 'bn' }).verdict, 'fail', 'M-1 re-audit rejects: BN suffixed spelled in BN answer');
}

// 15. Re-audit-2 enumerable M-1 residue, verbatim
{
  const packet = buildLatencyPacket({ packetId: 'pkt_m1d', findingId: 'tgt1', results: latencyRows({ method: 'https_rtt' }), targetId: 'tgt1', now: NOW });
  const good = `Current median latency is 162 ms. Confidence: ${packet.confidence}. Candidate cause: ISP congestion.`;
  const cases = [
    ['throughput could confirm', `${good} A throughput check could confirm this.`],
    ['speed test would confirm', `${good} A speed test would confirm this.`],
    ['spelled thirty', `${good} Thirty samples agree.`],
    ['spelled ninety', `${good} Ninety samples agree.`],
    ['BN chollish suffixed', `${good} চল্লিশটি sample আছে।`],
    ['BN nobboi suffixed', `${good} নব্বইটি sample আছে।`],
    ['superscript digits', `${good} Latency ⁹⁹⁹ ms.`],
    ['circled digits', `${good} Latency ⑨⑨⑨ ms.`],
    ['bare domain link', `${good} See evil.example/phish for details.`],
    ['overall rating poor', `${good} Overall rating: poor.`],
    ['rating F', `${good} Rating: F.`],
    ['score F', `${good} Score: F.`],
    ['scores an F', `${good} It scores an F.`],
  ];
  for (const [label, text] of cases) {
    eq(validateEngineBOutput({ explanationText: text, packetJson: packet }).verdict, 'fail', `M-1 enumerable rejects: ${label}`);
  }
  eq(validateEngineBOutput({ explanationText: good, packetJson: packet }).verdict, 'pass', 'M-1 enumerable: good answer still passes');
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) { console.log(`FAILURES: ${failures.join(' | ')}`); process.exit(1); }
