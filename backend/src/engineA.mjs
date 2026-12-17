/**
 * FS AI NetMonitor — Engine A + evidence packets (Phase 6 Round 3,
 * deliverables 6.4/6.6). Deterministic rules own every factual claim.
 * No model call, no network call, no storage write in this module.
 * $0, local harness only in Round 3; live Engine B smoke is Round 4.
 *
 * Binding rules implemented here:
 * - Baselines are per target/check/source/method; >=20 baseline samples
 *   spanning >=24 h and >=5 current samples before an anomaly claim.
 * - Confidence vocabulary is exactly Confirmed observation / Likely
 *   explanation / Possible explanation / Insufficient evidence. There is
 *   no "Medium" and no confidence percentage.
 * - Actual-vs-Predicted predicted = median of earlier tests, disclosed.
 *   It is not a forecast and is never extrapolated.
 * - Every packet carries Source/Method/Quality/State, evidence row IDs,
 *   candidate causes with for/against, and a recommended next test or an
 *   explicit null. HTTPS RTT is never called ICMP; failed-probe share is
 *   never called packet loss.
 */
import { escapeHtml } from './reports.mjs';

export const ENGINE_A_VERSION = 'engine-a/2026-12-11.1';
export const EVIDENCE_PACKET_VERSION = 'evidence-packet/1';
export const CONFIDENCE_LEVELS = Object.freeze([
  'Confirmed observation',
  'Likely explanation',
  'Possible explanation',
  'Insufficient evidence',
]);
export const CONFIDENCE_BN = Object.freeze({
  'Confirmed observation': 'নিশ্চিত পর্যবেক্ষণ',
  'Likely explanation': 'সম্ভাব্য ব্যাখ্যা',
  'Possible explanation': 'হতে পারে এমন ব্যাখ্যা',
  'Insufficient evidence': 'পর্যাপ্ত প্রমাণ নেই',
});
export const BASELINE_POLICY = Object.freeze({
  minimumBaselineSamples: 20,
  minimumBaselineSpanMs: 24 * 60 * 60 * 1000,
  minimumCurrentSamples: 5,
  anomalyIqrMultiple: 3,
  latencyThresholdMs: 150,
  autoTriggerLatencyMs: 180,
  autoTriggerBaselineMultiple: 2.2,
  autoTriggerCooldownMs: 90 * 1000,
  method: 'current median (latest 5 successful latency samples) compared with prior baseline median and IQR; anomaly when current median exceeds baseline median + 3×IQR (with a disclosed floor when IQR is small) or crosses the stated latency threshold',
});

export const CAUSE_CATALOG = Object.freeze({
  isp_congestion: { en: 'ISP congestion', bn: 'ISP congestion' },
  upstream_routing_issue: { en: 'Upstream routing issue', bn: 'Upstream routing সমস্যা' },
  local_network_overload: { en: 'Local network overload', bn: 'Local network overload' },
  dns_resolver_problem: { en: 'DNS resolver problem', bn: 'DNS resolver সমস্যা' },
  target_side_outage: { en: 'Target-side outage', bn: 'Target-side outage' },
  wifi_interference: { en: 'Wi-Fi interference', bn: 'Wi-Fi interference' },
  device_interface_fault: { en: 'Device/interface fault', bn: 'Device/interface fault' },
});

const SOURCE_LABELS = Object.freeze({
  browser: 'Browser',
  cloud_probe: 'Cloud Probe',
  local_agent: 'Local Agent',
  external_probe: 'External Probe',
  local_calculation: 'Local Calculation',
});
const METHOD_LABELS = Object.freeze({
  https: 'HTTPS',
  https_rtt: 'HTTPS RTT',
  dns: 'DNS',
  tcp: 'TCP',
  http: 'HTTP',
  dns_over_https: 'DNS-over-HTTPS',
  icmp: 'ICMP',
  tcp_connect: 'TCP Connect',
  tls_handshake: 'TLS Handshake',
  snmp: 'SNMP',
  resource_timing: 'Resource Timing',
  webrtc_ice: 'WebRTC ICE',
  local_os_metric: 'Local OS Metric',
  ct_log: 'Certificate Transparency',
  rdap: 'RDAP',
  globalping: 'Globalping',
  local_calculation: 'Local Calculation',
});
const LOCATION_LABELS = Object.freeze({
  browser: 'Browser',
  cloud_probe: 'Cloud',
  local_agent: 'Agent device',
  external_probe: 'External Probe',
});
const QUALITY_RANK = Object.freeze({ DEMO: 0, STALE: 1, INFERRED: 2, ESTIMATED: 3, MEASURED: 4 });

export function sourceLabel(value) { return SOURCE_LABELS[value] || 'Local Calculation'; }
export function methodLabel(value) { return METHOD_LABELS[value] || 'Local Calculation'; }
export function locationLabel(value) { return LOCATION_LABELS[value] || 'Cloud'; }

export function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
export function percentile(values, p) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * sorted.length)));
  return sorted[idx];
}
export function iqr(values) {
  const q1 = percentile(values, 0.25);
  const q3 = percentile(values, 0.75);
  return q1 === null || q3 === null ? null : q3 - q1;
}
function round2(value) {
  return value === null || value === undefined || !Number.isFinite(value)
    ? null
    : Math.round(value * 100) / 100;
}
function iso(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}
function parseJson(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}
function cleanText(value, max = 300) {
  // Stored error/status text is untrusted: strip markup, URLs and IP
  // literals before it enters a packet, storage, or a model prompt (M-4).
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/https?:\/\/\S+/gi, '[url removed]')
    .replace(/\bwww\.\S+/gi, '[url removed]')
    .replace(/javascript\s*:\s*\S*/gi, '[removed]')
    .replace(/\[[0-9a-fA-F:]+\]/g, '[address removed]')
    .replace(/\b(?:[0-9a-fA-F]{1,4}:){2,}[0-9a-fA-F:]+\b/g, '[address removed]')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '[address removed]')
    .replace(/[<>&]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}
export function toBanglaDigits(value) {
  return String(value).replace(/[0-9]/g, (d) => '০১২৩৪৫৬৭৮৯'[Number(d)]);
}
const ND_ZERO_CODEPOINTS = [0x660,0x6f0,0x7c0,0x966,0x9e6,0xa66,0xae6,0xb66,0xbe6,0xc66,0xce6,0xd66,0xde6,0xe50,0xed0,0xf20,0x1040,0x17e0,0x1810,0x1946,0x19d0,0x1a80,0x1a90,0x1b50,0x1bb0,0x1c40,0x1c50,0xa620,0xa8d0,0xa900,0xa9d0,0xa9f0,0xaa50,0xabf0,0xff10];
export function normalizeDigits(value) {
  return String(value ?? '').replace(/\p{Nd}/gu, (d) => {
    const cp = d.codePointAt(0);
    if (cp >= 48 && cp <= 57) return d;
    for (const zero of ND_ZERO_CODEPOINTS) {
      if (cp >= zero && cp <= zero + 9) return String(cp - zero);
    }
    return '9'; // unknown digit block: never silently pass as a packet number
  });
}

