/**
 * FS AI NetMonitor — SNMP collector START, server side only (P5-T20).
 * Phase 5 engine build, Round 2 (2026-12-09). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call. No D1 database, no wrangler command.
 *
 * This is the policy + validation + job wiring only. There is NO network
 * code, NO SNMP library, NO credential storage, and NO device discovery
 * here — the collector START is the policy, the job validation, and the
 * result schema. Depth (#22/#23/#25/#27) is Phase 6.
 *
 * Sources:
 * - Policy: D-EB-12 (a) [DELEGATED] 2026-12-09 — v3-first; v2c only with
 *   explicit per-device opt-in (Roadmap OD-17 stated position, adopted).
 * - Credential rule: P4-T12 line 146 — "SNMP credentials are agent-side
 *   only and never sent to the API (DB §9.4); any payload_json
 *   containing a key matching *community*, *password*, *secret*, *auth*
 *   is rejected at the API layer." (The bundle's "P4-T05 §9.4" pointer
 *   is the same rule via DB §9.4; the in-file text is P4-T12 line 146.)
 *   Also H-04 (design-notes/H-04_DEVICE_CREDENTIAL_STORAGE_AND_ENDPOINTS.md).
 * - Agent reality: agent/snmp.go implements SNMPv2c GET only, with a
 *   self-contained BER codec and the community string from agent-side
 *   config only (never from a job, never from the UI, never logged);
 *   "SNMPv3 is not implemented in this build" (snmp.go header;
 *   TOOLS_NOTES.md line 162). The server policy is v3-first, but a v3
 *   job dispatched today cannot execute on agent v0.2.0 — that gap is
 *   recorded in SNMP_POLICY.agentV3Implemented and surfaced as a
 *   limitation on every v3 dispatch, not hidden.
 * - OID allowlist: agent/jobs.go allowedOID() — the closed allowlist
 *   (system 1.3.6.1.2.1.1.x, interfaces .2.2.1.x, IP/TCP/UDP stats
 *   .4/.6/.7, host resources .25.2/.25.3). An OID outside it is never
 *   polled.
 * - Job parameter rules: agent/jobs.go snmp_poll case — target
 *   required; port 1-65535; oids explicit list, max 20; timeout
 *   1000-10000 ms; scope-checked.
 * - Result shape: agent/probes_native.go probeSNMP — SUCCESS value
 *   {target, port, results, snmp_version}; failure value
 *   {target, port, oids}; each result entry {oid, value, type} decoded
 *   by snmp.go parseSNMPResponse (berDecodeValue types: integer,
 *   string, oid, ip_address, counter32, gauge32, timeticks, counter64,
 *   null, no_such_object, no_such_instance, end_of_mib_view, unknown).
 * - S-2 limitation (D-EB-8 (b)): #27 certificate depth is a platform
 *   limitation — getPeerCertificate is NOT implemented (S-1.17) — and
 *   is not built here.
 */

// --- Credential-key rule (P4-T12 line 146) --------------------------------
// Any key matching *community* / *password* / *secret* / *auth*
// (case-insensitive substring) is a credential key and is rejected.
// The rule is applied to the key as written, so 'snmpCommunity',
// 'authPassword' and 'community_string' all match; a key such as
// 'author' also matches '*auth*' — that is the rule as written, and
// the matcher reports the exact key path so the rejection is auditable.
// CREDENTIAL_KEY_EXACT is a small documented extension beyond P4-T12:
// bare credential field names that carry a secret even though they
// match none of the four patterns.
export const CREDENTIAL_KEY_PATTERNS = Object.freeze(['community', 'password', 'secret', 'auth']);
export const CREDENTIAL_KEY_EXACT = Object.freeze(
  new Set(['token', 'api_key', 'apikey', 'private_key', 'credential', 'credentials']),
);

export function isCredentialKey(key) {
  const lower = String(key).toLowerCase();
  if (CREDENTIAL_KEY_EXACT.has(lower)) return true;
  return CREDENTIAL_KEY_PATTERNS.some((p) => lower.includes(p));
}

