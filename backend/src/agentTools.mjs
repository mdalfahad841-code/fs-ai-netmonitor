/**
 * FS AI NetMonitor — server-side agent-tool wiring (P5-T19).
 * Phase 5 engine build, Round 2 (2026-12-09). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call. No D1 database, no wrangler command.
 *
 * Pure functions only (no store). The coordinator wires these into
 * handlers.mjs; this module never touches a store, a router, or a handler.
 *
 * Sources (every mapping cites its source):
 * - Allowlist: validate.mjs JOB_TYPES (referenced, NOT redefined) — the
 *   15 types of Phase 3 Local Agent Design §9.2 / DB §7.4, mirrored in
 *   agent/jobs.go allowedJobTypes. Deliberately no run_command /
 *   run_script / shell job type, and no speed_test (C-5: the 15th row
 *   is pcap_capture, not speed_test).
 * - Result method per type: agent/probes.go methodFor() + agent/truth.go
 *   methods vocab, cross-checked against DB §7.3 (P4-T05 §3.3) and
 *   validate.mjs CHECK_PROBE_SOURCES. The method must be the method
 *   actually used (P4-T11 honesty rule §2.1; P4-T05 §2.7).
 * - Required result fields per type: the Go agent's result shapes —
 *   agent/probes.go (tcp/http/dns/tls/device/interface) and
 *   agent/probes_native.go (icmp/traceroute/mtu/port_scan/lan/wifi/
 *   snmp/dns_leak/exposure). Failure paths return reduced values, so
 *   SUCCESS/PARTIAL results carry the full shape while FAILED/TIMEOUT
 *   results carry only the identifying fields.
 * - Scope re-validation: Security §5.3 (P4-T14 line 114) — "an agent's
 *   authorized scope is defined per agent/organization by the user,
 *   stored server-side, and re-validated on-device. A job outside scope
 *   is refused with PERMISSION REQUIRED even if the job type is
 *   allowlisted." The local gate mirrors agent/jobs.go checkScope /
 *   checkScopeCIDR (private/loopback/link-local IPs pass; a public IP
 *   must sit inside an authorized CIDR; an empty scope list refuses a
 *   public IP). Scope-confirmation flow: P4-T14 line 112 (Security
 *   §5.2) — scan_allowed + explicit confirmation gate execution.
 * - Gate 5-B: OS-native verification of agent job types against the
 *   OS-native equivalent is UNMEASURED for every type — there is no
 *   Windows host in this environment (the owner has no PC) and the Go
 *   agent is a Windows binary. Recorded as a limitation, never as a
 *   pass; no job type ships as REAL on this basis (truth.mjs
 *   CAPABILITY_LABELS: REAL is not claimed here).
 * - P5-T19 tool scope: #4 Traceroute/MTR, #5 MTU Test, #9 agent ICMP
 *   statistics, #18 Port Scanner, #19 Device Monitoring & Network
 *   Discovery, #24 Bandwidth Monitor, #36 DNS Leak Test, #38 Network
 *   Exposure Check, + #26 agent path (intranet targets via agent).
 *   Tool #38 has NO job type in the allowlist: agent/probes_native.go
 *   probeExposure is a local-only function, not a dispatchable job —
 *   it is recorded in P5_T19_TOOL_MAP as such, not invented as one.
 * - D-EB-8 (b) for S-2/S-6: #27 certificate depth is a platform
 *   limitation (getPeerCertificate NOT implemented, S-1.17) — not
 *   built here; Windows ICMP verification stays UNMEASURED (no host).
 */
import { JOB_TYPES, CHECK_PROBE_SOURCES } from './validate.mjs';
import { TRUTH_VOCAB, deriveConfidence } from './truth.mjs';
import { ipv4Octets, checkScanAuthorization } from './ssrf.mjs';
import { parseAuthorizedScopes } from './validate.mjs';
import { findCredentialKeys } from './snmp.mjs';

// --- Allowlist: referenced from validate.mjs, never redefined -----------
export const AGENT_JOB_TYPES = JOB_TYPES;

