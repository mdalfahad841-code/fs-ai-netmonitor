#!/usr/bin/env node
/**
 * FS AI NetMonitor — Round 2 agent-tools tests (P5-T19).
 * Phase 5 engine build, Round 2 (2026-12-09). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call. No D1 database, no wrangler command.
 *
 * Exercises backend/src/agentTools.mjs (pure functions, no store):
 * the 15-type allowlist (referenced from validate.mjs, not redefined),
 * per-type result methods, result validation (method / probe_source /
 * truth contract / value shape), scope re-validation, the dispatch
 * decision, the #26 agent path for intranet targets, and the Gate 5-B
 * status (UNMEASURED for every type — recorded as a limitation, never
 * as a pass).
 *
 * What these tests do NOT claim: Gate 5-B. There is no Windows host
 * here (the owner has no PC) and the Go agent is a Windows binary, so
 * OS-native verification of agent job types is UNMEASURED. These tests
 * verify the SERVER-side paths locally (validation, dispatch,
 * ingestion); they assert that no type is presented as REAL.
 */
import {
  AGENT_JOB_TYPES, RESULT_METHOD, RESULT_METHOD_ALIASES, P5_T19_TOOL_MAP,
  GATE_5B_STATUS, GATE_5B_NOTE, gate5bStatus, isReal,
  validateAgentResult, validateAgentScope, dispatchAgentJob,
} from '../src/agentTools.mjs';
import { JOB_TYPES, CHECK_PROBE_SOURCES } from '../src/validate.mjs';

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
function hasProblem(res, field, label) {
  assert(!res.valid && res.problems.some((p) => p.field === field), label, `problems: ${JSON.stringify(res.problems)}`);
}

const NOW = 1_700_000_000_000;