// Recursively finds credential keys in a value. Returns dotted paths
// (array indices as [n]) in first-seen order; [] = clean. Non-objects
// yield []. Cyclic input is guarded by a seen-set (defensive; payloads
// from JSON cannot cycle, but a caller may pass a live object).
export function findCredentialKeys(value, base = '', seen = new Set()) {
  const hits = [];
  if (typeof value !== 'object' || value === null) return hits;
  if (seen.has(value)) return hits;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item, i) => {
      hits.push(...findCredentialKeys(item, `${base}[${i}]`, seen));
    });
    return hits;
  }
  for (const [key, child] of Object.entries(value)) {
    const path = base ? `${base}.${key}` : key;
    if (isCredentialKey(key)) hits.push(path);
    hits.push(...findCredentialKeys(child, path, seen));
  }
  return hits;
}

// --- Policy (D-EB-12 (a) [DELEGATED]) --------------------------------------
export const SNMP_POLICY = Object.freeze({
  versionDefault: 'v3',
  v2cRequiresExplicitPerDeviceOptIn: true,
  v2cOptInScope: 'per-device',
  credentials: 'agent-side only; never in any D1 table, never in payload_json, never in results',
  credentialRule: 'P4-T12 line 146 (DB §9.4)',
  policySource: 'D-EB-12 (a) [DELEGATED] 2026-12-09 (Roadmap OD-17 stated position, adopted)',
  // Agent reality (snmp.go): v2c GET only. The policy is v3-first; the
  // agent cannot execute v3 yet, so v3 jobs are policy-allowed but
  // execution-limited until the agent gains v3 (Phase 6).
  agentImplementedVersions: Object.freeze(['v2c']),
  agentV3Implemented: false,
  agentImplementation: 'SNMPv2c GET only, self-contained BER codec (agent/snmp.go); community from agent-side config only',
  maxOidsPerJob: 20,
  depthPhase6: Object.freeze(['#22', '#23', '#25', '#27']),
  certificateDepthLimitation: 'S-2: getPeerCertificate NOT implemented (S-1.17); #27 certificate depth is a platform limitation, not built here.',
});

// --- OID allowlist (agent/jobs.go allowedOID, exact) -----------------------
export const SNMP_OID_ALLOWLIST_PREFIXES = Object.freeze([
  '1.3.6.1.2.1.1.',
  '1.3.6.1.2.1.2.2.1.',
  '1.3.6.1.2.1.4.',
  '1.3.6.1.2.1.6.',
  '1.3.6.1.2.1.7.',
  '1.3.6.1.2.1.25.2.',
  '1.3.6.1.2.1.25.3.',
]);

export function isAllowedOid(oid) {
  return typeof oid === 'string' && SNMP_OID_ALLOWLIST_PREFIXES.some((p) => oid.startsWith(p));
}

// SNMP value types the agent can decode (snmp.go berDecodeValue).
export const SNMP_VALUE_TYPES = Object.freeze([
  'integer', 'string', 'oid', 'ip_address', 'counter32', 'gauge32',
  'timeticks', 'counter64', 'null', 'no_such_object', 'no_such_instance',
  'end_of_mib_view', 'unknown',
]);