// --- Result method per job type ------------------------------------------
// Canonical method per type, from agent/probes.go methodFor().
// http_check is the one type with two legitimate methods: probes.go
// probeHTTPCheck builds its truth with `scheme`, i.e. 'https' for an
// https:// URL and 'http' for an http:// URL. Both are in the truth
// vocab (truth.mjs TRUTH_VOCAB.method); the alias table records it.
// pcap_capture: TRUTH VOCAB GAP (probes.go methodFor comment) — the
// truth vocab has no PCAP method, so 'local_os_metric' is the
// least-wrong placeholder; pcap_capture always returns NOT_SUPPORTED
// in this build, so the placeholder is never attached to a stored
// MEASURED row (see validateAgentResult's pcap rule).
export const RESULT_METHOD = Object.freeze({
  icmp_ping: 'icmp',
  tcp_connect: 'tcp_connect',
  http_check: 'https',
  dns_lookup: 'dns_over_https',
  dns_leak_probe: 'dns_over_https',
  tls_check: 'tls_handshake',
  traceroute: 'icmp',
  port_scan: 'tcp_connect',
  lan_discovery: 'tcp_connect',
  snmp_poll: 'snmp',
  interface_metrics: 'local_os_metric',
  device_metrics: 'local_os_metric',
  wifi_survey: 'local_os_metric',
  mtu_discovery: 'icmp',
  pcap_capture: 'local_os_metric',
});

// Extra methods a type may legitimately carry besides its canonical one.
export const RESULT_METHOD_ALIASES = Object.freeze({
  http_check: Object.freeze(['http']),
});

// --- P5-T19 tool-number map ----------------------------------------------
// Only the tools P5-T19 names. Tool #38 (Network Exposure Check) has no
// job type — probeExposure is local-only in the agent (see header).
// Tool #21 (SNMP) belongs to P5-T20, not P5-T19; it is listed here only
// so the map does not silently omit a job type the module validates.
export const P5_T19_TOOL_MAP = Object.freeze({
  traceroute: 4,
  mtu_discovery: 5,
  icmp_ping: 9,
  port_scan: 18,
  lan_discovery: 19,
  device_metrics: 19,
  interface_metrics: 24,
  dns_leak_probe: 36,
  snmp_poll: 21,
  exposure_check: null,
});

// Job types that scan (scope-gated): jobs.go applies checkScope to
// port_scan + snmp_poll and checkScopeCIDR to lan_discovery; ssrf.mjs
// §6 requires scope_json.scan_allowed for port_scan / lan_discovery.
export const SCAN_JOB_TYPES = Object.freeze(['port_scan', 'lan_discovery', 'snmp_poll']);

// Job types that run host-locally with no target (no scope check).
export const LOCAL_ONLY_JOB_TYPES = Object.freeze([
  'interface_metrics', 'device_metrics', 'wifi_survey', 'pcap_capture',
]);

// Job types with no host target to scope: dns_leak_probe takes only
// probe_domains (jobs.go) — it queries the system resolver and named
// public resolvers, never a user target.
export const NO_TARGET_JOB_TYPES = Object.freeze(['dns_leak_probe']);

// --- Gate 5-B status ------------------------------------------------------
// UNMEASURED for every type: no Windows host exists here (owner has no
// PC), the Go agent is a Windows binary, and OS-native verification
// against the OS-native equivalent on the same machine cannot run.
// This is a limitation, not a failure — and never a pass. A job type
// that cannot be verified this way does not ship as REAL.
export const GATE_5B_STATUS = Object.freeze(
  Object.fromEntries(AGENT_JOB_TYPES.map((t) => [t, 'UNMEASURED'])),
);
export const GATE_5B_NOTE =
  'Gate 5-B (OS-native verification of each agent job type against the ' +
  'OS-native equivalent on the same machine, within a stated tolerance) ' +
  'is UNMEASURED for all 15 agent job types: there is no Windows host in ' +
  'this environment (the owner has no PC) and the Go agent is a Windows ' +
  'binary. Dispatch-allowed here means the server-side wiring only; it ' +
  'is not a REAL claim. D-EB-8 (b) records this as a limitation.';

export function gate5bStatus(jobType) {
  if (!AGENT_JOB_TYPES.includes(jobType)) return null;
  return GATE_5B_STATUS[jobType];
}

// Nothing is REAL without Gate 5-B verification.
export function isReal(jobType) {
  return gate5bStatus(jobType) === 'MEASURED';
}