// Valid result values per type, read from the Go agent's result shapes
// (probes.go / probes_native.go). sample_count/confidence follow the
// truth derivation (1 sample -> low; 2-9 -> medium; failed -> none).
const VALID_VALUES = {
  icmp_ping: { target: '192.0.2.10', sent: 4, received: 4, loss_percent: 0, min_ms: 1, avg_ms: 2, max_ms: 3, latencies_ms: [1, 2, 2, 3] },
  tcp_connect: { target: '192.0.2.10', port: 80, connected: true },
  http_check: { url: 'https://example.com/', status: 200, total_ms: 120, body_match: false, body_bytes_read: 512 },
  dns_lookup: { name: 'example.com', record_type: 'A', answers: ['93.184.216.34'], resolver: 'system' },
  dns_leak_probe: {
    probe_domain: 'example.com',
    system_resolver: { latency_ms: 12, error: null, answers: ['93.184.216.34'] },
    direct_resolvers: [{ resolver: 'Cloudflare', ip: '1.1.1.1', latency_ms: 9, answers: ['93.184.216.34'] }],
    resolvers_agreeing_with_system: 1, resolvers_answered: 1,
    limitation: 'The OS resolver identity cannot be proven from this host without a cooperating authoritative test domain.',
  },
  tls_check: { target: 'example.com', port: 443, tls_version: 'TLS 1.3', verified: true },
  traceroute: { target: '192.0.2.10', hops: [{ hop: 1, ip: '192.0.2.1', rtt_ms: [1], reached: false }, { hop: 2, ip: '192.0.2.10', rtt_ms: [2], reached: true }], reached_target: true },
  port_scan: { target: '192.0.2.10', ports: [{ port: 80, state: 'open', rtt_ms: 2 }, { port: 443, state: 'closed' }, { port: 22, state: 'filtered' }], open_count: 1, scanned_count: 3 },
  lan_discovery: { subnet: '192.168.1.0/24', devices: [{ ip: '192.168.1.1', mac: 'aa:bb:cc:dd:ee:ff', open_ports: [80] }], device_count: 1, hosts_scanned: 4, truncated_to_1024: false, method_note: 'ICMP echo + TCP connect sweep on common ports + ARP cache' },
  snmp_poll: { target: '192.0.2.1', port: 161, results: [{ oid: '1.3.6.1.2.1.1.3.0', value: 123456, type: 'timeticks' }], snmp_version: 'v2c (read-only GET)' },
  interface_metrics: { interfaces: [{ name: 'eth0', mtu: 1500, mac: 'aa:bb:cc:dd:ee:ff', rx_bytes: 100, tx_bytes: 200, rx_packets: 3, tx_packets: 4, rx_errors: 0, tx_errors: 0 }] },
  device_metrics: { os: 'windows', arch: 'amd64', go_version: 'go1.23', num_cpu: 8, num_goroutine: 12, heap_alloc_bytes: 1000, heap_sys_bytes: 2000, mem_total_bytes: 8000, mem_used_bytes: 4000, mem_available_bytes: 4000, disk_total_bytes: 100000, disk_free_bytes: 50000, uptime_seconds: 3600, cpu_percent: 4.5 },
  wifi_survey: { connected_ssid: 'HomeWiFi', connected_bssid: 'aa:bb:cc:dd:ee:ff', signal_percent: 80, channel: 6, rx_mbps: 50, tx_mbps: 20, networks: [{ ssid: 'HomeWiFi', signal_percent: 80 }], network_count: 1 },
  mtu_discovery: { target: '192.0.2.10', path_mtu_bytes: 1500, inconclusive_timeouts: 0 },
  pcap_capture: { job_type: 'pcap_capture', reason: 'Npcap is installed, but packet capture through the Npcap API is not implemented in this build; install state is detected only' },
};
const SAMPLE_COUNT = {
  icmp_ping: 4, tcp_connect: 1, http_check: 1, dns_lookup: 1, dns_leak_probe: 1,
  tls_check: 1, traceroute: 2, port_scan: 3, lan_discovery: 4, snmp_poll: 1,
  interface_metrics: 1, device_metrics: 1, wifi_survey: 1, mtu_discovery: 1, pcap_capture: 0,
};
function confidenceFor(jobType, state = 'SUCCESS') {
  if (state !== 'SUCCESS' && state !== 'PARTIAL') return 'none';
  return SAMPLE_COUNT[jobType] >= 10 ? 'high' : SAMPLE_COUNT[jobType] <= 1 ? 'low' : 'medium';
}
function makeResult(jobType, overrides = {}) {
  const state = overrides.execution_state || 'SUCCESS';
  const base = {
    probe_source: 'local_agent',
    execution_location: 'local_agent',
    method: RESULT_METHOD[jobType],
    measured_at: NOW,
    data_quality: 'MEASURED',
    execution_state: state,
    confidence: confidenceFor(jobType, state),
    sample_count: SAMPLE_COUNT[jobType],
    success_count: state === 'SUCCESS' ? SAMPLE_COUNT[jobType] : 0,
    value: VALID_VALUES[jobType],
    ...overrides,
  };
  // NOTE: the base sets no error_code/error_message; a SUCCESS fixture
  // carries none unless the caller explicitly overrides them in (to
  // prove the validator rejects them). Do not delete overrides here.
  return base;
}

// ---------------------------------------------------------------------------
// 1. Allowlist: referenced from validate.mjs, not redefined
// ---------------------------------------------------------------------------
deepEq([...AGENT_JOB_TYPES], [...JOB_TYPES], 'AGENT_JOB_TYPES is JOB_TYPES (referenced, not redefined)');
eq(AGENT_JOB_TYPES.length, 15, 'allowlist has exactly 15 job types');
assert(!AGENT_JOB_TYPES.includes('speed_test'), 'speed_test is NOT a job type (C-5: 15th row is pcap_capture)');
assert(!AGENT_JOB_TYPES.includes('run_command') && !AGENT_JOB_TYPES.includes('run_script'), 'no run_command / run_script job type');
assert(Object.isFrozen(AGENT_JOB_TYPES), 'AGENT_JOB_TYPES is frozen');

