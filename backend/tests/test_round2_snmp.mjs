#!/usr/bin/env node
/**
 * FS AI NetMonitor — Round 2 SNMP-start tests (P5-T20, #21 start only).
 * Phase 5 engine build, Round 2 (2026-12-09). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call. No D1 database, no wrangler command.
 *
 * Exercises backend/src/snmp.mjs (pure functions, no store, no network,
 * no SNMP library): the v3-first policy (D-EB-12 (a)), snmp_poll job
 * validation (device target + per-device v2c opt-in), payload rejection
 * of credential keys (P4-T12 line 146), and the snmp_poll result schema.
 *
 * No network, no credentials stored anywhere in this test: the only
 * credential-like strings are the key NAMES the rejection rule matches
 * (e.g. 'community'), used as test inputs to prove they are rejected.
 * Depth (#22/#23/#25/#27) is Phase 6, not tested here.
 */
import {
  SNMP_POLICY, SNMP_OID_ALLOWLIST_PREFIXES, SNMP_RESULT_SCHEMA,
  CREDENTIAL_KEY_PATTERNS, isCredentialKey, findCredentialKeys,
  validateSnmpJob, validateSnmpPayload, validateSnmpResult, isAllowedOid,
} from '../src/snmp.mjs';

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
function deepEq(a, b, label) {
  assert(JSON.stringify(a) === JSON.stringify(b), label, `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
}

const OID_SYS = '1.3.6.1.2.1.1.3.0'; // sysUpTime, in the allowlist
const OID_IF = '1.3.6.1.2.1.2.2.1.10.1'; // ifInOctets, in the allowlist
const OID_BAD = '1.3.6.1.4.1.99999.1.1.0'; // enterprise OID, outside the allowlist
const DEVICE = { id: 'tgt_device1', target: '192.168.1.5' };

function snmpJob(overrides = {}) {
  return {
    jobType: 'snmp_poll',
    parameters: { target: '192.168.1.5', port: 161, oids: [OID_SYS, OID_IF], timeout_ms: 5000, ...overrides },
  };
}
function snmpResult(overrides = {}) {
  return {
    probe_source: 'local_agent',
    execution_location: 'local_agent',
    method: 'snmp',
    measured_at: 1_700_000_000_000,
    data_quality: 'MEASURED',
    execution_state: 'SUCCESS',
    confidence: 'low',
    sample_count: 2,
    success_count: 2,
    latency_ms: 12,
    value: {
      target: '192.168.1.5', port: 161,
      results: [{ oid: OID_SYS, value: 123456, type: 'timeticks' }],
      snmp_version: 'v2c (read-only GET)',
    },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. Policy (D-EB-12 (a) [DELEGATED])
// ---------------------------------------------------------------------------
eq(SNMP_POLICY.versionDefault, 'v3', 'policy: v3 is the default (v3-first)');
assert(SNMP_POLICY.v2cRequiresExplicitPerDeviceOptIn === true, 'policy: v2c requires explicit per-device opt-in');
eq(SNMP_POLICY.v2cOptInScope, 'per-device', 'policy: v2c opt-in scope is per-device (no org-wide opt-in)');
assert(SNMP_POLICY.credentials.includes('agent-side only'), 'policy: credentials are agent-side only');
assert(SNMP_POLICY.agentV3Implemented === false, 'policy records: agent v0.2.0 does NOT implement SNMPv3 (snmp.go v2c-only)');
deepEq([...SNMP_POLICY.agentImplementedVersions], ['v2c'], 'policy: agent implements v2c only');
eq(SNMP_POLICY.maxOidsPerJob, 20, 'policy: max 20 OIDs per job (jobs.go)');
assert(SNMP_POLICY.certificateDepthLimitation.includes('getPeerCertificate'), 'policy records the S-2 certificate-depth limitation');
assert(Object.isFrozen(SNMP_POLICY), 'SNMP_POLICY is frozen');

// ---------------------------------------------------------------------------
// 2. validateSnmpJob: v3 default allowed (with the execution limitation)
// ---------------------------------------------------------------------------
{
  const r = validateSnmpJob({ job: snmpJob(), device: DEVICE });
  eq(r.decision, 'allowed', 'v3 default job allowed');
  eq(r.version, 'v3', 'v3 default job reports version v3');
  assert(typeof r.limitation === 'string' && r.limitation.includes('SNMPv3 is not implemented'), 'v3 allowed job carries the agent-v3 limitation note (not hidden)', r.limitation);
  const r2 = validateSnmpJob({ job: snmpJob({ snmp_version: 'v3' }), device: DEVICE });
  eq(r2.decision, 'allowed', 'explicit v3 job allowed');
}

// ---------------------------------------------------------------------------
// 3. validateSnmpJob: v2c without opt-in rejected, with opt-in allowed
// ---------------------------------------------------------------------------
{
  const noOpt = validateSnmpJob({ job: snmpJob({ snmp_version: 'v2c' }), device: DEVICE });
  eq(noOpt.decision, 'rejected', 'v2c without opt-in rejected');
  assert(noOpt.reason.includes('opt-in'), 'v2c rejection names the missing opt-in', noOpt.reason);
  const optBool = validateSnmpJob({ job: snmpJob({ snmp_version: 'v2c' }), device: { ...DEVICE, snmpV2cOptIn: true } });
  eq(optBool.decision, 'allowed', 'v2c with snmpV2cOptIn true allowed');
  eq(optBool.version, 'v2c', 'v2c opt-in job reports version v2c');
  const optObj = validateSnmpJob({ job: snmpJob({ snmp_version: 'v2c' }), device: { ...DEVICE, snmpOptIn: { v2c: true } } });
  eq(optObj.decision, 'allowed', 'v2c with snmpOptIn.v2c true allowed');
  const optVer = validateSnmpJob({ job: snmpJob({ snmp_version: 'v2c' }), device: { ...DEVICE, snmpOptIn: { version: 'v2c' } } });
  eq(optVer.decision, 'allowed', 'v2c with snmpOptIn.version v2c allowed');
  // An opt-in for a DIFFERENT device does not transfer: the device
  // record passed here has no opt-in, so the job is rejected.
  const otherDevice = validateSnmpJob({ job: snmpJob({ snmp_version: 'v2c' }), device: { id: 'tgt_other', target: '192.168.1.9' } });
  eq(otherDevice.decision, 'rejected', 'v2c opt-in is per-device: a device without its own opt-in record is rejected');
  // An explicit false is not an opt-in.
  const optFalse = validateSnmpJob({ job: snmpJob({ snmp_version: 'v2c' }), device: { ...DEVICE, snmpV2cOptIn: false } });
  eq(optFalse.decision, 'rejected', 'v2c with snmpV2cOptIn false rejected');
}

// ---------------------------------------------------------------------------
// 4. validateSnmpJob: job-shape rejections (jobs.go snmp_poll case)
// ---------------------------------------------------------------------------
eq(validateSnmpJob({ job: { jobType: 'icmp_ping', parameters: { target: '192.168.1.5' } }, device: DEVICE }).decision, 'rejected', 'non-snmp_poll job rejected');
eq(validateSnmpJob({ job: snmpJob({ target: undefined }), device: { id: 'tgt_x' } }).decision, 'rejected', 'snmp_poll without a device target rejected');
{
  // target taken from the device record when the job omits it.
  const r = validateSnmpJob({ job: { jobType: 'snmp_poll', parameters: { oids: [OID_SYS] } }, device: DEVICE });
  eq(r.decision, 'allowed', 'snmp_poll target may come from the device record');
  eq(validateSnmpJob({ job: snmpJob({ oids: [] }), device: DEVICE }).decision, 'rejected', 'snmp_poll with empty oids rejected');
  eq(validateSnmpJob({ job: snmpJob({ oids: Array(21).fill(OID_SYS) }), device: DEVICE }).decision, 'rejected', 'snmp_poll with 21 oids rejected (max 20)');
  eq(validateSnmpJob({ job: snmpJob({ oids: [OID_BAD] }), device: DEVICE }).decision, 'rejected', 'snmp_poll with an OID outside the allowlist rejected');
  eq(validateSnmpJob({ job: snmpJob({ port: 0 }), device: DEVICE }).decision, 'rejected', 'snmp_poll with port 0 rejected');
  eq(validateSnmpJob({ job: snmpJob({ port: 70000 }), device: DEVICE }).decision, 'rejected', 'snmp_poll with port 70000 rejected');
  eq(validateSnmpJob({ job: snmpJob({ timeout_ms: 500 }), device: DEVICE }).decision, 'rejected', 'snmp_poll with timeout_ms 500 rejected (min 1000)');
  eq(validateSnmpJob({ job: snmpJob({ snmp_version: 'v1' }), device: DEVICE }).decision, 'rejected', 'snmp_poll with version v1 rejected');
  eq(validateSnmpJob({ job: snmpJob({ community: 'public' }), device: DEVICE }).decision, 'rejected', 'snmp_poll parameters containing a credential key rejected');
}
assert(isAllowedOid(OID_SYS), 'OID allowlist: sysUpTime prefix allowed');
assert(isAllowedOid(OID_IF), 'OID allowlist: ifInOctets prefix allowed');
assert(!isAllowedOid(OID_BAD), 'OID allowlist: enterprise OID rejected');
assert(!isAllowedOid('1.3.6.1.2.1.1'), 'OID allowlist: bare prefix without trailing dot rejected');
eq(SNMP_OID_ALLOWLIST_PREFIXES.length, 7, 'OID allowlist has the 7 jobs.go prefixes');

// ---------------------------------------------------------------------------
// 5. validateSnmpPayload: credential keys rejected (P4-T12 line 146)
// ---------------------------------------------------------------------------
deepEq(CREDENTIAL_KEY_PATTERNS, ['community', 'password', 'secret', 'auth'], 'credential patterns are the P4-T12 four');
assert(validateSnmpPayload({ payload: { target: '192.168.1.5', port: 161, oids: [OID_SYS] } }).valid, 'clean payload accepted');
for (const key of ['community', 'community_string', 'snmpCommunity', 'password', 'authPassword', 'secret', 'auth', 'AuthKey', 'COMMUNITY']) {
  const r = validateSnmpPayload({ payload: { target: '192.168.1.5', [key]: 'x' } });
  assert(!r.valid && r.problems.some((p) => p.field === key), `payload key ${key} rejected`, `problems: ${JSON.stringify(r.problems)}`);
}
{
  // Nested keys are found too, with dotted paths.
  const r = validateSnmpPayload({ payload: { target: '192.168.1.5', options: { auth: { user: 'u' } } } });
  assert(!r.valid && r.problems.some((p) => p.field === 'options.auth'), 'nested credential key rejected with dotted path', `problems: ${JSON.stringify(r.problems)}`);
  const arr = validateSnmpPayload({ payload: { target: '192.168.1.5', items: [{ password: 'x' }] } });
  assert(!arr.valid && arr.problems.some((p) => p.field === 'items[0].password'), 'credential key inside an array rejected', `problems: ${JSON.stringify(arr.problems)}`);
  // Exact credential field names beyond the four patterns.
  const tok = validateSnmpPayload({ payload: { target: '192.168.1.5', api_key: 'x' } });
  assert(!tok.valid, 'payload key api_key rejected (credential field extension)');
  const bad = validateSnmpPayload({ payload: 'not-an-object' });
  assert(!bad.valid, 'non-object payload rejected');
  const nullP = validateSnmpPayload({ payload: null });
  assert(!nullP.valid, 'null payload rejected');
}
deepEq(findCredentialKeys({ a: 1, b: { community: 'x' } }), ['b.community'], 'findCredentialKeys returns dotted paths');
deepEq(findCredentialKeys({ target: 'x', port: 161 }), [], 'findCredentialKeys returns [] for a clean payload');
assert(isCredentialKey('snmpCommunity') && !isCredentialKey('target'), 'isCredentialKey matches *community*, not unrelated keys');

// ---------------------------------------------------------------------------
// 6. validateSnmpResult + SNMP_RESULT_SCHEMA (method snmp required)
// ---------------------------------------------------------------------------
eq(SNMP_RESULT_SCHEMA.method, 'snmp', 'schema: method is snmp');
eq(SNMP_RESULT_SCHEMA.jobType, 'snmp_poll', 'schema: job type is snmp_poll');
deepEq([...SNMP_RESULT_SCHEMA.requiredValueFields], ['target', 'port', 'results', 'snmp_version'], 'schema: required value fields are target/port/results/snmp_version');
assert(SNMP_RESULT_SCHEMA.oidAllowlistPrefixes === SNMP_OID_ALLOWLIST_PREFIXES, 'schema: OID allowlist is the jobs.go allowlist (same reference)');
{
  const ok = validateSnmpResult({ result: snmpResult() });
  assert(ok.valid, 'valid snmp_poll SUCCESS result accepted', `problems: ${JSON.stringify(ok.problems)}`);
  const badMethod = validateSnmpResult({ result: snmpResult({ method: 'icmp' }) });
  assert(!badMethod.valid && badMethod.problems.some((p) => p.field === 'method'), 'snmp_poll result with method icmp rejected');
  const noResults = validateSnmpResult({ result: snmpResult({ value: { target: '192.168.1.5', port: 161, results: [], snmp_version: 'v2c (read-only GET)' } }) });
  assert(!noResults.valid && noResults.problems.some((p) => p.field === 'value.results'), 'SUCCESS result with empty results rejected');
  const missingOids = validateSnmpResult({ result: snmpResult({ value: { target: '192.168.1.5', port: 161, snmp_version: 'v2c (read-only GET)' } }) });
  assert(!missingOids.valid && missingOids.problems.some((p) => p.field === 'value.results'), 'SUCCESS result without results rejected');
  const badOid = validateSnmpResult({ result: snmpResult({ value: { target: '192.168.1.5', port: 161, results: [{ oid: OID_BAD, value: 1, type: 'integer' }], snmp_version: 'v2c (read-only GET)' } }) });
  assert(!badOid.valid && badOid.problems.some((p) => p.field === 'value.results[0].oid'), 'result entry with an OID outside the allowlist rejected');
  const badType = validateSnmpResult({ result: snmpResult({ value: { target: '192.168.1.5', port: 161, results: [{ oid: OID_SYS, value: 1, type: 'octet' }], snmp_version: 'v2c (read-only GET)' } }) });
  assert(!badType.valid && badType.problems.some((p) => p.field === 'value.results[0].type'), 'result entry with an unknown SNMP value type rejected');
  const cred = validateSnmpResult({ result: snmpResult({ value: { target: '192.168.1.5', port: 161, results: [{ oid: OID_SYS, value: 1, type: 'integer' }], snmp_version: 'v2c (read-only GET)', community: 'public' } }) });
  assert(!cred.valid && cred.problems.some((p) => p.field.includes('community')), 'result value containing a credential key rejected');
  const cloud = validateSnmpResult({ result: snmpResult({ probe_source: 'cloud_probe', execution_location: 'cloud_probe' }) });
  assert(!cloud.valid && cloud.problems.some((p) => p.field === 'probe_source'), 'snmp_poll result via cloud_probe rejected');
  const demo = validateSnmpResult({ result: snmpResult({ data_quality: 'DEMO' }) });
  assert(!demo.valid && demo.problems.some((p) => p.field === 'data_quality'), 'DEMO snmp result rejected');
  const successErr = validateSnmpResult({ result: snmpResult({ error_code: 'X', error_message: 'y' }) });
  assert(!successErr.valid && successErr.problems.some((p) => p.field === 'error_code'), 'SUCCESS snmp result carrying error_code rejected');
  // FAILED results carry the attempted OIDs instead of results.
  const failed = validateSnmpResult({
    result: snmpResult({
      execution_state: 'FAILED', error_code: 'SNMP_TIMEOUT', error_message: 'timeout',
      confidence: 'none', sample_count: 1, success_count: 0,
      value: { target: '192.168.1.5', port: 161, oids: [OID_SYS] },
    }),
  });
  assert(failed.valid, 'FAILED snmp_poll result with target+oids accepted', `problems: ${JSON.stringify(failed.problems)}`);
  const failedNoOids = validateSnmpResult({
    result: snmpResult({
      execution_state: 'FAILED', error_code: 'SNMP_TIMEOUT', error_message: 'timeout',
      confidence: 'none', sample_count: 1, success_count: 0,
      value: { target: '192.168.1.5', port: 161 },
    }),
  });
  assert(!failedNoOids.valid && failedNoOids.problems.some((p) => p.field === 'value.oids'), 'FAILED snmp_poll result without oids rejected');
  // A null value is legitimate for noSuchObject entries (key present).
  const nullVal = validateSnmpResult({ result: snmpResult({ value: { target: '192.168.1.5', port: 161, results: [{ oid: OID_SYS, value: null, type: 'no_such_object' }], snmp_version: 'v2c (read-only GET)' } }) });
  assert(nullVal.valid, 'result entry with null value (no_such_object) accepted', `problems: ${JSON.stringify(nullVal.problems)}`);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log(`Failures: ${failures.join(', ')}`);
  process.exit(1);
}