// --- Required result-value fields ----------------------------------------
// Field kinds: 'string' (non-empty), 'number' (finite), 'boolean',
// 'array', 'object' (non-null, non-array). Shapes read from the Go
// agent's result values (probes.go / probes_native.go); see header.
const SUCCESS_FIELDS = Object.freeze({
  icmp_ping: Object.freeze({
    target: 'string', sent: 'number', received: 'number', loss_percent: 'number',
    min_ms: 'number', avg_ms: 'number', max_ms: 'number', latencies_ms: 'array',
  }),
  tcp_connect: Object.freeze({ target: 'string', port: 'number', connected: 'boolean' }),
  http_check: Object.freeze({
    url: 'string', status: 'number', total_ms: 'number',
    body_match: 'boolean', body_bytes_read: 'number',
  }),
  dns_lookup: Object.freeze({
    name: 'string', record_type: 'string', answers: 'array', resolver: 'string',
  }),
  dns_leak_probe: Object.freeze({
    probe_domain: 'string', system_resolver: 'object', direct_resolvers: 'array',
    resolvers_agreeing_with_system: 'number', resolvers_answered: 'number', limitation: 'string',
  }),
  tls_check: Object.freeze({
    target: 'string', port: 'number', tls_version: 'string', verified: 'boolean',
  }),
  traceroute: Object.freeze({ target: 'string', hops: 'array', reached_target: 'boolean' }),
  port_scan: Object.freeze({
    target: 'string', ports: 'array', open_count: 'number', scanned_count: 'number',
  }),
  lan_discovery: Object.freeze({
    subnet: 'string', devices: 'array', device_count: 'number',
    hosts_scanned: 'number', truncated_to_1024: 'boolean', method_note: 'string',
  }),
  snmp_poll: Object.freeze({
    target: 'string', port: 'number', results: 'array', snmp_version: 'string',
  }),
  interface_metrics: Object.freeze({ interfaces: 'array' }),
  device_metrics: Object.freeze({ os: 'string', arch: 'string', num_cpu: 'number' }),
  wifi_survey: Object.freeze({ networks: 'array', network_count: 'number' }),
  mtu_discovery: Object.freeze({
    target: 'string', path_mtu_bytes: 'number', inconclusive_timeouts: 'number',
  }),
  // pcap_capture never produces a measured value (NOT_SUPPORTED only).
  pcap_capture: Object.freeze({ job_type: 'string', reason: 'string' }),
});

// Identifying fields a FAILED/TIMEOUT (non-SUCCESS, non-NOT_SUPPORTED)
// result must still carry. The Go failure paths return these reduced
// values (e.g. probeSNMP failure: {target, port, oids}; probeTCPConnect
// failure: {target, port, connected:false} — target is the required
// identity; interface/wifi failures return {} so nothing is required).
const IDENTITY_FIELDS = Object.freeze({
  icmp_ping: Object.freeze({ target: 'string' }),
  tcp_connect: Object.freeze({ target: 'string' }),
  http_check: Object.freeze({ url: 'string' }),
  dns_lookup: Object.freeze({ name: 'string' }),
  dns_leak_probe: Object.freeze({ probe_domain: 'string' }),
  tls_check: Object.freeze({ target: 'string' }),
  traceroute: Object.freeze({ target: 'string' }),
  port_scan: Object.freeze({ target: 'string' }),
  lan_discovery: Object.freeze({ subnet: 'string' }),
  snmp_poll: Object.freeze({ target: 'string' }),
  interface_metrics: Object.freeze({}),
  device_metrics: Object.freeze({}),
  wifi_survey: Object.freeze({}),
  mtu_discovery: Object.freeze({ target: 'string' }),
  pcap_capture: Object.freeze({ job_type: 'string', reason: 'string' }),
});

function fieldOk(value, kind) {
  switch (kind) {
    case 'string': return typeof value === 'string' && value.length > 0;
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'boolean': return typeof value === 'boolean';
    case 'array': return Array.isArray(value);
    case 'object': return typeof value === 'object' && value !== null && !Array.isArray(value);
    default: return value !== undefined && value !== null;
  }
}

function checkFields(value, spec, problems, stateLabel) {
  for (const [field, kind] of Object.entries(spec)) {
    if (!fieldOk(value[field], kind)) {
      problems.push({
        field: `value.${field}`,
        message: `${stateLabel} result for this job type requires value.${field} (${kind}).`,
      });
    }
  }
}