// ---------------------------------------------------------------------------
// 2. Result method per type (probes.go methodFor)
// ---------------------------------------------------------------------------
const EXPECTED_METHODS = {
  icmp_ping: 'icmp', tcp_connect: 'tcp_connect', http_check: 'https',
  dns_lookup: 'dns_over_https', dns_leak_probe: 'dns_over_https',
  tls_check: 'tls_handshake', traceroute: 'icmp', port_scan: 'tcp_connect',
  lan_discovery: 'tcp_connect', snmp_poll: 'snmp',
  interface_metrics: 'local_os_metric', device_metrics: 'local_os_metric',
  wifi_survey: 'local_os_metric', mtu_discovery: 'icmp',
  pcap_capture: 'local_os_metric',
};
for (const [type, method] of Object.entries(EXPECTED_METHODS)) {
  eq(RESULT_METHOD[type], method, `RESULT_METHOD[${type}] = ${method}`);
}
deepEq(RESULT_METHOD_ALIASES.http_check, ['http'], 'http_check also accepts method http (plain-HTTP URL, probes.go scheme)');
assert(RESULT_METHOD.http_check === 'https', 'http_check canonical method is https');

// ---------------------------------------------------------------------------
// 3. Valid results: all 15 types accepted with matching method
// ---------------------------------------------------------------------------
for (const type of AGENT_JOB_TYPES) {
  // The Go agent emits NOT_SUPPORTED for pcap_capture (always) and
  // PARTIAL for dns_leak_probe (never SUCCESS — probeDNSLeak: the OS
  // resolver identity cannot be proven, so the verdict is PARTIAL).
  // The valid fixture mirrors what the agent actually emits.
  const state = type === 'pcap_capture' ? 'NOT_SUPPORTED' : type === 'dns_leak_probe' ? 'PARTIAL' : 'SUCCESS';
  const overrides = {};
  if (type === 'pcap_capture') {
    Object.assign(overrides, { execution_state: 'NOT_SUPPORTED', error_code: 'NOT_SUPPORTED', error_message: 'pcap needs Npcap', sample_count: 0, success_count: 0, confidence: 'none' });
  }
  if (type === 'dns_leak_probe') {
    Object.assign(overrides, { execution_state: 'PARTIAL', error_code: 'DNS_LEAK_PARTIAL', error_message: 'system vs direct-resolver comparison only; OS resolver identity not proven (see limitation)' });
  }
  const res = validateAgentResult({ jobType: type, result: makeResult(type, overrides) });
  assert(res.valid, `valid ${type} result accepted (${state})`, `problems: ${JSON.stringify(res.problems)}`);
}
// http_check with method http (plain-HTTP URL) is also valid.
{
  const res = validateAgentResult({ jobType: 'http_check', result: makeResult('http_check', { method: 'http', value: { ...VALID_VALUES.http_check, url: 'http://example.com/' } }) });
  assert(res.valid, 'http_check result with method http accepted (plain-HTTP URL)', `problems: ${JSON.stringify(res.problems)}`);
}
// dns_lookup via cloud_probe is valid per the matrix (cloud_probe is allowed).
{
  const res = validateAgentResult({ jobType: 'dns_lookup', result: makeResult('dns_lookup', { probe_source: 'cloud_probe', execution_location: 'cloud_probe' }) });
  assert(res.valid, 'dns_lookup result via cloud_probe accepted (matrix allows cloud_probe)', `problems: ${JSON.stringify(res.problems)}`);
}