// --- Job validation --------------------------------------------------------
// Validates one snmp_poll job against the device record.
// `job`: { jobType: 'snmp_poll', parameters?: { target, port, oids,
//   timeout_ms, snmp_version | version } }.
// `device`: the target row's device record — { id?, target?, address?,
//   snmpVersion?, snmpV2cOptIn?: boolean, snmpOptIn?: { v2c?: boolean,
//   version?: 'v2c' | 'v3' } }. The v2c opt-in is per-device (D-EB-12
//   (a)); there is no org-wide or global v2c opt-in.
// Returns { decision: 'allowed' | 'rejected', reason, version,
//   limitation? }. v3 is the default and is policy-allowed; the
// limitation field records that agent v0.2.0 cannot execute v3 yet.
export function validateSnmpJob({ job, device = null }) {
  const jobType = job?.jobType ?? job?.job_type;
  if (jobType !== 'snmp_poll') {
    return { decision: 'rejected', reason: `not an snmp_poll job (job type ${jobType ?? 'missing'}).`, version: null };
  }
  const params = job?.parameters ?? job?.payload ?? {};
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    return { decision: 'rejected', reason: 'snmp_poll parameters must be an object.', version: null };
  }
  // Credentials may never ride in a job payload (P4-T12 line 146).
  const credHits = findCredentialKeys(params);
  if (credHits.length > 0) {
    return { decision: 'rejected', reason: `job parameters contain credential key(s): ${credHits.join(', ')}.`, version: null };
  }
  const target = params.target ?? device?.target ?? device?.address ?? null;
  if (typeof target !== 'string' || target === '') {
    return { decision: 'rejected', reason: 'snmp_poll requires a device target.', version: null };
  }
  if (params.port !== undefined && (!Number.isInteger(params.port) || params.port < 1 || params.port > 65535)) {
    return { decision: 'rejected', reason: 'port must be an integer in 1-65535.', version: null };
  }
  if (params.timeout_ms !== undefined && (!Number.isInteger(params.timeout_ms) || params.timeout_ms < 1000 || params.timeout_ms > 10000)) {
    return { decision: 'rejected', reason: 'timeout_ms must be an integer in 1000-10000.', version: null };
  }
  const oids = params.oids;
  if (!Array.isArray(oids) || oids.length === 0) {
    return { decision: 'rejected', reason: 'oids explicit list is required.', version: null };
  }
  if (oids.length > SNMP_POLICY.maxOidsPerJob) {
    return { decision: 'rejected', reason: `oids max ${SNMP_POLICY.maxOidsPerJob} per job.`, version: null };
  }
  for (const oid of oids) {
    if (!isAllowedOid(oid)) {
      return { decision: 'rejected', reason: `OID outside allowlist: ${oid}.`, version: null };
    }
  }
  const version = params.snmp_version ?? params.version ?? device?.snmpVersion ?? SNMP_POLICY.versionDefault;
  if (version !== 'v3' && version !== 'v2c') {
    return { decision: 'rejected', reason: `unsupported SNMP version: ${version}.`, version: null };
  }
  if (version === 'v2c') {
    const optIn = device?.snmpV2cOptIn === true
      || device?.snmpOptIn?.v2c === true
      || device?.snmpOptIn?.version === 'v2c';
    if (!optIn) {
      return {
        decision: 'rejected',
        reason: 'SNMPv2c requires explicit per-device opt-in (D-EB-12 (a)); no opt-in record for this device.',
        version,
      };
    }
    return { decision: 'allowed', reason: 'SNMPv2c with explicit per-device opt-in.', version };
  }
  // v3 (default): policy-allowed. Execution limitation recorded, not hidden.
  return {
    decision: 'allowed',
    reason: 'SNMPv3 (default, v3-first policy).',
    version,
    limitation: 'Agent v0.2.0 implements SNMPv2c GET only (snmp.go); SNMPv3 is not implemented in the agent, so a v3 job dispatched now will be refused agent-side as NOT_SUPPORTED. v3 execution is Phase 6 work.',
  };
}

// --- Payload validation (P4-T12 line 146) ----------------------------------
// Rejects any payload containing a credential key. `payload` is the
// job's payload_json object (or any result value). Returns
// { valid, problems } (validate.mjs convention).
export function validateSnmpPayload({ payload }) {
  const problems = [];
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return { valid: false, problems: [{ field: 'payload', message: 'payload must be a JSON object.' }] };
  }
  for (const hit of findCredentialKeys(payload)) {
    problems.push({
      field: hit,
      message: `payload must not contain a credential key (${hit}); SNMP credentials are agent-side only and never sent to the API (P4-T12 line 146).`,
    });
  }
  return { valid: problems.length === 0, problems };
}

// --- Result schema + validation --------------------------------------------
// The result shape the server accepts from the agent for snmp_poll
// (agent/probes_native.go probeSNMP): method 'snmp', the OIDs polled,
// their values, and latency. SNMP_RESULT_SCHEMA is the descriptor;
// validateSnmpResult enforces it.
export const SNMP_RESULT_SCHEMA = Object.freeze({
  jobType: 'snmp_poll',
  method: 'snmp',
  probeSource: 'local_agent',
  executionLocation: 'local_agent',
  requiredValueFields: Object.freeze(['target', 'port', 'results', 'snmp_version']),
  failureValueFields: Object.freeze(['target', 'port', 'oids']),
  resultEntryFields: Object.freeze(['oid', 'value', 'type']),
  oidAllowlistPrefixes: SNMP_OID_ALLOWLIST_PREFIXES,
  valueTypes: SNMP_VALUE_TYPES,
  latencyField: 'latency_ms',
  // Documentation example only (TEST-NET-1 address; no real device).
  exampleValue: Object.freeze({
    target: '192.0.2.1',
    port: 161,
    results: Object.freeze([{ oid: '1.3.6.1.2.1.1.3.0', value: 123456, type: 'timeticks' }]),
    snmp_version: 'v2c (read-only GET)',
  }),
});