// --- Result validation ----------------------------------------------------
// Validates one agent-submitted result against the job type's method,
// the probe_source matrix, the truth contract, and the type's value
// shape. Returns { valid, problems } (validate.mjs convention).
// This is the server-side half of the truth contract; the agent-side
// half is truth.go Validate(). A result rejected here is never stored.
export function validateAgentResult({ jobType, result }) {
  const problems = [];
  if (!AGENT_JOB_TYPES.includes(jobType)) {
    return { valid: false, problems: [{ field: 'jobType', message: `unknown job type ${jobType}.` }] };
  }
  if (typeof result !== 'object' || result === null || Array.isArray(result)) {
    return { valid: false, problems: [{ field: 'result', message: 'result must be an object.' }] };
  }

  // Method must be the method actually used (P4-T11 §2.1).
  const canonical = RESULT_METHOD[jobType];
  const aliases = RESULT_METHOD_ALIASES[jobType] || [];
  if (!TRUTH_VOCAB.method.includes(result.method)) {
    problems.push({ field: 'method', message: `method has an unknown value: ${result.method}.` });
  } else if (result.method !== canonical && !aliases.includes(result.method)) {
    problems.push({
      field: 'method',
      message: `method ${result.method} does not match job type ${jobType} (must be ${canonical}${aliases.length ? ` or ${aliases.join(' or ')}` : ''}).`,
    });
  }

  // probe_source must be compatible with the check type (DB §7.3 matrix,
  // validate.mjs CHECK_PROBE_SOURCES). Every agent job type except
  // dns_lookup is local_agent-only, so a cloud_probe traceroute /
  // icmp_ping / port_scan result is rejected here. dns_lookup also
  // allows cloud_probe / external_probe per the matrix.
  const allowedSources = CHECK_PROBE_SOURCES[jobType] || [];
  if (!allowedSources.includes(result.probe_source)) {
    problems.push({
      field: 'probe_source',
      message: `probe_source ${result.probe_source} is not compatible with ${jobType}. Allowed: ${allowedSources.join(', ')}.`,
    });
  }
  // An agent result always executes locally (truth.go NewTruth).
  if (result.probe_source === 'local_agent' && result.execution_location !== 'local_agent') {
    problems.push({
      field: 'execution_location',
      message: 'execution_location must be local_agent for a local_agent result.',
    });
  }
  if (result.execution_location && !TRUTH_VOCAB.execution_location.includes(result.execution_location)) {
    problems.push({ field: 'execution_location', message: `execution_location has an unknown value: ${result.execution_location}.` });
  }

  // Truth contract (truth.go Validate() mirror): DEMO is never stored;
  // SUCCESS carries no error; non-SUCCESS carries error_code; measured_at
  // is a positive epoch-ms integer; sample/success counts are sane.
  if (!TRUTH_VOCAB.data_quality.includes(result.data_quality)) {
    problems.push({ field: 'data_quality', message: `data_quality has an unknown value: ${result.data_quality}.` });
  } else if (result.data_quality === 'DEMO') {
    problems.push({ field: 'data_quality', message: 'data_quality DEMO is never stored by production code paths.' });
  }
  if (!TRUTH_VOCAB.execution_state.includes(result.execution_state)) {
    problems.push({ field: 'execution_state', message: `execution_state has an unknown value: ${result.execution_state}.` });
  } else {
    if (result.execution_state === 'SUCCESS' && (result.error_code || result.error_message)) {
      problems.push({ field: 'error_code', message: 'a SUCCESS row must not carry error_code/error_message.' });
    }
    if (result.execution_state !== 'SUCCESS' && !result.error_code) {
      problems.push({ field: 'error_code', message: 'a non-SUCCESS row must carry error_code.' });
    }
  }
  if (!Number.isInteger(result.measured_at) || result.measured_at <= 0) {
    problems.push({ field: 'measured_at', message: 'measured_at must be a positive epoch-ms integer.' });
  }
  if (result.sample_count !== undefined && (!Number.isInteger(result.sample_count) || result.sample_count < 0)) {
    problems.push({ field: 'sample_count', message: 'sample_count must be a non-negative integer.' });
  }
  if (result.success_count !== undefined && (!Number.isInteger(result.success_count) || result.success_count < 0)) {
    problems.push({ field: 'success_count', message: 'success_count must be a non-negative integer.' });
  }
  if (
    Number.isInteger(result.sample_count) && Number.isInteger(result.success_count)
    && result.success_count > result.sample_count
  ) {
    problems.push({ field: 'success_count', message: 'success_count must not exceed sample_count.' });
  }
  // Confidence is derived, never chosen (truth.go DeriveConfidence /
  // truth.mjs deriveConfidence): checked only when a sample count is
  // present to derive from.
  if (Number.isInteger(result.sample_count) && typeof result.confidence === 'string'
    && TRUTH_VOCAB.data_quality.includes(result.data_quality)
    && TRUTH_VOCAB.execution_state.includes(result.execution_state)) {
    const want = deriveConfidence({
      sampleCount: result.sample_count,
      dataQuality: result.data_quality,
      executionState: result.execution_state,
    });
    if (result.confidence !== want) {
      problems.push({
        field: 'confidence',
        message: `confidence must be ${want} for ${result.sample_count} samples (${result.data_quality}/${result.execution_state}), not ${result.confidence}.`,
      });
    }
  }

  // Value shape, by execution state (see SUCCESS_FIELDS / IDENTITY_FIELDS).
  const value = result.value;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    problems.push({ field: 'value', message: 'value must be a JSON object.' });
  } else {
    // No credential may ever ride in a result value (P4-T12 line 146:
    // credentials are agent-side only and never sent to the API).
    for (const hit of findCredentialKeys(value)) {
      problems.push({ field: `value.${hit}`, message: `value must not contain a credential key (${hit}).` });
    }
    if (result.execution_state === 'NOT_SUPPORTED') {
      checkFields(value, { job_type: 'string', reason: 'string' }, problems, 'NOT_SUPPORTED');
    } else if (result.execution_state === 'SUCCESS' || result.execution_state === 'PARTIAL') {
      checkFields(value, SUCCESS_FIELDS[jobType], problems, result.execution_state);
    } else if (TRUTH_VOCAB.execution_state.includes(result.execution_state)) {
      checkFields(value, IDENTITY_FIELDS[jobType], problems, result.execution_state);
    }
  }

  // pcap_capture: truth vocab gap (probes.go methodFor comment). The
  // agent never measures PCAP — it always returns NOT_SUPPORTED — so a
  // MEASURED/SUCCESS pcap_capture result cannot exist and is rejected.
  if (jobType === 'pcap_capture' && result.execution_state !== 'NOT_SUPPORTED') {
    problems.push({
      field: 'execution_state',
      message: 'pcap_capture has no truth method for a measured result (truth vocab gap, probes.go); only NOT_SUPPORTED is accepted.',
    });
  }

  return { valid: problems.length === 0, problems };
}