// ---------------------------------------------------------------------------
// 4. Method mismatch rejected per type
// ---------------------------------------------------------------------------
hasProblem(validateAgentResult({ jobType: 'traceroute', result: makeResult('traceroute', { method: 'tcp_connect' }) }), 'method', 'traceroute result with method tcp_connect rejected');
hasProblem(validateAgentResult({ jobType: 'snmp_poll', result: makeResult('snmp_poll', { method: 'icmp' }) }), 'method', 'snmp_poll result with method icmp rejected');
hasProblem(validateAgentResult({ jobType: 'port_scan', result: makeResult('port_scan', { method: 'icmp' }) }), 'method', 'port_scan result with method icmp rejected');
hasProblem(validateAgentResult({ jobType: 'dns_leak_probe', result: makeResult('dns_leak_probe', { method: 'http' }) }), 'method', 'dns_leak_probe result with method http rejected');
hasProblem(validateAgentResult({ jobType: 'icmp_ping', result: makeResult('icmp_ping', { method: 'snmp' }) }), 'method', 'icmp_ping result with method snmp rejected');
hasProblem(validateAgentResult({ jobType: 'http_check', result: makeResult('http_check', { method: 'icmp' }) }), 'method', 'http_check result with method icmp rejected (http alias does not cover icmp)');
hasProblem(validateAgentResult({ jobType: 'speed_test', result: makeResult('icmp_ping') }), 'jobType', 'unknown job type speed_test rejected');

// ---------------------------------------------------------------------------
// 5. Agent-only probe_source enforced (DB §7.3 matrix)
// ---------------------------------------------------------------------------
hasProblem(validateAgentResult({ jobType: 'traceroute', result: makeResult('traceroute', { probe_source: 'cloud_probe', execution_location: 'cloud_probe' }) }), 'probe_source', 'cloud_probe traceroute result rejected (traceroute is local_agent-only)');
hasProblem(validateAgentResult({ jobType: 'icmp_ping', result: makeResult('icmp_ping', { probe_source: 'cloud_probe', execution_location: 'cloud_probe' }) }), 'probe_source', 'cloud_probe icmp_ping result rejected');
hasProblem(validateAgentResult({ jobType: 'port_scan', result: makeResult('port_scan', { probe_source: 'external_probe', execution_location: 'external_probe' }) }), 'probe_source', 'external_probe port_scan result rejected');
hasProblem(validateAgentResult({ jobType: 'dns_lookup', result: makeResult('dns_lookup', { probe_source: 'browser', execution_location: 'browser' }) }), 'probe_source', 'browser dns_lookup result rejected (browser is not in the dns_lookup matrix)');
hasProblem(validateAgentResult({ jobType: 'icmp_ping', result: makeResult('icmp_ping', { execution_location: 'cloud_probe' }) }), 'execution_location', 'local_agent result with cloud_probe execution_location rejected');