function collectAllowedNumbers(value, out = [], key = '') {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (!/(^|_)(at|start|end|timestamp|time|date|year|month|day|hour|minute|second)$/.test(key)
      && !key.endsWith('_at') && !key.endsWith('_ms_epoch')
      && !['span_ms', 'step', 'minimum_prior_tests'].includes(key)) {
      let unit = null;
      if (key.endsWith('_ms') || key === 'current_median' || key === 'median_ms' || key === 'iqr_ms') unit = 'ms';
      else if (key.endsWith('_pct') || key.endsWith('_percent') || key === 'uptime_pct') unit = '%';
      else if (key.includes('sample') || key.endsWith('_count') || key === 'count') unit = 'samples';
      out.push({ value: round2(value), unit });
    }
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectAllowedNumbers(item, out, key);
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (['packet_id', 'finding_id', 'target_id', 'evidence_ids', 'allowed_numbers', 'display_lines', 'created_at', 'actual_vs_predicted'].includes(k)) continue;
      collectAllowedNumbers(v, out, k);
    }
  }
  return out;
}
function dedupeAllowed(entries) {
  const seen = new Set();
  return entries.filter((e) => {
    const key = `${e.value}|${e.unit || ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function validateEvidencePacket(packet) {
  const errors = [];
  if (!packet || typeof packet !== 'object') return { ok: false, errors: ['packet must be an object'] };
  for (const field of ['packet_id', 'packet_version', 'engine_a_version', 'finding_id', 'finding', 'sample_count', 'source', 'method', 'execution_location', 'observation_period', 'data_quality', 'execution_state', 'confidence', 'evidence_ids', 'candidate_causes', 'recommended_next_test', 'created_at']) {
    if (!(field in packet)) errors.push(`${field} is required`);
  }
  if (!CONFIDENCE_LEVELS.includes(packet.confidence)) errors.push('confidence is outside the permitted vocabulary');
  if (!Array.isArray(packet.evidence_ids)) errors.push('evidence_ids must be a list');
  if (!Array.isArray(packet.candidate_causes)) errors.push('candidate_causes must be a list');
  for (const cause of packet.candidate_causes || []) {
    if (!CAUSE_CATALOG[cause.cause_id]) errors.push(`unknown candidate cause: ${cause.cause_id}`);
    if (!CONFIDENCE_LEVELS.includes(cause.confidence)) errors.push(`candidate cause confidence is outside the permitted vocabulary: ${cause.cause_id}`);
    if (!cause.evidence_for || !cause.evidence_against) errors.push(`candidate cause needs evidence_for and evidence_against: ${cause.cause_id}`);
  }
  if (packet.method === 'ICMP' && packet.facts?.check_type === 'https_rtt') {
    errors.push('HTTPS RTT must never be labelled ICMP');
  }
  if (JSON.stringify(packet).match(/health[_ ]?score/i)) errors.push('health score is forbidden');
  return { ok: errors.length === 0, errors };
}

export function buildEvidencePacket({
  packetId,
  findingId,
  finding,
  targetId = null,
  baseline = null,
  currentMedian = null,
  currentUnit = 'ms',
  sampleCount = 0,
  source = 'local_calculation',
  method = 'local_calculation',
  executionLocation = 'cloud_probe',
  observationPeriod = { start: null, end: null },
  dataQuality = 'INFERRED',
  executionState = 'SUCCESS',
  confidence = 'Insufficient evidence',
  evidenceIds = [],
  candidateCauses = [],
  recommendedNextTest = null,
  recommendations = [],
  facts = {},
  coverage = null,
  errorInfo = null,
  createdAt = Date.now(),
  allowedNumbers = [],
}) {
  const packet = {
    packet_id: packetId,
    packet_version: EVIDENCE_PACKET_VERSION,
    engine_a_version: ENGINE_A_VERSION,
    finding_id: findingId,
    finding,
    target_id: targetId,
    baseline,
    current_median: currentMedian === null ? null : round2(currentMedian),
    current_unit: currentUnit,
    sample_count: sampleCount,
    source: sourceLabel(source),
    source_code: source,
    method: methodLabel(method),
    method_code: method,
    execution_location: locationLabel(executionLocation),
    observation_period: {
      start: observationPeriod.start ?? null,
      end: observationPeriod.end ?? null,
      start_iso: iso(observationPeriod.start),
      end_iso: iso(observationPeriod.end),
    },
    data_quality: dataQuality,
    execution_state: executionState,
    confidence,
    evidence_ids: evidenceIds,
    candidate_causes: candidateCauses,
    recommended_next_test: recommendedNextTest,
    recommendations,
    facts,
    coverage: coverage || {
      sample_count: sampleCount,
      source: sourceLabel(source),
      method: methodLabel(method),
      statement_en: `Based on ${sampleCount} samples from ${sourceLabel(source)} via ${methodLabel(method)}.`,
      statement_bn: `${sourceLabel(source)} থেকে ${methodLabel(method)} পদ্ধতিতে ${toBanglaDigits(sampleCount)}টি sample-এর ভিত্তিতে।`,
    },
    error_info: errorInfo ? cleanText(errorInfo) : null,
    created_at: createdAt,
    truth: {
      source: sourceLabel(source),
      method: methodLabel(method),
      quality: dataQuality,
      state: executionState,
      label: dataQuality === 'DEMO' ? 'SIMULATED' : 'REAL',
    },
  };
  const semantic = {
    baseline,
    current_median: packet.current_median,
    sample_count: sampleCount,
    candidate_causes: candidateCauses,
    facts,
    coverage_sample_count: packet.coverage.sample_count,
  };
  packet.allowed_numbers = dedupeAllowed([
    ...collectAllowedNumbers(semantic),
    ...allowedNumbers.map((entry) => (typeof entry === 'number'
      ? { value: round2(entry), unit: null }
      : { value: round2(entry.value), unit: entry.unit || null })),
  ]);
  const validation = validateEvidencePacket(packet);
  if (!validation.ok) throw new Error(`invalid evidence packet: ${validation.errors.join('; ')}`);
  return packet;
}

function lowestQuality(rows, fallback = 'INFERRED') {
  let lowest = null;
  for (const row of rows) {
    const q = row.data_quality;
    if (q && QUALITY_RANK[q] !== undefined && (lowest === null || QUALITY_RANK[q] < QUALITY_RANK[lowest])) lowest = q;
  }
  return lowest || fallback;
}
function evidenceIds(table, rows, limit = 50) {
  return rows.slice(-limit).map((row) => ({ table, row_id: row.id }));
}
function resultTime(row) { return row.measured_at ?? row.created_at ?? 0; }
function isSuccess(row) { return row.execution_state === 'SUCCESS' || row.execution_state === 'PARTIAL'; }
function isFailure(row) { return ['FAILED', 'TIMEOUT', 'BLOCKED'].includes(row.execution_state); }
function latencyRows(rows) {
  return rows
    .filter((r) => Number.isFinite(r.latency_ms) && isSuccess(r) && r.data_quality !== 'DEMO')
    .sort((a, b) => resultTime(a) - resultTime(b));
}
function groupKey(row) {
  return [row.target_id || '', row.check_id || '', row.probe_source || '', row.method || ''].join('|');
}
function chooseLatencyGroup(rows, targetId = null) {
  const scoped = latencyRows(rows).filter((r) => !targetId || r.target_id === targetId);
  const groups = new Map();
  for (const row of scoped) {
    const key = groupKey(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.values()].sort((a, b) => b.length - a.length || resultTime(b.at(-1)) - resultTime(a.at(-1)))[0] || [];
}

export function actualVsPredicted(rows) {
  const sorted = latencyRows(rows);
  const points = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const prior = sorted.slice(0, i).map((r) => r.latency_ms);
    points.push({
      at: resultTime(sorted[i]),
      actual_ms: round2(sorted[i].latency_ms),
      predicted_ms: prior.length >= 2 ? round2(median(prior)) : null,
    });
  }
  return {
    definition_en: 'Predicted is the median of earlier tests. It is not a forecast.',
    definition_bn: 'Predicted হলো আগের test-গুলোর median। এটি forecast নয়।',
    minimum_prior_tests: 2,
    points: points.slice(-50),
    state: points.some((p) => p.predicted_ms !== null) ? 'available' : 'insufficient_evidence',
  };
}

export function analyzeLatency({ results = [], targetId = null, now = Date.now() } = {}) {
  const group = chooseLatencyGroup(results, targetId);
  const currentRows = group.slice(-BASELINE_POLICY.minimumCurrentSamples);
  const baselineRows = group.slice(0, Math.max(0, group.length - currentRows.length));
  const baselineValues = baselineRows.map((r) => r.latency_ms);
  const currentValues = currentRows.map((r) => r.latency_ms);
  const baselineMedian = median(baselineValues);
  const baselineIqr = iqr(baselineValues);
  const currentMedian = median(currentValues);
  const baselineSpanMs = baselineRows.length > 1
    ? resultTime(baselineRows.at(-1)) - resultTime(baselineRows[0])
    : 0;
  const enoughBaseline = baselineRows.length >= BASELINE_POLICY.minimumBaselineSamples
    && baselineSpanMs >= BASELINE_POLICY.minimumBaselineSpanMs;
  const enoughCurrent = currentRows.length >= BASELINE_POLICY.minimumCurrentSamples;
  const iqrFloor = baselineMedian === null ? null : Math.max(10, baselineMedian * 0.2);
  const effectiveIqr = baselineIqr === null ? null : Math.max(baselineIqr, iqrFloor);
  const anomalyThreshold = baselineMedian === null || effectiveIqr === null
    ? null
    : round2(baselineMedian + BASELINE_POLICY.anomalyIqrMultiple * effectiveIqr);
  const ratio = baselineMedian && currentMedian !== null ? round2(currentMedian / baselineMedian) : null;
  const anomaly = enoughBaseline && enoughCurrent && currentMedian !== null && (
    currentMedian > anomalyThreshold || currentMedian > BASELINE_POLICY.latencyThresholdMs
  );
  const autoTrigger = enoughBaseline && enoughCurrent && currentMedian !== null
    && currentMedian > BASELINE_POLICY.autoTriggerLatencyMs
    && ratio !== null && ratio > BASELINE_POLICY.autoTriggerBaselineMultiple;
  return {
    group,
    currentRows,
    baselineRows,
    baseline: baselineRows.length ? {
      median_ms: round2(baselineMedian),
      iqr_ms: round2(baselineIqr),
      effective_iqr_ms: round2(effectiveIqr),
      sample_count: baselineRows.length,
      window_start: resultTime(baselineRows[0]),
      window_end: resultTime(baselineRows.at(-1)),
      window_start_iso: iso(resultTime(baselineRows[0])),
      window_end_iso: iso(resultTime(baselineRows.at(-1))),
      span_ms: baselineSpanMs,
      minimum_samples: BASELINE_POLICY.minimumBaselineSamples,
      minimum_span_hours: 24,
      sufficient: enoughBaseline,
    } : null,
    currentMedian: round2(currentMedian),
    currentSampleCount: currentRows.length,
    enoughBaseline,
    enoughCurrent,
    anomaly,
    autoTrigger,
    anomalyThresholdMs: anomalyThreshold,
    latencyThresholdMs: BASELINE_POLICY.latencyThresholdMs,
    ratioToBaseline: ratio,
    method: BASELINE_POLICY.method,
    chart: actualVsPredicted(group),
    now,
  };
}

export function shouldAutoTrigger({ analysis, lastTriggeredAt = null, now = Date.now() }) {
  if (!analysis?.autoTrigger) return { trigger: false, reason: 'threshold_not_met', cooldown_ms: BASELINE_POLICY.autoTriggerCooldownMs };
  if (lastTriggeredAt && now - lastTriggeredAt < BASELINE_POLICY.autoTriggerCooldownMs) {
    return { trigger: false, reason: 'cooldown', cooldown_ms: BASELINE_POLICY.autoTriggerCooldownMs, retry_after_ms: BASELINE_POLICY.autoTriggerCooldownMs - (now - lastTriggeredAt) };
  }
  return { trigger: true, reason: 'latency_above_180ms_and_2_2x_baseline', cooldown_ms: BASELINE_POLICY.autoTriggerCooldownMs };
}

function cause(id, evidenceFor, evidenceAgainst, confidence) {
  return {
    cause_id: id,
    cause: CAUSE_CATALOG[id].en,
    cause_bn: CAUSE_CATALOG[id].bn,
    evidence_for: evidenceFor,
    evidence_against: evidenceAgainst,
    confidence,
  };
}

export function rootCauseAnalysis({ analysis, results = [], incidents = [], targetId = null } = {}) {
  const scoped = results.filter((r) => !targetId || r.target_id === targetId);
  const failures = scoped.filter(isFailure);
  const dnsFailures = failures.filter((r) => /dns/i.test(`${r.error_code || ''} ${r.error_message || ''} ${r.method || ''}`));
  const otherTargetIds = [...new Set(results.filter((r) => r.target_id && r.target_id !== targetId).map((r) => r.target_id))];
  const elevatedOtherTargets = otherTargetIds.filter((id) => {
    const other = analyzeLatency({ results, targetId: id, now: analysis?.now });
    return other.enoughBaseline && other.enoughCurrent && other.anomaly;
  }).length;
  const overlappingIncidents = incidents.filter((i) => i.status !== 'resolved' && i.target_id !== targetId).length;
  const steps = [
    { step: 1, name: 'Evidence sufficiency and truth labels', result: analysis?.enoughBaseline && analysis?.enoughCurrent ? 'sufficient' : 'insufficient' },
    { step: 2, name: 'Scope: one target or multiple targets', result: elevatedOtherTargets > 0 || overlappingIncidents > 0 ? 'multiple_targets_affected' : 'single_target_or_unknown' },
    { step: 3, name: 'Timing against baseline', result: analysis?.anomaly ? 'anomaly' : 'no_anomaly_or_insufficient' },
    { step: 4, name: 'Failure class from stored error info', result: dnsFailures.length ? 'dns_failures_present' : failures.length ? 'non_dns_failures_present' : 'no_failures_in_scope' },
    { step: 5, name: 'Corroboration and contradiction', result: elevatedOtherTargets > 0 ? 'corroborated_across_targets' : 'not_corroborated_across_targets' },
    { step: 6, name: 'Discriminating next test', result: dnsFailures.length ? 'dns_measurement' : 'traceroute_or_repeat_measurement' },
  ];
  const candidates = [];
  if (analysis?.anomaly || failures.length) {
    candidates.push(cause(
      'isp_congestion',
      elevatedOtherTargets > 0
        ? `${elevatedOtherTargets} other target(s) also show a baseline anomaly in stored results.`
        : analysis?.anomaly ? 'Current latency is elevated against the stored baseline.' : 'Stored failures are in scope; shared-path congestion is consistent with that observation.',
      elevatedOtherTargets > 0 ? 'No provider status evidence is stored.' : 'No other target corroborates a shared-path problem in stored results.',
      elevatedOtherTargets > 0 ? 'Likely explanation' : 'Possible explanation',
    ));
    candidates.push(cause(
      'upstream_routing_issue',
      'Latency changed against the stored baseline; a route change is consistent with that observation.',
      'No traceroute or route-change evidence is stored in this packet.',
      'Possible explanation',
    ));
    candidates.push(cause(
      'local_network_overload',
      'Local load can raise latency on the measured path.',
      'No local interface or device-load evidence is stored in this packet.',
      'Possible explanation',
    ));
    if (dnsFailures.length) {
      candidates.push(cause(
        'dns_resolver_problem',
        `${dnsFailures.length} stored failure(s) carry DNS error information.`,
        'DNS failures do not by themselves prove the latency cause.',
        'Possible explanation',
      ));
    }
    if (failures.length) {
      candidates.push(cause(
        'target_side_outage',
        `${failures.length} stored failure(s) are in scope.`,
        overlappingIncidents > 0 ? `${overlappingIncidents} other open incident(s) overlap, so a single-target explanation is not isolated.` : 'No target-side status evidence is stored.',
        overlappingIncidents === 0 ? 'Possible explanation' : 'Insufficient evidence',
      ));
    }
    // Wi-Fi interference and device/interface fault are deliberately NOT
    // candidate causes here: no survey/counter evidence is stored in this
    // packet, so naming them would invite an unsupported explanation.
    // The validator therefore rejects those causes for this packet.
  }
  const rank = { 'Likely explanation': 0, 'Possible explanation': 1, 'Insufficient evidence': 2, 'Confirmed observation': 3 };
  candidates.sort((a, b) => rank[a.confidence] - rank[b.confidence]);
  return {
    steps,
    candidate_causes: candidates,
    signals: {
      failure_count: failures.length,
      dns_failure_count: dnsFailures.length,
      elevated_other_target_count: elevatedOtherTargets,
      overlapping_open_incident_count: overlappingIncidents,
    },
  };
}

export function recommendationsFor({ analysis, rootCause = null, alertSummary = null } = {}) {
  const recommendations = [];
  if (!analysis?.enoughBaseline || !analysis?.enoughCurrent) {
    recommendations.push({
      id: 'collect_more_measurements',
      text_en: 'Collect more stored measurements before drawing a baseline conclusion.',
      text_bn: 'Baseline সিদ্ধান্তের আগে আরও stored measurement সংগ্রহ করুন।',
      action: 'none_automatic',
    });
  }
  if (rootCause?.signals?.dns_failure_count > 0) {
    recommendations.push({
      id: 'measure_dns_resolvers',
      text_en: 'Measure the configured DNS resolvers, then re-test before changing resolver settings.',
      text_bn: 'Configured DNS resolver measure করুন, তারপর setting বদলানোর আগে আবার test করুন।',
      action: 'none_automatic',
    });
  }
  if (analysis?.anomaly) {
    recommendations.push({
      id: 'run_traceroute',
      text_en: 'Run traceroute/MTR with the Local Agent to see where latency appears; the AI does not start it.',
      text_bn: 'Latency কোথায় বাড়ছে দেখতে Local Agent দিয়ে traceroute/MTR চালান; AI এটি শুরু করে না।',
      action: 'none_automatic',
    });
  }
  if (alertSummary?.most_frequent_rule) {
    recommendations.push({
      id: 'review_alert_threshold',
      text_en: 'Review the most frequent alert rule threshold; the summary does not change it.',
      text_bn: 'সবচেয়ে বেশি fire হওয়া alert rule-এর threshold review করুন; summary এটি বদলায় না।',
      action: 'none_automatic',
    });
  }
  if (!recommendations.length) {
    recommendations.push({
      id: 'continue_monitoring',
      text_en: 'Continue monitoring; no configuration change is recommended from this evidence.',
      text_bn: 'Monitoring চালিয়ে যান; এই প্রমাণ থেকে configuration বদলানোর পরামর্শ দেওয়া হচ্ছে না।',
      action: 'none_automatic',
    });
  }
  return recommendations;
}

export function trendAnalysis({ results = [], targetId = null, now = Date.now(), bucketMs = 24 * 60 * 60 * 1000 } = {}) {
  const group = chooseLatencyGroup(results, targetId);
  const buckets = new Map();
  for (const row of group) {
    const start = Math.floor(resultTime(row) / bucketMs) * bucketMs;
    if (!buckets.has(start)) buckets.set(start, []);
    buckets.get(start).push(row.latency_ms);
  }
  const series = [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([start, values]) => ({
    bucket_start: start,
    bucket_start_iso: iso(start),
    sample_count: values.length,
    median_ms: round2(median(values)),
  }));
  const usable = series.filter((b) => b.sample_count >= 2);
  let direction = 'insufficient_evidence';
  let deltaMs = null;
  if (usable.length >= 2) {
    deltaMs = round2(usable.at(-1).median_ms - usable[0].median_ms);
    const spread = iqr(group.map((r) => r.latency_ms)) || 0;
    direction = Math.abs(deltaMs) <= spread ? 'no_clear_trend' : deltaMs > 0 ? 'worsening' : 'improving';
  }
  return {
    bucket: bucketMs === 24 * 60 * 60 * 1000 ? 'daily' : `${bucketMs}ms`,
    series,
    direction,
    delta_ms: deltaMs,
    sample_count: group.length,
    method: 'daily bucket medians; direction only when first-to-last change exceeds stored-result IQR; no forecast',
  };
}

export function summarizeAlerts({ alerts = [], alertRules = [], results = [], from = null, to = null } = {}) {
  const scoped = alerts.filter((a) => {
    const t = a.first_fired_at ?? a.created_at ?? 0;
    return (from === null || t >= from) && (to === null || t <= to);
  });
  const countBy = (key) => scoped.reduce((acc, row) => {
    const value = cleanText(row[key] || 'unknown', 80) || 'unknown';
    acc[value] = (acc[value] || 0) + 1;
    return acc;
  }, {});
  const byTarget = countBy('target_id');
  const byIncident = countBy('incident_id');
  const byRule = countBy('alert_rule_id');
  const mostAffected = Object.entries(byTarget).filter(([k]) => k !== 'unknown').sort((a, b) => b[1] - a[1])[0] || null;
  const mostRule = Object.entries(byRule).filter(([k]) => k !== 'unknown').sort((a, b) => b[1] - a[1])[0] || null;
  const times = scoped.map((a) => a.first_fired_at ?? a.created_at).filter(Number.isFinite);
  const coverageResults = results.filter((r) => {
    const t = resultTime(r);
    return (from === null || t >= from) && (to === null || t <= to);
  });
  return {
    alert_count: scoped.length,
    active_count: scoped.filter((a) => a.status !== 'resolved').length,
    resolved_count: scoped.filter((a) => a.status === 'resolved').length,
    by_type: countBy('alert_type'),
    by_severity: countBy('severity'),
    incident_group_count: Object.keys(byIncident).filter((k) => k !== 'unknown').length,
    target_group_count: Object.keys(byTarget).filter((k) => k !== 'unknown').length,
    first_at: times.length ? Math.min(...times) : null,
    last_at: times.length ? Math.max(...times) : null,
    most_affected_target_id: mostAffected?.[0] || null,
    most_affected_target_alert_count: mostAffected?.[1] || 0,
    most_frequent_rule: mostRule ? { alert_rule_id: mostRule[0], alert_count: mostRule[1] } : null,
    alert_rule_count: alertRules.length,
    coverage_result_count: coverageResults.length,
    monitoring_coverage_state: coverageResults.length ? 'stored_results_present' : 'unknown_no_stored_results',
    grouping_rule: 'alerts grouped by stored incident_id and target_id; duplicates are the stored dedup_count values, not re-counted as separate alerts',
    deduped_repeat_count: scoped.reduce((sum, a) => sum + Math.max(0, (a.dedup_count || 1) - 1), 0),
  };
}

function packetFromAnalysis({ packetId, findingId, analysis, results, incidents, kind, questionFamily, now, extraFacts = {}, includeRootCause = true }) {
  const group = analysis.group;
  const representative = group.at(-1) || analysis.currentRows.at(-1) || null;
  const root = includeRootCause ? rootCauseAnalysis({ analysis, results, incidents, targetId: representative?.target_id || null }) : { steps: [], candidate_causes: [], signals: {} };
  const recommendations = recommendationsFor({ analysis, rootCause: root });
  const insufficient = !analysis.enoughBaseline || !analysis.enoughCurrent;
  const finding = insufficient
    ? 'Insufficient evidence for a baseline conclusion'
    : analysis.anomaly
      ? 'High network latency against baseline'
      : 'Latency is within the stored baseline range';
  const confidence = insufficient
    ? 'Insufficient evidence'
    : analysis.anomaly
      ? (root.candidate_causes.some((c) => c.confidence === 'Likely explanation') ? 'Likely explanation' : 'Possible explanation')
      : 'Confirmed observation';
  const displayEn = [];
  const displayBn = [];
  if (analysis.currentMedian !== null) {
    displayEn.push(`Current median latency is ${analysis.currentMedian} ms from ${analysis.currentSampleCount} samples.`);
    displayBn.push(`বর্তমান median latency ${toBanglaDigits(analysis.currentMedian)} ms, ${toBanglaDigits(analysis.currentSampleCount)}টি sample থেকে।`);
  }
  if (analysis.baseline) {
    displayEn.push(`Baseline median is ${analysis.baseline.median_ms} ms with IQR ${analysis.baseline.iqr_ms} ms from ${analysis.baseline.sample_count} samples.`);
    displayBn.push(`Baseline median ${toBanglaDigits(analysis.baseline.median_ms)} ms, IQR ${toBanglaDigits(analysis.baseline.iqr_ms)} ms, ${toBanglaDigits(analysis.baseline.sample_count)}টি sample থেকে।`);
  }
  if (insufficient) {
    displayEn.push(`Baseline minimum is ${BASELINE_POLICY.minimumBaselineSamples} samples over 24 hours and current minimum is ${BASELINE_POLICY.minimumCurrentSamples} samples; no anomaly is claimed on a thin baseline.`);
    displayBn.push(`Baseline-এর জন্য কমপক্ষে ${toBanglaDigits(BASELINE_POLICY.minimumBaselineSamples)}টি sample ও ২৪ ঘণ্টা এবং current window-তে ${toBanglaDigits(BASELINE_POLICY.minimumCurrentSamples)}টি sample লাগবে; thin baseline দিয়ে anomaly দাবি করা হয়নি।`);
  } else if (analysis.anomaly) {
    displayEn.push(`Anomaly threshold is ${analysis.anomalyThresholdMs} ms by the disclosed baseline method.`);
    displayBn.push(`প্রকাশিত baseline পদ্ধতিতে anomaly threshold ${toBanglaDigits(analysis.anomalyThresholdMs)} ms।`);
  }
  const facts = {
    kind,
    question_family: questionFamily,
    check_type: representative?.method || null,
    analysis: {
      enough_baseline: analysis.enoughBaseline,
      enough_current: analysis.enoughCurrent,
      anomaly: analysis.anomaly,
      auto_trigger: analysis.autoTrigger,
      anomaly_threshold_ms: analysis.anomalyThresholdMs,
      latency_threshold_ms: analysis.latencyThresholdMs,
      ratio_to_baseline: analysis.ratioToBaseline,
      method_disclosed: analysis.method,
      baseline_minimum_samples: BASELINE_POLICY.minimumBaselineSamples,
      baseline_minimum_span_hours: 24,
      current_minimum_samples: BASELINE_POLICY.minimumCurrentSamples,
    },
    root_cause_steps: root.steps,
    root_cause_signals: root.signals,
    actual_vs_predicted: analysis.chart,
    display_lines: { en: displayEn, bn: displayBn },
    ...extraFacts,
  };
  return buildEvidencePacket({
    packetId,
    findingId,
    finding,
    targetId: representative?.target_id || null,
    baseline: analysis.baseline,
    currentMedian: analysis.currentMedian,
    sampleCount: analysis.currentSampleCount,
    source: representative?.probe_source || 'local_calculation',
    method: representative?.method || 'local_calculation',
    executionLocation: representative?.execution_location || 'cloud_probe',
    observationPeriod: {
      start: analysis.currentRows[0] ? resultTime(analysis.currentRows[0]) : analysis.baseline?.window_start ?? null,
      end: analysis.currentRows.at(-1) ? resultTime(analysis.currentRows.at(-1)) : now,
    },
    dataQuality: lowestQuality(group, group.length ? 'ESTIMATED' : 'INFERRED'),
    executionState: group.length ? 'SUCCESS' : 'NOT_SUPPORTED',
    confidence,
    evidenceIds: evidenceIds('monitoring_results', group),
    candidateCauses: analysis.anomaly ? root.candidate_causes : [],
    recommendedNextTest: analysis.anomaly
      ? { tool_id: 'traceroute', reason: 'A traceroute would show which hop the latency appears at; it requires the Local Agent and user action.' }
      : insufficient
        ? { tool_id: 'https_rtt', reason: 'Collect more stored latency measurements to meet the baseline minimums.' }
        : null,
    recommendations,
    facts,
    createdAt: now,
  });
}

export function buildLatencyPacket({ packetId, findingId, results = [], incidents = [], targetId = null, now = Date.now(), kind = 'latency_analysis', questionFamily = 'explanation' }) {
  const analysis = analyzeLatency({ results, targetId, now });
  return packetFromAnalysis({ packetId, findingId, analysis, results, incidents, kind, questionFamily, now });
}

export function buildIncidentPacket({ packetId, incident, results = [], incidents = [], now = Date.now() }) {
  const targetResults = results.filter((r) => r.target_id === incident.target_id).sort((a, b) => resultTime(a) - resultTime(b));
  const failures = targetResults.filter((r) => isFailure(r) && resultTime(r) <= (incident.last_transition_at || now));
  const lastSuccess = [...targetResults].reverse().find((r) => isSuccess(r) && resultTime(r) < incident.started_at) || null;
  const overlapping = incidents.filter((i) => i.id !== incident.id && i.status !== 'resolved'
    && (i.started_at || 0) <= (incident.last_transition_at || now)
    && (!i.resolved_at || i.resolved_at >= incident.started_at));
  const analysis = analyzeLatency({ results, targetId: incident.target_id, now });
  const root = rootCauseAnalysis({ analysis, results, incidents, targetId: incident.target_id });
  const timeline = parseJson(incident.timeline_json, []);
  const failureClasses = [...new Set(failures.map((r) => cleanText(r.error_code || r.execution_state, 80)))];
  const representative = failures.at(-1) || targetResults.at(-1) || null;
  const displayEn = [
    `Incident status is ${cleanText(incident.status, 80)}; stored failure count is ${incident.failure_count ?? failures.length}.`,
    `Stored failed checks in scope: ${failures.length}. Overlapping open incidents: ${overlapping.length}.`,
  ];
  const displayBn = [
    `Incident-এর status ${cleanText(incident.status, 80)}; stored failure count ${toBanglaDigits(incident.failure_count ?? failures.length)}।`,
    `Scope-এ stored failed check: ${toBanglaDigits(failures.length)}। Overlapping open incident: ${toBanglaDigits(overlapping.length)}।`,
  ];
  return buildEvidencePacket({
    packetId,
    findingId: incident.id,
    finding: incident.status === 'resolved' ? 'Incident explanation from stored evidence' : 'Open incident explanation from stored evidence',
    targetId: incident.target_id,
    baseline: analysis.baseline,
    currentMedian: analysis.currentMedian,
    sampleCount: Math.max(analysis.currentSampleCount, failures.length),
    source: representative?.probe_source || 'local_calculation',
    method: representative?.method || 'local_calculation',
    executionLocation: representative?.execution_location || 'cloud_probe',
    observationPeriod: { start: incident.started_at, end: incident.resolved_at || incident.last_transition_at || now },
    dataQuality: lowestQuality(targetResults, 'INFERRED'),
    executionState: incident.status === 'resolved' ? 'SUCCESS' : 'FAILED',
    confidence: failures.length >= 2 ? 'Confirmed observation' : 'Insufficient evidence',
    evidenceIds: [
      { table: 'incidents', row_id: incident.id },
      ...evidenceIds('monitoring_results', [...failures, ...(lastSuccess ? [lastSuccess] : [])]),
      ...evidenceIds('incidents', overlapping, 10),
    ],
    candidateCauses: root.candidate_causes,
    recommendedNextTest: root.signals.dns_failure_count
      ? { tool_id: 'dns_lookup', reason: 'Measure DNS resolution to discriminate a resolver problem from a target outage.' }
      : { tool_id: 'traceroute', reason: 'A traceroute would show where the path fails; it requires the Local Agent and user action.' },
    recommendations: recommendationsFor({ analysis, rootCause: root }),
    facts: {
      kind: 'incident_explanation',
      question_family: 'explanation',
      incident: {
        status: cleanText(incident.status, 80),
        severity: incident.severity ? cleanText(incident.severity, 80) : null,
        failure_count: incident.failure_count ?? failures.length,
        failed_check_count: failures.length,
        overlapping_open_incident_count: overlapping.length,
        failure_classes: failureClasses,
        last_success_at: lastSuccess ? resultTime(lastSuccess) : null,
        timeline_states: Array.isArray(timeline) ? timeline.map((t) => cleanText(t.state, 80)).filter(Boolean) : [],
      },
      analysis: {
        enough_baseline: analysis.enoughBaseline,
        enough_current: analysis.enoughCurrent,
        anomaly: analysis.anomaly,
        anomaly_threshold_ms: analysis.anomalyThresholdMs,
        ratio_to_baseline: analysis.ratioToBaseline,
        method_disclosed: analysis.method,
      },
      root_cause_steps: root.steps,
      root_cause_signals: root.signals,
      actual_vs_predicted: analysis.chart,
      display_lines: { en: displayEn, bn: displayBn },
    },
    errorInfo: representative?.error_message || representative?.error_code || null,
    createdAt: now,
  });
}

export function buildAlertSummaryPacket({ packetId, findingId, alerts = [], alertRules = [], results = [], from = null, to = null, now = Date.now() }) {
  const summary = summarizeAlerts({ alerts, alertRules, results, from, to });
  const recommendations = recommendationsFor({ alertSummary: summary });
  const displayEn = summary.alert_count
    ? [`${summary.alert_count} alerts in the period: ${summary.active_count} active and ${summary.resolved_count} resolved.`,
      `Alerts group into ${summary.incident_group_count} incident group(s) and ${summary.target_group_count} target group(s).`]
    : ['No alerts in this period. This is not a claim that everything is healthy.'];
  const displayBn = summary.alert_count
    ? [`এই সময়ে ${toBanglaDigits(summary.alert_count)}টি alert: ${toBanglaDigits(summary.active_count)}টি active এবং ${toBanglaDigits(summary.resolved_count)}টি resolved।`,
      `Alert-গুলো ${toBanglaDigits(summary.incident_group_count)}টি incident group এবং ${toBanglaDigits(summary.target_group_count)}টি target group-এ ভাগ হয়।`]
    : ['এই সময়ে কোনো alert নেই। এর মানে সবকিছু healthy—এমন দাবি করা হচ্ছে না।'];
  return buildEvidencePacket({
    packetId,
    findingId,
    finding: summary.alert_count ? 'Alert summary from stored alerts' : 'No alerts in this period',
    targetId: summary.most_affected_target_id,
    sampleCount: summary.alert_count,
    source: 'local_calculation',
    method: 'local_calculation',
    executionLocation: 'cloud_probe',
    observationPeriod: { start: from ?? summary.first_at, end: to ?? summary.last_at ?? null },
    dataQuality: 'ESTIMATED',
    executionState: 'SUCCESS',
    confidence: 'Confirmed observation',
    evidenceIds: evidenceIds('alerts', alerts),
    candidateCauses: [],
    recommendedNextTest: null,
    recommendations,
    facts: {
      kind: 'alert_summary',
      question_family: 'summary',
      alert_summary: summary,
      display_lines: { en: displayEn, bn: displayBn },
    },
    coverage: {
      sample_count: summary.coverage_result_count,
      source: 'Local Calculation',
      method: 'Local Calculation',
      statement_en: summary.coverage_result_count
        ? `Based on ${summary.alert_count} stored alerts and ${summary.coverage_result_count} stored results in the period.`
        : `Based on ${summary.alert_count} stored alerts; monitoring coverage is unknown because no stored results are in the period.`,
      statement_bn: summary.coverage_result_count
        ? `${toBanglaDigits(summary.alert_count)}টি stored alert এবং ${toBanglaDigits(summary.coverage_result_count)}টি stored result-এর ভিত্তিতে।`
        : `${toBanglaDigits(summary.alert_count)}টি stored alert-এর ভিত্তিতে; এই সময়ে stored result না থাকায় monitoring coverage জানা নেই।`,
    },
    createdAt: now,
  });
}

export function classifyQuestion(question = '') {
  const q = normalizeDigits(question).toLowerCase();
  if (/(alert|সতর্ক|অ্যালার্ট)/i.test(q) && /(summar|digest|today|week|সারাংশ|আজ|সপ্তাহ)/i.test(q)) return 'summary';
  if (/(trend|improv|worsen|getting worse|getting better|প্রবণতা|খারাপ হচ্ছে|ভালো হচ্ছে)/i.test(q)) return 'trend';
  if (/(recommend|what should|fix|configure|dns change|পরামর্শ|কী করব|কি করব|ঠিক কর)/i.test(q)) return 'recommendation';
  if (/(why|slow|latency|cause|problem|কেন|ধীর|সমস্যা|কারণ)/i.test(q)) return 'explanation';
  if (/(compare|worse than|better than|last week|previous|তুলনা|আগের|গত সপ্তাহ)/i.test(q)) return 'comparison';
  if (/(when|last fail|history|failed before|কখন|শেষ.*fail|ইতিহাস)/i.test(q)) return 'history';
  if (/(down|up|status|online|offline|চালু|বন্ধ|অবস্থা)/i.test(q)) return 'status';
  if (/(alert|সতর্ক|অ্যালার্ট)/i.test(q)) return 'summary';
  return 'unsupported';
}

export function buildQuestionPacket({ packetId, findingId, question, results = [], incidents = [], alerts = [], alertRules = [], targetId = null, now = Date.now() }) {
  const family = classifyQuestion(question);
  if (family === 'summary') {
    return buildAlertSummaryPacket({ packetId, findingId, alerts, alertRules, results, now });
  }
  if (family === 'trend') {
    const trend = trendAnalysis({ results, targetId, now });
    const analysis = analyzeLatency({ results, targetId, now });
    const packet = packetFromAnalysis({
      packetId, findingId, analysis, results, incidents, kind: 'trend_analysis', questionFamily: family, now,
      includeRootCause: false,
      extraFacts: { trend },
    });
    packet.facts.display_lines.en.push(`Trend direction is ${trend.direction.replaceAll('_', ' ')} from ${trend.sample_count} samples; no forecast is offered.`);
    packet.facts.display_lines.bn.push(`Trend direction ${trend.direction.replaceAll('_', ' ')}, ${toBanglaDigits(trend.sample_count)}টি sample থেকে; কোনো forecast দেওয়া হয়নি।`);
    packet.allowed_numbers = dedupeAllowed([...packet.allowed_numbers, ...collectAllowedNumbers({ trend })]);
    return packet;
  }
  if (family === 'status' || family === 'history' || family === 'comparison') {
    const scoped = results.filter((r) => !targetId || r.target_id === targetId).sort((a, b) => resultTime(a) - resultTime(b));
    const latest = scoped.at(-1) || null;
    const failures = scoped.filter(isFailure);
    const successes = scoped.filter(isSuccess);
    const openIncidents = incidents.filter((i) => i.status !== 'resolved' && (!targetId || i.target_id === targetId));
    const analysis = analyzeLatency({ results, targetId, now });
    const facts = {
      kind: `${family}_answer`,
      question_family: family,
      status: {
        stored_result_count: scoped.length,
        success_count: successes.length,
        failure_count: failures.length,
        open_incident_count: openIncidents.length,
        latest_state: latest?.execution_state || null,
        latest_latency_ms: latest?.latency_ms ?? null,
        last_failure_at: failures.at(-1) ? resultTime(failures.at(-1)) : null,
        last_success_at: successes.at(-1) ? resultTime(successes.at(-1)) : null,
      },
      comparison: family === 'comparison' ? {
        baseline_median_ms: analysis.baseline?.median_ms ?? null,
        current_median_ms: analysis.currentMedian,
        ratio_to_baseline: analysis.ratioToBaseline,
        enough_baseline: analysis.enoughBaseline,
        enough_current: analysis.enoughCurrent,
      } : null,
      display_lines: {
        en: scoped.length
          ? [`Latest stored state is ${latest.execution_state}; ${successes.length} successful and ${failures.length} failed stored results are in scope.`,
            `${openIncidents.length} open incident(s) are in scope.`]
          : ['Insufficient evidence: no stored results are in scope.'],
        bn: scoped.length
          ? [`সর্বশেষ stored state ${latest.execution_state}; scope-এ ${toBanglaDigits(successes.length)}টি successful এবং ${toBanglaDigits(failures.length)}টি failed stored result আছে।`,
            `Scope-এ ${toBanglaDigits(openIncidents.length)}টি open incident আছে।`]
          : ['পর্যাপ্ত প্রমাণ নেই: scope-এ কোনো stored result নেই।'],
      },
    };
    return buildEvidencePacket({
      packetId,
      findingId,
      finding: scoped.length ? 'Stored status from measurement evidence' : 'Insufficient evidence for stored status',
      targetId: targetId || latest?.target_id || null,
      baseline: analysis.baseline,
      currentMedian: analysis.currentMedian,
      sampleCount: scoped.length,
      source: latest?.probe_source || 'local_calculation',
      method: latest?.method || 'local_calculation',
      executionLocation: latest?.execution_location || 'cloud_probe',
      observationPeriod: { start: scoped[0] ? resultTime(scoped[0]) : null, end: latest ? resultTime(latest) : null },
      dataQuality: lowestQuality(scoped, 'INFERRED'),
      executionState: latest?.execution_state || 'NOT_SUPPORTED',
      confidence: scoped.length ? 'Confirmed observation' : 'Insufficient evidence',
      evidenceIds: evidenceIds('monitoring_results', scoped),
      candidateCauses: [],
      recommendedNextTest: scoped.length ? null : { tool_id: 'https_rtt', reason: 'Run a measurement to create stored evidence.' },
      recommendations: recommendationsFor({ analysis }),
      facts,
      errorInfo: latest?.error_message || latest?.error_code || null,
      createdAt: now,
    });
  }
  if (family === 'explanation' || family === 'recommendation') {
    return buildLatencyPacket({ packetId, findingId, results, incidents, targetId, now, kind: family === 'recommendation' ? 'configuration_recommendation' : 'root_cause_explanation', questionFamily: family });
  }
  return buildEvidencePacket({
    packetId,
    findingId,
    finding: 'Insufficient evidence for this question family',
    targetId,
    sampleCount: 0,
    source: 'local_calculation',
    method: 'local_calculation',
    executionLocation: 'cloud_probe',
    observationPeriod: { start: null, end: null },
    dataQuality: 'INFERRED',
    executionState: 'NOT_SUPPORTED',
    confidence: 'Insufficient evidence',
    evidenceIds: [],
    candidateCauses: [],
    recommendedNextTest: { tool_id: 'https_rtt', reason: 'Run a supported measurement first, then ask about its stored evidence.' },
    recommendations: [{
      id: 'use_supported_question',
      text_en: 'Ask about status, comparison, history, explanation, trend, recommendations, or alert summary from stored evidence.',
      text_bn: 'Stored evidence থেকে status, comparison, history, explanation, trend, recommendation বা alert summary সম্পর্কে জিজ্ঞাসা করুন।',
      action: 'none_automatic',
    }],
    facts: {
      kind: 'refusal',
      question_family: 'unsupported',
      display_lines: {
        en: ['Insufficient evidence: this question is outside the supported evidence families, so no free-form answer is invented.'],
        bn: ['পর্যাপ্ত প্রমাণ নেই: এই প্রশ্ন supported evidence family-র বাইরে, তাই free-form উত্তর বানানো হয়নি।'],
      },
    },
    createdAt: now,
  });
}

export function renderEngineA(packet, language = 'en') {
  const bn = language === 'bn';
  const lines = [];
  lines.push(bn ? packet.facts?.display_lines?.bn?.join(' ') : packet.facts?.display_lines?.en?.join(' '));
  if (!lines[0]) lines[0] = packet.finding;
  lines.push(bn ? packet.coverage.statement_bn : packet.coverage.statement_en);
  lines.push(bn
    ? `Confidence: ${CONFIDENCE_BN[packet.confidence]}। Source: ${packet.source}; Method: ${packet.method}; Quality: ${packet.data_quality}; State: ${packet.execution_state}।`
    : `Confidence: ${packet.confidence}. Source: ${packet.source}; Method: ${packet.method}; Quality: ${packet.data_quality}; State: ${packet.execution_state}.`);
  if (packet.candidate_causes.length) {
    const causes = packet.candidate_causes.map((c) => bn ? c.cause_bn : c.cause).join(', ');
    lines.push(bn ? `সম্ভাব্য কারণ: ${causes}।` : `Candidate causes: ${causes}.`);
  }
  if (packet.recommendations?.length) {
    lines.push(packet.recommendations.map((r) => bn ? r.text_bn : r.text_en).join(' '));
  }
  if (packet.recommended_next_test) {
    lines.push(bn
      ? `পরবর্তী test: ${packet.recommended_next_test.tool_id}। এটি user-এর পদক্ষেপ; AI নিজে শুরু করে না।`
      : `Recommended next test: ${packet.recommended_next_test.tool_id}. ${packet.recommended_next_test.reason}`);
  }
  return lines.filter(Boolean).join('\n');
}

export function renderAiAnswerHtml({ packet, engineAText, engineBText = null, engineLabel, language = 'en' }) {
  const bn = language === 'bn';
  const causes = packet.candidate_causes.map((c) => `<li><strong>${escapeHtml(bn ? c.cause_bn : c.cause)}</strong> — ${escapeHtml(bn ? CONFIDENCE_BN[c.confidence] : c.confidence)}<br>${escapeHtml(c.evidence_for)}<br>${escapeHtml(c.evidence_against)}</li>`).join('');
  return `<section class="ai-answer"><p class="ai-engine-label">${escapeHtml(engineLabel)}</p>`
    + `<h3>${escapeHtml(packet.finding)}</h3>`
    + `<p>${escapeHtml(engineAText).replaceAll('\n', '<br>')}</p>`
    + (engineBText ? `<p class="ai-engine-b">${escapeHtml(engineBText).replaceAll('\n', '<br>')}</p>` : '')
    + (causes ? `<ul>${causes}</ul>` : '')
    + `<p class="ai-truth">${escapeHtml(packet.source)} · ${escapeHtml(packet.method)} · ${escapeHtml(packet.data_quality)} · ${escapeHtml(packet.execution_state)} · ${escapeHtml(bn ? CONFIDENCE_BN[packet.confidence] : packet.confidence)}</p></section>`;
}