// --- Agent-check write accounting (file 08 §(h)) --------------------------
// Per-agent-check lifecycle cost, charged as planning-model write-units
// (quota.mjs writeUnitsForRows, PROVISIONAL 1 row = 1 unit). Components
// (file 08 §(e)): job INSERT 6, claim UPDATE 4, completion UPDATE 3,
// result INSERT 7 (history.mjs RESULT_INSERT_ROWS_WRITTEN). The agent
// path reports the full lifecycle total at submission — mirroring
// executeProbeJob, which reports the cloud 9 including the schedule
// UPDATE its caller performs. Steady state adds 1 DELETE at retention
// (file 08 §(h)). (Round 2 audit F-1: these figures were header
// documentation only until this change; now they are charged in
// agentSubmitResults' writeAccounting, like the cloud 9/10.)
export const AGENT_JOB_INSERT_ROWS_WRITTEN = 6;
export const AGENT_CLAIM_UPDATE_ROWS_WRITTEN = 4;
export const AGENT_COMPLETION_UPDATE_ROWS_WRITTEN = 3;
export const AGENT_CHECK_WRITE_UNITS = 20;
export const AGENT_CHECK_STEADY_STATE_WRITE_UNITS = 21;

// --- Scope helpers (pure IPv4/IPv6 CIDR + locality) -----------------------
function ipv4ToInt(octets) {
  return ((octets[0] << 24) >>> 0) + (octets[1] << 16) + (octets[2] << 8) + octets[3];
}