// ---------------------------------------------------------------------------
// 6. Missing required fields rejected per type
// ---------------------------------------------------------------------------
{
  const v = { ...VALID_VALUES.icmp_ping }; delete v.latencies_ms;
  hasProblem(validateAgentResult({ jobType: 'icmp_ping', result: makeResult('icmp_ping', { value: v }) }), 'value.latencies_ms', 'icmp_ping result without latencies_ms rejected');
  const p = { ...VALID_VALUES.port_scan }; delete p.ports;
  hasProblem(validateAgentResult({ jobType: 'port_scan', result: makeResult('port_scan', { value: p }) }), 'value.ports', 'port_scan result without ports rejected');
  const s = { ...VALID_VALUES.snmp_poll }; delete s.results;
  hasProblem(validateAgentResult({ jobType: 'snmp_poll', result: makeResult('snmp_poll', { value: s }) }), 'value.results', 'snmp_poll result without results rejected');
  const t = { ...VALID_VALUES.traceroute }; delete t.hops;
  hasProblem(validateAgentResult({ jobType: 'traceroute', result: makeResult('traceroute', { value: t }) }), 'value.hops', 'traceroute result without hops rejected');
  const h = { ...VALID_VALUES.http_check }; delete h.status;
  hasProblem(validateAgentResult({ jobType: 'http_check', result: makeResult('http_check', { value: h }) }), 'value.status', 'http_check result without status rejected');
  const m = { ...VALID_VALUES.mtu_discovery }; delete m.path_mtu_bytes;
  hasProblem(validateAgentResult({ jobType: 'mtu_discovery', result: makeResult('mtu_discovery', { value: m }) }), 'value.path_mtu_bytes', 'mtu_discovery result without path_mtu_bytes rejected');
  const l = { ...VALID_VALUES.lan_discovery }; delete l.devices;
  hasProblem(validateAgentResult({ jobType: 'lan_discovery', result: makeResult('lan_discovery', { value: l }) }), 'value.devices', 'lan_discovery result without devices rejected');
}
// FAILED results need only the identifying fields (Go failure paths
// return reduced values), but still need them.
{
  const res = validateAgentResult({
    jobType: 'icmp_ping',
    result: makeResult('icmp_ping', { execution_state: 'FAILED', error_code: 'ICMP_ALL_LOST', error_message: 'no reply', confidence: 'none', success_count: 0, value: { target: '192.0.2.10' } }),
  });
  assert(res.valid, 'FAILED icmp_ping result with only target accepted (reduced failure value)', `problems: ${JSON.stringify(res.problems)}`);
  hasProblem(validateAgentResult({
    jobType: 'icmp_ping',
    result: makeResult('icmp_ping', { execution_state: 'FAILED', error_code: 'ICMP_ALL_LOST', error_message: 'no reply', confidence: 'none', success_count: 0, value: {} }),
  }), 'value.target', 'FAILED icmp_ping result without target rejected');
}

// ---------------------------------------------------------------------------
// 7. Truth-contract rules (truth.go Validate mirror)
// ---------------------------------------------------------------------------
hasProblem(validateAgentResult({ jobType: 'icmp_ping', result: makeResult('icmp_ping', { data_quality: 'DEMO' }) }), 'data_quality', 'DEMO result rejected (never stored)');
hasProblem(validateAgentResult({ jobType: 'icmp_ping', result: makeResult('icmp_ping', { error_code: 'X', error_message: 'y' }) }), 'error_code', 'SUCCESS result carrying error_code rejected');
hasProblem(validateAgentResult({ jobType: 'icmp_ping', result: makeResult('icmp_ping', { execution_state: 'FAILED', confidence: 'none', success_count: 0 }) }), 'error_code', 'FAILED result without error_code rejected');
hasProblem(validateAgentResult({ jobType: 'icmp_ping', result: makeResult('icmp_ping', { measured_at: 0 }) }), 'measured_at', 'measured_at 0 rejected');
hasProblem(validateAgentResult({ jobType: 'icmp_ping', result: makeResult('icmp_ping', { success_count: 5 }) }), 'success_count', 'success_count exceeding sample_count rejected');
hasProblem(validateAgentResult({ jobType: 'icmp_ping', result: makeResult('icmp_ping', { confidence: 'high' }) }), 'confidence', 'wrong derived confidence rejected (4 samples -> medium, not high)');
{
  const res = validateAgentResult({ jobType: 'icmp_ping', result: makeResult('icmp_ping', { value: { ...VALID_VALUES.icmp_ping, community: 'public' } }) });
  hasProblem(res, 'value.community', 'result value containing a credential key rejected (P4-T12)');
}
// pcap_capture: only NOT_SUPPORTED exists (truth vocab gap, probes.go).
hasProblem(validateAgentResult({ jobType: 'pcap_capture', result: makeResult('pcap_capture') }), 'execution_state', 'pcap_capture SUCCESS result rejected (no measured PCAP exists)');

