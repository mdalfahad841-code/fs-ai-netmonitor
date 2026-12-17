/**
 * FS AI NetMonitor — Measurement Truth System (P4-T11).
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call.
 * Binding free-tier limits (design constraints, not targets):
 *   Workers 100,000 requests/day (account-wide)
 *   D1 100,000 rows written/day (account-wide); D1 500 MB per database
 *   Workers AI 10,000 Neurons/day
 * Source: P4-T11 (Truth System spec), P4-T06 §9 (API §6), P4-T05 §4 (DB §8).
 * Every monitoring_results row carries all 8 truth fields; a result without
 * them cannot be inserted. Unknown stays null — never 0, never invented.
 */

// --- Vocabularies (exact; values outside these are rejected) ---
export const TRUTH_VOCAB = Object.freeze({
  probe_source: ['browser', 'cloud_probe', 'local_agent', 'external_probe', 'local_calculation'],
  execution_location: ['browser', 'cloud_probe', 'local_agent', 'external_probe'],
  method: ['https', 'http', 'dns_over_https', 'icmp', 'tcp_connect', 'tls_handshake', 'snmp', 'resource_timing', 'webrtc_ice', 'local_os_metric', 'ct_log', 'rdap', 'globalping'],
  data_quality: ['MEASURED', 'ESTIMATED', 'INFERRED', 'DEMO', 'STALE'],
  execution_state: ['SUCCESS', 'PARTIAL', 'FAILED', 'TIMEOUT', 'BLOCKED', 'PERMISSION_REQUIRED', 'AGENT_OFFLINE', 'RATE_LIMITED', 'NOT_SUPPORTED'],
  confidence: ['high', 'medium', 'low', 'none'],
});

// Capability labels per tool / execution path (P4-T11 §4).
export const CAPABILITY_LABELS = Object.freeze(['REAL', 'LOCAL', 'NEEDS AGENT', 'NEEDS BACKEND', 'UNSUPPORTED']);

// Tool #37 Malware URL Check is DISABLED until a trustworthy threat-
// intelligence source exists: no check row, no result row, no verdict ever.
export const DISABLED_TOOLS = Object.freeze(['malware_url_check']);

// Honesty rule §2.1: an HTTPS timing is NEVER method 'icmp'.
// Honesty rule §2.2: failed-probe share is 'failed_probes', NEVER
// 'packet_loss', unless method is 'icmp'. Tool #9 is 'Jitter & Failed Probes'.
export const TRUTH_FIELD_NAMES = Object.freeze([
  'probe_source', 'execution_location', 'method', 'measured_at',
  'data_quality', 'execution_state', 'confidence', 'error_code', 'error_message',
]);

// Confidence rule (P4-T11 §3 / API §6): fixed per sample count and outcome.
// 10+ samples with a defined method -> high; 2-9 -> medium;
// 1 sample or inferred -> low; any failed run -> none.
export function deriveConfidence({ sampleCount, dataQuality, executionState }) {
  if (executionState !== 'SUCCESS' && executionState !== 'PARTIAL') return 'none';
  if (dataQuality === 'INFERRED' || sampleCount <= 1) return 'low';
  if (sampleCount >= 10) return 'high';
  return 'medium';
}

