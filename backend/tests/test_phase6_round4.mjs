#!/usr/bin/env node
/**
 * FS AI NetMonitor — Phase 6 Round 4 tests (2026-12-11).
 * Advanced intelligence (6.8; D-P6-11 (a), D-P6-12 (b), D-P6-16 (a),
 * D-P6-10 (a)). Local harness only: SIMULATED fixtures, injected fake
 * DoH transport. $0, 0 D1 writes, 0 Worker invocations, 0 Neurons,
 * NO live run of any kind (D-P6-17 gated).
 */
import {
  ADVANCED_EVIDENCE_STATE, AGENT_DISTRIBUTION_DESIGN, GLOBALPING_UNAUTH_TESTS_PER_HOUR,
  SNMP_READ_OPERATIONS, SNMP_WALK_LIMITS, buildTopology, gate5bEvidencePlan,
  interfaceRate, normalizeSensors, planScheduledFeeds, rejectCredentialKeys,
  truthLabel, validatePcapAggregate, validateSnmpOperation, wifiSurveyAnalysis,
} from '../src/advanced.mjs';
import { quickRun, reverseDnsName } from '../src/probes.mjs';

let passed = 0; let failed = 0; const failures = [];
function assert(c, label, extra = '') {
  if (c) { passed += 1; console.log(`PASS  ${label}`); }
  else { failed += 1; failures.push(label); console.log(`FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
}
function eq(a, b, label) { assert(a === b, label, `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }

const OID = '1.3.6.1.2.1.1.3.0';
const device = { target: '192.0.2.1', snmpVersion: 'v3' };

// --- Truth labelling ---
eq(truthLabel('agent_measured'), 'REAL', 'truth: agent_measured is REAL');
eq(truthLabel('fixture'), 'SIMULATED', 'truth: fixture is SIMULATED');
eq(truthLabel(undefined), 'SIMULATED', 'truth: unspecified provenance is SIMULATED, never REAL');

// --- SNMP depth ---
eq(SNMP_READ_OPERATIONS.join(','), 'GET,GETNEXT,WALK', 'snmp: read-only operations only');
{
  const r = validateSnmpOperation({ operation: 'GET', oids: [OID], device });
  eq(r.decision, 'allowed', 'snmp: v3 GET allowed by policy');
  eq(r.version, 'v3', 'snmp: v3 is the default');
  eq(r.securityLevel, 'authPriv', 'snmp: authPriv default level');
  eq(r.execution_evidence, 'UNMEASURED', 'snmp: v3 execution UNMEASURED (no device, agent v2c-only)');
  assert(r.limitation.includes('UNMEASURED'), 'snmp: limitation stated, not hidden');
}
eq(validateSnmpOperation({ operation: 'SET', oids: [OID], device }).decision, 'rejected', 'snmp: SET never dispatchable');
eq(validateSnmpOperation({ operation: 'GET', oids: ['1.3.6.1.4.1.9999.1'], device }).decision, 'rejected', 'snmp: OID outside allowlist rejected');
eq(validateSnmpOperation({ operation: 'GET', oids: Array(21).fill(OID), device }).decision, 'rejected', 'snmp: >20 OIDs rejected');
{
  const r = validateSnmpOperation({ operation: 'WALK', oids: ['1.3.6.1.2.1.2.2.1.'], device, maxRows: 100 });
  eq(r.decision, 'allowed', 'snmp: bounded WALK allowed');
  eq(r.walkLimits.maxRows, 100, 'snmp: walk row bound carried');
  eq(r.walkLimits.maxIterations, SNMP_WALK_LIMITS.maxIterations, 'snmp: walk iteration hard stop');
}
eq(validateSnmpOperation({ operation: 'WALK', oids: [OID], device, maxRows: 501 }).decision, 'rejected', 'snmp: walk over row cap rejected');
eq(validateSnmpOperation({ operation: 'GET', oids: [OID], version: 'v2c', device }).decision, 'rejected', 'snmp: v2c without per-device opt-in rejected');
eq(validateSnmpOperation({ operation: 'GET', oids: [OID], version: 'v2c', device: { ...device, snmpV2cOptIn: true } }).decision, 'allowed', 'snmp: v2c with explicit per-device opt-in allowed');
{
  const r = validateSnmpOperation({ operation: 'GET', oids: [OID], device, securityLevel: 'noAuthNoPriv' });
  eq(r.decision, 'allowed', 'snmp: noAuthNoPriv policy-allowed');
  assert(r.warning.includes('neither authentication nor privacy'), 'snmp: noAuthNoPriv warning recorded');
}
eq(validateSnmpOperation({ operation: 'GET', oids: [OID], device, securityLevel: 'bogus' }).decision, 'rejected', 'snmp: unknown security level rejected');
eq(rejectCredentialKeys({ nested: { authPassword: 'x' } }).valid, false, 'snmp: credential key anywhere rejected');
eq(rejectCredentialKeys({ oids: [OID] }).valid, true, 'snmp: clean payload passes credential sweep');

// --- Interface traffic ---
{
  const r = interfaceRate({ previous: { octets: 1000, at_ms: 0 }, current: { octets: 3000, at_ms: 10000 }, provenance: 'fixture' });
  eq(r.rate_bps, 1600, 'iface: rate = delta*8/elapsed (2000*8/10)');
  eq(r.truth.label, 'SIMULATED', 'iface: fixture labelled SIMULATED');
  eq(r.truth.quality, 'DEMO', 'iface: simulated quality is DEMO, not MEASURED');
}
{
  const r = interfaceRate({ previous: { octets: 2 ** 32 - 100, at_ms: 0, sys_uptime_ticks: 5000 }, current: { octets: 100, at_ms: 1000, sys_uptime_ticks: 5100 }, counterBits: 32 });
  eq(r.wrapped, true, 'iface: counter32 wrap detected');
  eq(r.delta_octets, 200, 'iface: wrap delta correct');
}
{
  const r = interfaceRate({ previous: { octets: 9000, at_ms: 0, sys_uptime_ticks: 9000 }, current: { octets: 10, at_ms: 1000, sys_uptime_ticks: 100 } });
  eq(r.rate_bps, null, 'iface: reboot (sysUpTime reset) -> rate null, never invented');
  eq(r.state, 'PARTIAL', 'iface: reboot state PARTIAL');
}
eq(interfaceRate({ previous: { octets: 5, at_ms: 1000 }, current: { octets: 9, at_ms: 1000 } }).state, 'FAILED', 'iface: zero interval rejected');
eq(interfaceRate({ previous: { octets: 9000, at_ms: 0 }, current: { octets: 10, at_ms: 1000 }, counterBits: 64 }).rate_bps, null, 'iface: 64-bit decrease without reset -> null');

// --- Sensors ---
{
  const now = 1000000;
  const r = normalizeSensors({ now_ms: now, readings: [
    { kind: 'temperature_c', value: 61.5, measured_at: now - 1000, label: 'CPU' },
    { kind: 'fan_rpm', value: 1200, measured_at: now - 999999 },
    { kind: 'bogus', value: 1, measured_at: now },
    { kind: 'voltage_v', value: 'x', measured_at: now },
  ] });
  eq(r.sensors.length, 2, 'sensors: valid readings kept, invalid rejected not guessed');
  eq(r.sensors[0].stale, false, 'sensors: fresh reading not stale');
  eq(r.sensors[1].stale, true, 'sensors: old reading disclosed stale');
  eq(r.state, 'PARTIAL', 'sensors: partial state with problems listed');
  eq(r.hardware_evidence, 'UNMEASURED', 'sensors: hardware evidence UNMEASURED');
}

// --- Wi-Fi depth ---
{
  const r = wifiSurveyAnalysis({ networks: [
    { ssid: 'Home', channel: 6, band: '2.4', rssi_dbm: -50 },
    { ssid: 'Neighbour', channel: 6, band: '2.4', rssi_dbm: -70 },
    { ssid: 'Far', channel: 1, band: '2.4', rssi_dbm: -80 },
    { ssid: 'Five', channel: 36, band: '5', rssi_dbm: -55 },
  ] });
  const home = r.networks.find((n) => n.ssid === 'Home');
  eq(home.overlapping_neighbours, 1, 'wifi: ch6 overlaps ch6 only (ch1 delta 5 is not <5; 5GHz separate band)');
}
{
  const r = wifiSurveyAnalysis({ networks: [
    { ssid: 'Home', channel: 6, band: '2.4', rssi_dbm: -50 },
    { ssid: 'Neighbour', channel: 8, band: '2.4', rssi_dbm: -40 },
  ] });
  const home = r.networks.find((n) => n.ssid === 'Home');
  // weight (5-2)/5=0.6; rssi factor ( -40+100)/60=1 => index 0.6
  eq(home.interference_index, 0.6, 'wifi: interference index matches disclosed formula');
  assert(r.formula.includes('not a health score'), 'wifi: formula disclosed, no health score');
  eq(r.hardware_evidence, 'UNMEASURED', 'wifi: hardware evidence UNMEASURED');
}
eq(wifiSurveyAnalysis({ networks: [{ ssid: 'X' }] }).state, 'FAILED', 'wifi: malformed network rejected');

// --- Topology ---
{
  const r = buildTopology({
    gateway: '192.168.1.1',
    lanDevices: [{ ip: '192.168.1.10', hostname: 'phone' }, { ip: '192.168.1.11' }, {}],
    tracerouteHops: [{ ip: '10.0.0.1' }, { ip: '203.0.113.1' }],
  });
  eq(r.nodes.length, 5, 'topology: gateway + 2 devices + 2 hops');
  eq(r.edges.filter((e) => e.inferred).length, 2, 'topology: device-gateway edges labelled inferred');
  eq(r.edges.filter((e) => e.evidence === 'traceroute_hop_sequence').length, 2, 'topology: hop sequence edges from evidence');
  assert(!r.edges.some((e) => e.from.startsWith('device:') && e.to.startsWith('device:')), 'topology: no invented device-to-device link');
}

// --- PCAP aggregates ---
{
  const okAgg = validatePcapAggregate({ aggregate: { window_seconds: 60, total_packets: 6000, total_bytes: 600000, protocol_mix: { tcp: 4500, udp: 1500 } } });
  eq(okAgg.valid, true, 'pcap: aggregate-only accepted');
  eq(okAgg.summary.packets_per_second, 100, 'pcap: pps arithmetic');
  eq(okAgg.summary.protocol_shares.tcp, 0.75, 'pcap: protocol share arithmetic');
  eq(okAgg.summary.raw_capture_location, 'agent-local only; never uploaded', 'pcap: raw stays local stated');
}
eq(validatePcapAggregate({ aggregate: { window_seconds: 60, total_packets: 1, total_bytes: 1, payload: 'abc' } }).valid, false, 'pcap: raw payload field rejects whole aggregate');
eq(validatePcapAggregate({ aggregate: { window_seconds: 60, total_packets: 1, total_bytes: 1, nested: { pcap_file: 'x' } } }).valid, false, 'pcap: nested raw field rejected');
eq(validatePcapAggregate({ aggregate: { window_seconds: -1, total_packets: 1, total_bytes: 1 } }).valid, false, 'pcap: negative window rejected');

// --- Scheduled feeds ---
eq(GLOBALPING_UNAUTH_TESTS_PER_HOUR, 250, 'feeds: unauthenticated budget 250/hour (D-P6-12 b)');
{
  const now = 100000000;
  const r = planScheduledFeeds({ now_ms: now, feeds: [
    { target: 'example.com', cadence_minutes: 5, probes_per_run: 5, last_run_ms: now - 6 * 60000 },
    { target: 'example.org', cadence_minutes: 60, probes_per_run: 10, last_run_ms: now },
  ] });
  eq(r.budget.planned_tests_per_hour, 70, 'feeds: hourly arithmetic 12*5 + 1*10 = 70');
  eq(r.budget.within_budget, true, 'feeds: within unauthenticated budget');
  eq(r.feeds[0].due, true, 'feeds: overdue feed due');
  eq(r.feeds[1].due, false, 'feeds: fresh feed not due');
  assert(r.note.includes('no account/token created'), 'feeds: no account created stated');
}
{
  const r = planScheduledFeeds({ now_ms: 0, feeds: [{ target: 'x.example', cadence_minutes: 1, probes_per_run: 10 }] });
  eq(r.state, 'RATE_LIMITED', 'feeds: over-budget plan refused as RATE_LIMITED (600 > 250)');
  eq(r.budget.within_budget, false, 'feeds: over budget flagged');
}

// --- Gate 5-B + evidence state + distribution design ---
{
  const g = gate5bEvidencePlan();
  eq(g.state, 'UNMEASURED', 'gate5b: UNMEASURED without a Windows host');
  eq(g.measured_count, 0, 'gate5b: nothing measured');
  assert(Object.values(g.status_by_job_type).every((s) => s === 'UNMEASURED'), 'gate5b: every job type UNMEASURED');
  eq(gate5bEvidencePlan({ host: { os: 'windows', agent_binary_runnable: true } }).state, 'UNMEASURED', 'gate5b: even with host descriptor, proof waits for D-P6-17 — not run here');
}
assert(Object.values(ADVANCED_EVIDENCE_STATE).every((e) => e.built && e.hardware_evidence === 'UNMEASURED'), 'evidence: every advanced tool built + UNMEASURED, none claimed proven');
eq(AGENT_DISTRIBUTION_DESIGN.status, 'DESIGN_ONLY', 'distribution: design-only (D-P6-16 a)');
eq(AGENT_DISTRIBUTION_DESIGN.keys_generated, false, 'distribution: no signing keys generated');
eq(AGENT_DISTRIBUTION_DESIGN.distribution_built, false, 'distribution: nothing built');

// --- quickRun DoH (injected transport; no live call) ---
eq(reverseDnsName('192.0.2.10'), '10.2.0.192.in-addr.arpa', 'doh: reverse name construction');
eq(reverseDnsName('not-an-ip'), null, 'doh: invalid reverse target rejected');
{
  const fake = { query: async (name, type) => ({ answers: [{ type, data: type === 'PTR' ? 'host.example' : '192.0.2.10', ttl: 300 }], resolver: 'fixture-doh', latency_ms: 12 }) };
  const dns = await quickRun({ checkType: 'dns_lookup', target: 'example.com', dohTransport: fake });
  eq(dns.result.execution_state, 'SUCCESS', 'doh: dns_lookup via injected transport succeeds (fixture)');
  eq(dns.result.method, 'dns_over_https', 'doh: method dns_over_https');
  eq(dns.stored, false, 'doh: quick-run result never stored');
  // Phase 7 Round 1 conforming fixture change (2026-12-11): reverse_dns
  // target was 192.0.2.10 (TEST-NET-1 documentation range); T-PRIV-01 fix
  // D-P7R1-1 now rejects private/reserved literals before any resolver
  // query, so the fixture uses a public address. Assertion unchanged.
  const rev = await quickRun({ checkType: 'reverse_dns', target: '93.184.216.34', dohTransport: fake });
  eq(rev.result.value.name, '34.216.184.93.in-addr.arpa', 'doh: reverse_dns queries PTR name');
  const none = await quickRun({ checkType: 'dns_lookup', target: 'example.com', dohTransport: { query: async () => ({ answers: [] }) } });
  eq(none.result.execution_state, 'PARTIAL', 'doh: no answers is PARTIAL, not faked SUCCESS');
}
{
  const stub = await quickRun({ checkType: 'dns_lookup', target: 'example.com' });
  eq(stub.result.execution_state, 'NOT_SUPPORTED', 'doh: without transport the honest stub stands (no silent fake)');
}
eq((await quickRun({ checkType: 'port_scan', target: 'example.com' })).status, 422, 'doh: allowlist 422 unchanged');

// --- Audit fix regressions (file 38, M-1/M-2 + Lows) ---
eq(validatePcapAggregate({ aggregate: { window_seconds: 60, total_packets: 1, total_bytes: 1, data: 'x' } }).valid, false, 'audit M-1: renamed raw field (data) rejected by allowlist');
eq(validatePcapAggregate({ aggregate: { window_seconds: 60, total_packets: 1, total_bytes: 1, packetData: 'x' } }).valid, false, 'audit M-1: packetData rejected by allowlist');
eq(validatePcapAggregate({ aggregate: { window_seconds: 60, total_packets: 1, total_bytes: 1, top_talkers: [{ address: '192.0.2.1', packets: 1, bytes: 2, payload: 'x' }] } }).valid, false, 'audit M-1: top_talker extra field rejected');
eq(validateSnmpOperation({ operation: 'GET', oids: [OID], device: { target: '192.0.2.1', authPassword: 'x' } }).decision, 'rejected', 'audit M-2: credential in device record rejected');
eq(validateSnmpOperation({ operation: 'GET', oids: ['1.3.6.1.2.1.1.evil'], device }).decision, 'rejected', 'audit Low: malformed OID rejected');
eq(planScheduledFeeds({ now_ms: 0, budget_per_hour: 100000, feeds: [{ target: 'x.example', cadence_minutes: 1, probes_per_run: 10 }] }).budget.tests_per_hour_limit, 250, 'audit Low: budget override clamped to unauthenticated 250');
eq(normalizeSensors({ now_ms: 1000, readings: [{ kind: 'temperature_c', value: 9999, measured_at: 999 }] }).sensors.length, 0, 'audit Low: implausible sensor value rejected');
eq(wifiSurveyAnalysis({ networks: [{ ssid: 'X', channel: 999, band: '2.4', rssi_dbm: 50 }] }).state, 'FAILED', 'audit Low: implausible wifi channel/rssi rejected');
{
  const t = buildTopology({ gateway: '192.168.1.1', lanDevices: [{ ip: '192.168.1.10' }, { ip: '192.168.1.10' }], tracerouteHops: [{ ip: '192.168.1.1' }] });
  eq(t.edges.length, 1, 'audit Low: topology duplicate/self-loop edges deduped');
}
{
  const boom = await quickRun({ checkType: 'dns_lookup', target: 'example.com', dohTransport: { query: async () => { throw new Error('down'); } } });
  eq(boom.result.execution_state, 'FAILED', 'audit Low: DoH transport throw -> FAILED result, not a crash');
  const revStub = await quickRun({ checkType: 'reverse_dns', target: '93.184.216.34' }); // public fixture, see D-P7R1-1 note above
  eq(revStub.result.method, 'dns_over_https', 'audit Low: reverse_dns stub method is dns_over_https');
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) { console.log(`FAILURES: ${failures.join(' | ')}`); process.exit(1); }