// ---------------------------------------------------------------------------
// 8. Scope re-validation (Security §5.3)
// ---------------------------------------------------------------------------
const SCOPE_AGENT = { id: 'agt_1', status: 'active', authorizedScopes: ['192.168.0.0/16', '203.0.113.0/24'] };
eq(validateAgentScope({ agent: SCOPE_AGENT, job: { jobType: 'icmp_ping', target: '192.168.1.10' } }).decision, 'allowed', 'scope: private intranet IP allowed');
eq(validateAgentScope({ agent: SCOPE_AGENT, job: { jobType: 'icmp_ping', target: '203.0.113.5' } }).decision, 'allowed', 'scope: public IP inside authorized CIDR allowed');
eq(validateAgentScope({ agent: SCOPE_AGENT, job: { jobType: 'icmp_ping', target: '198.51.100.7' } }).decision, 'PERMISSION_REQUIRED', 'scope: public IP outside authorized scopes is PERMISSION REQUIRED');
eq(validateAgentScope({ agent: { id: 'agt_1', authorizedScopes: [] }, job: { jobType: 'icmp_ping', target: '198.51.100.7' } }).decision, 'PERMISSION_REQUIRED', 'scope: public IP with no scope on record is PERMISSION REQUIRED (fail closed, jobs.go parity)');
eq(validateAgentScope({ agent: SCOPE_AGENT, job: { jobType: 'port_scan', target: '192.168.1.10', ports: [80, 443] }, targetScope: { scan_allowed: false } }).decision, 'PERMISSION_REQUIRED', 'scope: port_scan with scan_allowed false is PERMISSION REQUIRED');
eq(validateAgentScope({ agent: SCOPE_AGENT, job: { jobType: 'port_scan', target: '192.168.1.10', ports: [80, 443, 22, 8080] }, targetScope: { scan_allowed: true, ownership_confirmed: true, max_ports: 2 } }).decision, 'PERMISSION_REQUIRED', 'scope: ports over target max_ports is PERMISSION REQUIRED');
eq(validateAgentScope({ agent: SCOPE_AGENT, job: { jobType: 'port_scan', target: '192.168.1.10', ports: [80, 443] }, targetScope: { scan_allowed: true, ownership_confirmed: true, max_ports: 2 } }).decision, 'allowed', 'scope: ports within target max_ports allowed');
eq(validateAgentScope({ agent: SCOPE_AGENT, job: { jobType: 'icmp_ping', target: 'example.com' }, targetScope: { allowed_hosts: ['example.com'] } }).decision, 'allowed', 'scope: hostname in allowed_hosts allowed');
eq(validateAgentScope({ agent: SCOPE_AGENT, job: { jobType: 'icmp_ping', target: 'other.com' }, targetScope: { allowed_hosts: ['example.com'] } }).decision, 'PERMISSION_REQUIRED', 'scope: hostname not in allowed_hosts is PERMISSION REQUIRED');
eq(validateAgentScope({ agent: SCOPE_AGENT, job: { jobType: 'icmp_ping', target: 'other.com' }, targetScope: { address: 'example.com', allowed_hosts: ['example.com'] } }).decision, 'PERMISSION_REQUIRED', 'scope: hostname that is not this target is PERMISSION REQUIRED');
eq(validateAgentScope({ agent: SCOPE_AGENT, job: { jobType: 'lan_discovery', subnet: '192.168.1.0/24' }, targetScope: { scan_allowed: true, ownership_confirmed: true } }).decision, 'allowed', 'scope: private lan_discovery subnet allowed');
eq(validateAgentScope({ agent: SCOPE_AGENT, job: { jobType: 'lan_discovery', subnet: '198.51.100.0/24' } }).decision, 'PERMISSION_REQUIRED', 'scope: public lan_discovery subnet outside scopes is PERMISSION REQUIRED');
eq(validateAgentScope({ agent: SCOPE_AGENT, job: { jobType: 'lan_discovery', subnet: '203.0.113.0/25' }, targetScope: { scan_allowed: true, ownership_confirmed: true } }).decision, 'allowed', 'scope: lan_discovery subnet inside authorized CIDR allowed');
eq(validateAgentScope({ agent: SCOPE_AGENT, job: { jobType: 'device_metrics' } }).decision, 'allowed', 'scope: host-local device_metrics needs no target scope');
eq(validateAgentScope({ agent: SCOPE_AGENT, job: { jobType: 'speed_test', target: '192.168.1.1' } }).decision, 'NOT_SUPPORTED', 'scope: unknown job type is NOT_SUPPORTED');
eq(validateAgentScope({ agent: SCOPE_AGENT, job: { jobType: 'snmp_poll', target: '192.168.1.5' }, targetScope: { scan_allowed: true, ownership_confirmed: true } }).decision, 'allowed', 'scope: snmp_poll to in-scope private device allowed');