// Validate a truth contract. Returns { ok: true, value } or
// { ok: false, errors: [...] }. Never throws on bad input.
// `checkType` (when given) enforces method compatibility (P4-T11 §2.5):
// a valid signature with a truth-contract violation returns 422 and the
// result is NOT stored.
export function validateTruth(input, { checkType = null } = {}) {
  const errors = [];
  if (typeof input !== 'object' || input === null) return { ok: false, errors: ['truth contract must be an object'] };

  for (const field of ['probe_source', 'execution_location', 'method', 'data_quality', 'execution_state', 'confidence']) {
    const value = input[field];
    if (value === undefined || value === null) {
      errors.push(`${field} is required`);
    } else if (!TRUTH_VOCAB[field].includes(value)) {
      errors.push(`${field} has an unknown value: ${String(value)}`);
    }
  }
  if (input.measured_at === undefined || input.measured_at === null) {
    errors.push('measured_at is required');
  } else if (!Number.isInteger(input.measured_at) || input.measured_at <= 0) {
    errors.push('measured_at must be a positive epoch-ms integer');
  }
  if (input.error_code !== undefined && input.error_code !== null && typeof input.error_code !== 'string') {
    errors.push('error_code must be a string or null');
  }
  if (input.error_message !== undefined && input.error_message !== null && typeof input.error_message !== 'string') {
    errors.push('error_message must be a string or null');
  }
  // Success rows carry no error info; failed rows must name the failure.
  if (input.execution_state === 'SUCCESS' && (input.error_code || input.error_message)) {
    errors.push('a SUCCESS row must not carry error_code/error_message');
  }
  if (input.execution_state && input.execution_state !== 'SUCCESS' && !input.error_code) {
    errors.push('a non-SUCCESS row must carry error_code');
  }
  // DEMO rows are never inserted by production code paths.
  if (input.data_quality === 'DEMO') {
    errors.push('data_quality DEMO is never stored by production code paths');
  }
  // Honesty rule §2.1: HTTPS timings are never ICMP.
  if (checkType === 'https_rtt' && input.method === 'icmp') {
    errors.push('an HTTPS timing is never method icmp');
  }
  if (checkType === 'http_status' && input.method === 'icmp') {
    errors.push('an HTTP status check is never method icmp');
  }
  // Honesty rule §2.2: packet_loss only from ICMP measurements. The
  // submitted result carries `value`; the stored row carries `value_json`
  // — the rule checks whichever shape is present.
  const valueObj = input.value_json !== undefined ? input.value_json : input.value;
  if (valueObj && typeof valueObj === 'object' && 'packet_loss' in valueObj && input.method !== 'icmp') {
    errors.push('packet_loss may only be reported when method is icmp; use failed_probes otherwise');
  }
  // Confidence must agree with the fixed rule (it is derived, not chosen).
  if (input.confidence && input.sample_count !== undefined) {
    const expected = deriveConfidence({
      sampleCount: input.sample_count,
      dataQuality: input.data_quality,
      executionState: input.execution_state,
    });
    if (input.confidence !== expected) {
      errors.push(`confidence must be ${expected} for ${input.sample_count} samples (${input.data_quality}/${input.execution_state}), not ${input.confidence}`);
    }
  }
  return errors.length === 0 ? { ok: true, value: input } : { ok: false, errors };
}

// Build a stored monitoring_results row's truth fields from a probe outcome.
// Unknown values stay null. `latencyMs` is null when the run failed or the
// check does not measure latency — never 0 as a stand-in for "unknown".
export function buildTruthFields({ probeSource, executionLocation, method, measuredAt, dataQuality, executionState, sampleCount = 1, successCount = null, errorCode = null, errorMessage = null }) {
  const confidence = deriveConfidence({ sampleCount, dataQuality, executionState });
  return {
    probe_source: probeSource,
    execution_location: executionLocation,
    method,
    measured_at: measuredAt,
    data_quality: dataQuality,
    execution_state: executionState,
    confidence,
    error_code: executionState === 'SUCCESS' ? null : errorCode,
    error_message: executionState === 'SUCCESS' ? null : errorMessage,
    sample_count: sampleCount,
    success_count: successCount === null ? (executionState === 'SUCCESS' ? sampleCount : 0) : successCount,
  };
}

// The API representation of a stored result (P4-T06 §9): the 8 fields with
// exactly these names, plus id/target/check/agent/latency/value/counts.
export function toApiResult(row) {
  return {
    id: row.id,
    target_id: row.target_id,
    check_id: row.check_id ?? null,
    agent_id: row.agent_id ?? null,
    probe_source: row.probe_source,
    execution_location: row.execution_location,
    method: row.method,
    measured_at: row.measured_at,
    data_quality: row.data_quality,
    execution_state: row.execution_state,
    confidence: row.confidence,
    error_info: row.error_code || row.error_message
      ? { code: row.error_code ?? null, message: row.error_message ?? null }
      : null,
    latency_ms: row.latency_ms ?? null, // null when unknown — never 0
    value: row.value_json ? safeJsonParse(row.value_json) : {},
    sample_count: row.sample_count,
    success_count: row.success_count,
  };
}

function safeJsonParse(text) {
  try { return JSON.parse(text); } catch { return {}; }
}