export function validateSnmpResult({ result }) {
  const problems = [];
  if (typeof result !== 'object' || result === null || Array.isArray(result)) {
    return { valid: false, problems: [{ field: 'result', message: 'result must be an object.' }] };
  }
  if (result.method !== 'snmp') {
    problems.push({ field: 'method', message: `snmp_poll results must carry method snmp, not ${result.method}.` });
  }
  if (result.probe_source !== 'local_agent') {
    problems.push({ field: 'probe_source', message: `snmp_poll results must carry probe_source local_agent, not ${result.probe_source}.` });
  }
  if (result.execution_location !== undefined && result.execution_location !== 'local_agent') {
    problems.push({ field: 'execution_location', message: 'execution_location must be local_agent for a local_agent result.' });
  }
  if (result.data_quality === 'DEMO') {
    problems.push({ field: 'data_quality', message: 'data_quality DEMO is never stored by production code paths.' });
  }
  if (result.execution_state === 'SUCCESS' && (result.error_code || result.error_message)) {
    problems.push({ field: 'error_code', message: 'a SUCCESS row must not carry error_code/error_message.' });
  }
  if (result.execution_state !== undefined && result.execution_state !== 'SUCCESS' && !result.error_code) {
    problems.push({ field: 'error_code', message: 'a non-SUCCESS row must carry error_code.' });
  }
  if (result.latency_ms !== undefined && (typeof result.latency_ms !== 'number' || !Number.isFinite(result.latency_ms))) {
    problems.push({ field: 'latency_ms', message: 'latency_ms must be a number when present.' });
  }
  const value = result.value;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    problems.push({ field: 'value', message: 'value must be a JSON object.' });
  } else {
    for (const hit of findCredentialKeys(value)) {
      problems.push({ field: `value.${hit}`, message: `value must not contain a credential key (${hit}).` });
    }
    if (result.execution_state === 'SUCCESS' || result.execution_state === 'PARTIAL') {
      if (typeof value.target !== 'string' || value.target === '') {
        problems.push({ field: 'value.target', message: 'SUCCESS/PARTIAL snmp_poll result requires value.target (string).' });
      }
      if (!Number.isInteger(value.port)) {
        problems.push({ field: 'value.port', message: 'SUCCESS/PARTIAL snmp_poll result requires value.port (integer).' });
      }
      if (typeof value.snmp_version !== 'string' || value.snmp_version === '') {
        problems.push({ field: 'value.snmp_version', message: 'SUCCESS/PARTIAL snmp_poll result requires value.snmp_version (string).' });
      }
      if (!Array.isArray(value.results) || value.results.length === 0) {
        problems.push({ field: 'value.results', message: 'SUCCESS/PARTIAL snmp_poll result requires a non-empty value.results array.' });
      } else {
        value.results.forEach((entry, i) => {
          if (typeof entry !== 'object' || entry === null) {
            problems.push({ field: `value.results[${i}]`, message: 'each result entry must be an object.' });
            return;
          }
          if (!isAllowedOid(entry.oid)) {
            problems.push({ field: `value.results[${i}].oid`, message: `OID outside allowlist: ${entry.oid}.` });
          }
          if (!Object.hasOwn(entry, 'value')) {
            problems.push({ field: `value.results[${i}].value`, message: 'each result entry must carry a value key (null is allowed for noSuchObject).' });
          }
          if (typeof entry.type !== 'string' || !SNMP_VALUE_TYPES.includes(entry.type)) {
            problems.push({ field: `value.results[${i}].type`, message: `unknown SNMP value type: ${entry.type}.` });
          }
        });
      }
    } else if (result.execution_state === 'FAILED' || result.execution_state === 'TIMEOUT') {
      if (typeof value.target !== 'string' || value.target === '') {
        problems.push({ field: 'value.target', message: 'FAILED/TIMEOUT snmp_poll result requires value.target (string).' });
      }
      if (!Array.isArray(value.oids) || value.oids.length === 0) {
        problems.push({ field: 'value.oids', message: 'FAILED/TIMEOUT snmp_poll result requires value.oids (the OIDs attempted).' });
      }
    }
  }
  return { valid: problems.length === 0, problems };
}