// ---------------------------------------------------------------------------
// 9. #26 agent path: intranet targets via agent allowed, via cloud rejected
// ---------------------------------------------------------------------------
{
  const d = dispatchAgentJob({ job: { jobType: 'icmp_ping', target: '192.168.1.10' }, agent: { ...SCOPE_AGENT, pcapEnabled: true, snmpConfigured: true } });
  eq(d.decision, 'allowed', '#26: intranet icmp_ping via agent dispatched (allowed)');
  const cloudResult = validateAgentResult({ jobType: 'icmp_ping', result: makeResult('icmp_ping', { probe_source: 'cloud_probe', execution_location: 'cloud_probe', value: { ...VALID_VALUES.icmp_ping, target: '192.168.1.10' } }) });
  assert(!cloudResult.valid, '#26: same intranet target via cloud_probe rejected (icmp is agent-only)', `problems: ${JSON.stringify(cloudResult.problems)}`);
  const d2 = dispatchAgentJob({ job: { jobType: 'tcp_connect', target: '192.168.1.10', parameters: { port: 80 } }, agent: { ...SCOPE_AGENT, pcapEnabled: true, snmpConfigured: true } });
  eq(d2.decision, 'allowed', '#26: intranet tcp_connect via agent dispatched (allowed)');
}

// ---------------------------------------------------------------------------
// 10. Dispatch decision: all 15 allowed with a capable in-scope agent
// ---------------------------------------------------------------------------
{
  const capable = { ...SCOPE_AGENT, pcapEnabled: true, snmpConfigured: true };
  const targets = {
    icmp_ping: '192.168.1.10', tcp_connect: '192.168.1.10', http_check: '192.168.1.10',
    dns_lookup: 'example.com', dns_leak_probe: null, tls_check: '192.168.1.10',
    traceroute: '192.168.1.10', port_scan: '192.168.1.10', lan_discovery: null,
    snmp_poll: '192.168.1.5', interface_metrics: null, device_metrics: null,
    wifi_survey: null, mtu_discovery: '192.168.1.10', pcap_capture: null,
  };
  for (const type of AGENT_JOB_TYPES) {
    const job = { jobType: type };
    if (targets[type]) job.target = targets[type];
    if (type === 'http_check') job.parameters = { url: 'https://example.com/' };
    if (type === 'lan_discovery') job.subnet = '192.168.1.0/24';
    if (type === 'port_scan') job.parameters = { ports: [80, 443] };
    if (type === 'snmp_poll') job.parameters = { oids: ['1.3.6.1.2.1.1.3.0'] };
    if (type === 'dns_lookup') job.parameters = { name: 'example.com' };
    const d = dispatchAgentJob({ job, agent: capable, targetScope: { scan_allowed: true, ownership_confirmed: true } });
    eq(d.decision, 'allowed', `dispatch: ${type} allowed for capable in-scope agent`, d.reason);
  }
}
eq(dispatchAgentJob({ job: { jobType: 'speed_test' }, agent: SCOPE_AGENT }).decision, 'NOT_SUPPORTED', 'dispatch: unknown job type is NOT_SUPPORTED');
eq(dispatchAgentJob({ job: { jobType: 'icmp_ping', target: '192.168.1.10' }, agent: null }).decision, 'PERMISSION_REQUIRED', 'dispatch: no agent identity is PERMISSION REQUIRED');
eq(dispatchAgentJob({ job: { jobType: 'icmp_ping', target: '192.168.1.10' }, agent: { ...SCOPE_AGENT, status: 'revoked' } }).decision, 'PERMISSION_REQUIRED', 'dispatch: revoked agent is PERMISSION REQUIRED');
eq(dispatchAgentJob({ job: { jobType: 'pcap_capture' }, agent: SCOPE_AGENT }).decision, 'NOT_SUPPORTED', 'dispatch: pcap_capture without pcapEnabled is NOT_SUPPORTED (jobs.go §14.1)');
eq(dispatchAgentJob({ job: { jobType: 'snmp_poll', target: '192.168.1.5' }, agent: SCOPE_AGENT }).decision, 'NOT_SUPPORTED', 'dispatch: snmp_poll without snmpConfigured is NOT_SUPPORTED (jobs.go §14.1)');
eq(dispatchAgentJob({ job: { jobType: 'icmp_ping', target: '198.51.100.7' }, agent: { ...SCOPE_AGENT, pcapEnabled: true, snmpConfigured: true } }).decision, 'PERMISSION_REQUIRED', 'dispatch: out-of-scope public IP is PERMISSION REQUIRED even though the type is allowlisted');
eq(dispatchAgentJob({ job: { jobType: 'tcp_connect', target: '169.254.169.254' }, agent: SCOPE_AGENT }).decision, 'NOT_SUPPORTED', 'dispatch: cloud metadata destination blocked (jobs.go blockedDestination)');
eq(dispatchAgentJob({ job: { jobType: 'icmp_ping', target: '192.168.1.10', parameters: [1] }, agent: SCOPE_AGENT }).decision, 'NOT_SUPPORTED', 'dispatch: non-object parameters rejected');