function parseIpv4Cidr(cidr) {
  const parts = String(cidr).split('/');
  if (parts.length !== 2) return null;
  const octets = ipv4Octets(parts[0]);
  const prefix = Number(parts[1]);
  if (!octets || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return { network: (ipv4ToInt(octets) & mask) >>> 0, mask };
}

function ipv4InCidr(ip, cidr) {
  const octets = ipv4Octets(ip);
  const parsed = parseIpv4Cidr(cidr);
  if (!octets || !parsed) return false;
  return ((ipv4ToInt(octets) & parsed.mask) >>> 0) === parsed.network;
}

function isLocalIpv4(ip) {
  const o = ipv4Octets(ip);
  if (!o) return false;
  const [a, b] = o;
  if (a === 127 || a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true; // link-local (jobs.go IsLinkLocalUnicast)
  return false;
}

// Minimal IPv6 parse to a BigInt (handles one :: compression). Returns
// null when the literal is not a valid IPv6 address.
function parseIpv6(ip) {
  const lower = String(ip).toLowerCase();
  if (!/^[0-9a-f:]+$/.test(lower) || lower.split('::').length > 2) return null;
  const [head, tail] = lower.split('::');
  const headGroups = head ? head.split(':') : [];
  const tailGroups = tail !== undefined ? (tail ? tail.split(':') : []) : null;
  if (tailGroups === null) {
    if (headGroups.length !== 8) return null;
    return groupsToBigInt(headGroups);
  }
  const missing = 8 - headGroups.length - tailGroups.length;
  if (missing < 0) return null;
  return groupsToBigInt([...headGroups, ...Array(missing).fill('0'), ...tailGroups]);
}

function groupsToBigInt(groups) {
  let n = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    n = (n << 16n) | BigInt(parseInt(g, 16));
  }
  return n;
}

function isLocalIpv6(ip) {
  const lower = String(ip).toLowerCase();
  if (lower === '::1' || lower === '::') return true;
  if (lower.startsWith('fe80:') || lower.startsWith('fe90:') || lower.startsWith('fea0:') || lower.startsWith('feb0:')) return true; // fe80::/10
  if (/^(fc|fd)[0-9a-f]{2}:/.test(lower)) return true; // fc00::/7 ULA
  return false;
}

function ipv6InCidr(ip, cidr) {
  const parts = String(cidr).split('/');
  if (parts.length !== 2) return false;
  const prefix = Number(parts[1]);
  const addr = parseIpv6(ip);
  const net = parseIpv6(parts[0]);
  if (addr === null || net === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 128) return false;
  if (prefix === 0) return true;
  const mask = ((1n << BigInt(prefix)) - 1n) << BigInt(128 - prefix);
  return (addr & mask) === (net & mask);
}

function isIpLiteral(s) {
  return typeof s === 'string' && (ipv4Octets(s) !== null || parseIpv6(s) !== null);
}

function isLocalAddress(s) {
  if (ipv4Octets(s) !== null) return isLocalIpv4(s);
  if (parseIpv6(s) !== null) return isLocalIpv6(s);
  return false;
}

function inAnyCidr(ip, cidrs) {
  return (cidrs || []).some((c) => ipv4InCidr(ip, c) || ipv6InCidr(ip, c));
}

function jobTarget(job) {
  return job.target ?? job.parameters?.target ?? null;
}
function jobSubnet(job) {
  return job.subnet ?? job.parameters?.subnet ?? null;
}
function jobPorts(job) {
  return job.ports ?? job.parameters?.ports ?? null;
}

// --- Scope re-validation --------------------------------------------------
// Server-side re-validation of one job against the agent's authorized
// scope (Security §5.3). `agent.authorizedScopes` is the CIDR list the
// user set for this agent; `targetScope` is the target row's scope_json
// ({address, allowed_hosts, allowed_cidr, scan_allowed, max_ports} —
// P4-T05 §2.5; empty/null means "this target only, lowest intensity").
// Returns { decision: 'allowed' | 'PERMISSION_REQUIRED' | 'NOT_SUPPORTED',
//   reason, note? }. A job outside scope is PERMISSION REQUIRED even if
// its type is allowlisted. Hostnames are not resolved here (jobs.go
// parity: "resolve is not a scope decision"); a hostname target passes
// only when it is the target's own address or in allowed_hosts, and is
// otherwise allowed with a note that resolution-time scope still applies.
export function validateAgentScope({ agent, job, targetScope = null }) {
  const jobType = job?.jobType ?? job?.job_type;
  if (!AGENT_JOB_TYPES.includes(jobType)) {
    return { decision: 'NOT_SUPPORTED', reason: `unknown job type ${jobType}.` };
  }
  if (LOCAL_ONLY_JOB_TYPES.includes(jobType)) {
    return { decision: 'allowed', reason: `${jobType} runs host-locally; no target scope applies.` };
  }
  if (NO_TARGET_JOB_TYPES.includes(jobType)) {
    return { decision: 'allowed', reason: `${jobType} has no host target; it queries the system resolver and named public resolvers (jobs.go: probe_domains only).` };
  }

  // Scan-type jobs need scan_allowed AND explicit ownership confirmation
  // (standing on the target or carried in the job payload) — Round 1.
  if (SCAN_JOB_TYPES.includes(jobType)) {
    const scan = checkScanAuthorization({ jobType, target: { scope_json: targetScope || {} }, payload: job?.parameters || job?.payload || {} });
    if (!scan.ok) return { decision: 'PERMISSION_REQUIRED', reason: scan.reason };
  }
  const authorizedScopes = parseAuthorizedScopes(agent);
  // Port budget from the target scope.
  const ports = jobPorts(job);
  if (Array.isArray(ports) && targetScope && Number.isInteger(targetScope.max_ports) && ports.length > targetScope.max_ports) {
    return { decision: 'PERMISSION_REQUIRED', reason: `job lists ${ports.length} ports; target scope allows at most ${targetScope.max_ports}.` };
  }

  // lan_discovery is scoped by subnet, not by a host target.
  if (jobType === 'lan_discovery') {
    const subnet = jobSubnet(job);
    if (typeof subnet !== 'string' || subnet === '') {
      return { decision: 'NOT_SUPPORTED', reason: 'lan_discovery requires a subnet CIDR.' };
    }
    const base = subnet.split('/')[0];
    const prefix = Number(subnet.split('/')[1]);
    const isV6 = base.includes(':');
    // Prefix sanity: a LAN sweep is at most a /16 (v4) / /64 (v6);
    // 10.0.0.0/0-style subnets are never a LAN (audit M-2).
    if (!Number.isInteger(prefix) || prefix < (isV6 ? 64 : 16) || prefix > (isV6 ? 128 : 32)) {
      return { decision: 'PERMISSION_REQUIRED', reason: `subnet ${subnet} is too wide for lan_discovery.` };
    }
    // Stored agent scopes bound LAN discovery too; target allowed_cidr
    // may narrow but never widen beyond them (intersection, audit M-2).
    const scopes = authorizedScopes.length ? authorizedScopes : (targetScope?.allowed_cidr || []);
    if (isLocalAddress(base) && scopes.length === 0) {
      return { decision: 'allowed', reason: 'subnet is private/link-local; inside the local gate.' };
    }
    if (scopes.length === 0) {
      return { decision: 'PERMISSION_REQUIRED', reason: `subnet ${subnet} is outside authorized scopes (no scope on record).` };
    }
    const contained = scopes.some((c) => cidrContains(c, subnet));
    return contained
      ? { decision: 'allowed', reason: `subnet ${subnet} is inside an authorized scope.` }
      : { decision: 'PERMISSION_REQUIRED', reason: `subnet ${subnet} is outside authorized scopes.` };
  }

  const target = jobTarget(job);
  if (typeof target !== 'string' || target === '') {
    return { decision: 'NOT_SUPPORTED', reason: `${jobType} requires a target.` };
  }

  // "This target only": when the target scope names its own address, a
  // different target is out of scope.
  if (targetScope && typeof targetScope.address === 'string' && targetScope.address !== '') {
    const sameAddress = target.toLowerCase() === targetScope.address.toLowerCase();
    const allowedHost = (targetScope.allowed_hosts || []).some((h) => String(h).toLowerCase() === target.toLowerCase());
    if (!sameAddress && !allowedHost && isIpLiteral(target)) {
      // An IP target that is not the target's own address: fall through
      // to the CIDR check below only if it is inside an allowed CIDR;
      // otherwise it is out of scope.
      const cidrs = authorizedScopes.length ? authorizedScopes : (targetScope.allowed_cidr || []);
      if (!inAnyCidr(target, cidrs) && !isLocalAddress(target)) {
        return { decision: 'PERMISSION_REQUIRED', reason: `target ${target} is not this target (${targetScope.address}) and is outside authorized scopes.` };
      }
    } else if (!sameAddress && !allowedHost) {
      return { decision: 'PERMISSION_REQUIRED', reason: `hostname ${target} is not this target (${targetScope.address}) and is not in allowed_hosts.` };
    }
  }

  if (isIpLiteral(target)) {
    // Cloud metadata addresses are never in scope for the agent either
    // (jobs.go blockedDestination); the dispatch step rejects them.
    if (isLocalAddress(target)) {
      // Stored per-agent scopes bound even local targets when set.
      if (authorizedScopes.length && !inAnyCidr(target, authorizedScopes)) {
        return { decision: 'PERMISSION_REQUIRED', reason: `target ${target} is outside the agent authorized scopes.` };
      }
      return { decision: 'allowed', reason: `target ${target} is private/loopback/link-local; inside the local gate.` };
    }
    // Public targets require stored agent scopes; a member-set target
    // allowed_cidr alone cannot authorise a public scan (re-audit Low).
    if (authorizedScopes.length === 0) {
      return { decision: 'PERMISSION_REQUIRED', reason: `target ${target} is public and no authorized scope is on record.` };
    }
    const cidrs = authorizedScopes;
    return inAnyCidr(target, cidrs)
      ? { decision: 'allowed', reason: `target ${target} is inside an authorized scope.` }
      : { decision: 'PERMISSION_REQUIRED', reason: `target ${target} is outside authorized scopes.` };
  }

  // Hostname target: no resolution here (jobs.go parity). It passes
  // only via the target's own allowed_hosts; otherwise it is allowed
  // with a note — resolution-time scope still applies at dispatch.
  if (targetScope && Array.isArray(targetScope.allowed_hosts) && targetScope.allowed_hosts.length > 0) {
    const listed = targetScope.allowed_hosts.some((h) => String(h).toLowerCase() === target.toLowerCase());
    return listed
      ? { decision: 'allowed', reason: `hostname ${target} is in allowed_hosts.` }
      : { decision: 'PERMISSION_REQUIRED', reason: `hostname ${target} is not in allowed_hosts.` };
  }
  return {
    decision: 'allowed',
    reason: `hostname ${target} has no allowed_hosts constraint on record.`,
    note: 'Hostname scope is deferred to resolution time (jobs.go parity: resolve is not a scope decision); a resolution landing outside the authorized scope must still be refused.',
  };
}

// True when every address in `inner` CIDR is inside `outer` CIDR.
// Used for lan_discovery: the scanned subnet must fit inside an
// authorized scope, not merely overlap it at its base address.
// Handles IPv4 and IPv6; mixed families never contain each other.
function cidrContains(outer, inner) {
  const o4 = parseIpv4Cidr(outer);
  const n4 = parseIpv4Cidr(inner);
  if (o4 && n4) {
    if (o4.mask > n4.mask) return false; // outer must be at least as wide
    return ((n4.network & o4.mask) >>> 0) === o4.network;
  }
  const oParts = String(outer).split('/');
  const nParts = String(inner).split('/');
  if (oParts.length !== 2 || nParts.length !== 2) return false;
  const oPrefix = Number(oParts[1]);
  const nPrefix = Number(nParts[1]);
  const oNet = parseIpv6(oParts[0]);
  const nNet = parseIpv6(nParts[0]);
  if (oNet === null || nNet === null || !Number.isInteger(oPrefix) || !Number.isInteger(nPrefix)) return false;
  if (oPrefix > nPrefix) return false;
  if (oPrefix === 0) return true;
  const mask = ((1n << BigInt(oPrefix)) - 1n) << BigInt(128 - oPrefix);
  return (nNet & mask) === (oNet & mask);
}

// --- Dispatch decision ----------------------------------------------------
// The server-side dispatch decision for one job against one agent.
// `agent` carries the enrollment state the server knows: id, status,
// authorizedScopes, and the capability flags the agent reports
// (pcapEnabled, snmpConfigured). The flags default to the agent's own
// §14.1 defaults (jobs.go): with no explicit enablement, pcap_capture
// and snmp_poll are disabled and dispatch refuses them — the server
// never dispatches a job the agent must refuse.
// Returns { decision: 'allowed' | 'PERMISSION_REQUIRED' | 'NOT_SUPPORTED',
//   reason, jobType }.
export function dispatchAgentJob({ job, agent, targetScope = null }) {
  const jobType = job?.jobType ?? job?.job_type;
  if (!AGENT_JOB_TYPES.includes(jobType)) {
    return { decision: 'NOT_SUPPORTED', reason: `unknown job type ${jobType}.`, jobType: jobType ?? null };
  }
  if (!agent || typeof agent.id !== 'string' || agent.id === '') {
    return { decision: 'PERMISSION_REQUIRED', reason: 'no agent identity on record.', jobType };
  }
  if (agent.status === 'revoked') {
    return { decision: 'PERMISSION_REQUIRED', reason: 'agent is revoked.', jobType };
  }
  // Capability gates (jobs.go §14.1, mirrored server-side).
  if (jobType === 'pcap_capture' && agent.pcapEnabled !== true) {
    return { decision: 'NOT_SUPPORTED', reason: 'pcap_capture disabled (Npcap not installed / not enabled).', jobType };
  }
  if (jobType === 'snmp_poll' && agent.snmpConfigured !== true) {
    return { decision: 'NOT_SUPPORTED', reason: 'snmp_poll disabled (no SNMP device configured).', jobType };
  }
  if (job.parameters !== undefined && (typeof job.parameters !== 'object' || job.parameters === null || Array.isArray(job.parameters))) {
    return { decision: 'NOT_SUPPORTED', reason: 'job parameters must be an object.', jobType };
  }
  // Cloud metadata destinations are blocked (jobs.go blockedDestination).
  const target = jobTarget(job);
  if ((jobType === 'tcp_connect' || jobType === 'tls_check') && typeof target === 'string'
    && (target === '169.254.169.254' || target === 'fd00:ec2::254' || target === 'fe80::a9fe:a9fe')) {
    return { decision: 'NOT_SUPPORTED', reason: 'blocked destination (cloud metadata address).', jobType };
  }
  const scope = validateAgentScope({ agent, job, targetScope });
  return { decision: scope.decision, reason: scope.reason, jobType, ...(scope.note ? { note: scope.note } : {}) };
}