// ---------------------------------------------------------------------------
// 11. P5-T19 tool map + Gate 5-B: UNMEASURED for every type, nothing REAL
// ---------------------------------------------------------------------------
eq(P5_T19_TOOL_MAP.traceroute, 4, 'P5-T19: traceroute is tool #4');
eq(P5_T19_TOOL_MAP.mtu_discovery, 5, 'P5-T19: mtu_discovery is tool #5');
eq(P5_T19_TOOL_MAP.icmp_ping, 9, 'P5-T19: icmp_ping is tool #9');
eq(P5_T19_TOOL_MAP.port_scan, 18, 'P5-T19: port_scan is tool #18');
eq(P5_T19_TOOL_MAP.lan_discovery, 19, 'P5-T19: lan_discovery is tool #19');
eq(P5_T19_TOOL_MAP.interface_metrics, 24, 'P5-T19: interface_metrics is tool #24');
eq(P5_T19_TOOL_MAP.dns_leak_probe, 36, 'P5-T19: dns_leak_probe is tool #36');
eq(P5_T19_TOOL_MAP.exposure_check, null, 'P5-T19: tool #38 exposure check has NO job type (local-only, not invented)');
for (const type of AGENT_JOB_TYPES) {
  eq(GATE_5B_STATUS[type], 'UNMEASURED', `Gate 5-B status for ${type} is UNMEASURED`);
  eq(gate5bStatus(type), 'UNMEASURED', `gate5bStatus(${type}) is UNMEASURED`);
  assert(isReal(type) === false, `isReal(${type}) is false — dispatch-allowed is not a REAL claim`);
}
eq(gate5bStatus('speed_test'), null, 'gate5bStatus(unknown type) is null');
assert(GATE_5B_NOTE.includes('no Windows host'), 'Gate 5-B note records the missing Windows host as the reason');
assert(Object.keys(GATE_5B_STATUS).length === 15, 'Gate 5-B status covers all 15 types');
assert(CHECK_PROBE_SOURCES.dns_lookup.includes('local_agent'), 'matrix sanity: dns_lookup allows local_agent');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log(`Failures: ${failures.join(', ')}`);
  process.exit(1);
}
