/**
 * FS AI NetMonitor — Phase 6 Round 4 advanced network intelligence (6.8).
 * 2026-12-11. Isolated workspace only. $0: local harness only, 0 D1
 * writes, 0 Worker invocations, 0 Neurons, no production anything, no
 * migration, NO live run of any kind. Live proofs wait for the D-P6-17
 * batch authorization round (form-only until the owner authorizes).
 *
 * Scope (bundle Round 4 builds (1)-(3), D-P6-11 (a) full 6.8 one-pass):
 * #21 SNMP depth (v3-first, GET/GETNEXT/WALK only, OID allowlist,
 * credentials agent-side only, v2c explicit per-device opt-in gating),
 * #22 sensors, #25 Wi-Fi survey depth, topology mapping,
 * interface-traffic analytics, #23 PCAP aggregates (raw capture stays
 * local — aggregates only ever leave the agent; manual Npcap install
 * per S-8 FAIL), #41 scheduled feeds (Globalping unauthenticated
 * 250/hour stands, D-P6-12 (b); no account/token created), Gate 5-B
 * evidence state (D-P6-10 (a): where a host exists — none does, so
 * UNMEASURED, recorded honestly, never claimed proven).
 *
 * Measurement Truth System throughout: every analyzer returns
 * { source, method, quality, state, label } where label is REAL only
 * when the caller declares measured agent input ('agent_measured');
 * harness fixtures and any other provenance are SIMULATED. No
 * arbitrary health score is computed anywhere; every derived figure
 * discloses its formula. Unknown stays null — never 0, never invented.
 *
 * Hardware honesty (D-P6-11): the owner has no PC and no iPhone, and
 * no real SNMP device / Windows host exists in this environment.
 * Everything here is built + harness-tested; hardware proof is
 * UNMEASURED and labelled as such (ADVANCED_EVIDENCE_STATE).
 */
import {
  SNMP_POLICY, isAllowedOid, findCredentialKeys, validateSnmpJob,
} from './snmp.mjs';
import { AGENT_JOB_TYPES, GATE_5B_STATUS } from './agentTools.mjs';

// --- Evidence state per advanced tool (Gate 6-B honesty) -------------------
// Built + harness-tested is NOT evidenced on hardware. Every tool below
// stays UNMEASURED until a live proof runs under D-P6-17 (or a host /
// device exists). Nothing here claims REAL on a hardware basis.
export const ADVANCED_EVIDENCE_STATE = Object.freeze({
  snmp_depth_21: Object.freeze({ built: true, hardware_evidence: 'UNMEASURED', reason: 'No real SNMP device in this environment; agent v0.2.0 implements SNMPv2c GET only, v3 execution unproven.' }),
  sensors_22: Object.freeze({ built: true, hardware_evidence: 'UNMEASURED', reason: 'No Windows host (owner has no PC); sensor readings are agent-local and unverified against OS-native equivalents (Gate 5-B).' }),
  pcap_aggregates_23: Object.freeze({ built: true, hardware_evidence: 'UNMEASURED', reason: 'Npcap cannot be bundled (S-8 FAIL, manual install); no capture host exists here. Aggregates-only contract is harness-tested; raw capture never leaves the agent.' }),
  wifi_survey_25: Object.freeze({ built: true, hardware_evidence: 'UNMEASURED', reason: 'No Windows host / Wi-Fi radio survey proof; analysis math is harness-tested on labelled SIMULATED fixtures.' }),
  topology: Object.freeze({ built: true, hardware_evidence: 'UNMEASURED', reason: 'Graph construction is harness-tested; no live LAN discovery proof (Gate 5-B).' }),
  interface_traffic: Object.freeze({ built: true, hardware_evidence: 'UNMEASURED', reason: 'Counter arithmetic (incl. 32-bit wrap) is harness-tested; no live interface counters measured.' }),
  scheduled_feeds_41: Object.freeze({ built: true, hardware_evidence: 'UNMEASURED', reason: 'Globalping unauthenticated 250/hour planning only (D-P6-12 (b)); no live Globalping call made, no account/token created.' }),
});

// Provenance -> truth label. REAL is claimed only for declared measured
// agent input; everything else (fixtures, imports, unknown) is SIMULATED.
export function truthLabel(provenance) {
  return provenance === 'agent_measured' ? 'REAL' : 'SIMULATED';
}

function truth({ source, method, provenance, quality = 'MEASURED', state = 'SUCCESS' }) {
  const label = truthLabel(provenance);
  return Object.freeze({
    source, method,
    quality: label === 'REAL' ? quality : 'DEMO',
    state, label,
    provenance: provenance ?? 'unspecified',
  });
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// --- (1) #21 SNMP depth -----------------------------------------------------
// Read-only operations only. SET is never dispatchable (read-only
// monitoring; a write operation would need its own owner decision).
export const SNMP_READ_OPERATIONS = Object.freeze(['GET', 'GETNEXT', 'WALK']);
export const SNMP_WALK_LIMITS = Object.freeze({
  maxRowsPerWalk: 500,       // bounded subtree read; a walk is not a dump
  maxIterations: 500,        // one GETNEXT per row, hard stop
  maxOidsPerJob: SNMP_POLICY.maxOidsPerJob,
});
export const SNMP_V3_SECURITY_LEVELS = Object.freeze(['authPriv', 'authNoPriv', 'noAuthNoPriv']);

// Validates one depth operation against policy. Credentials are
// agent-side only: any credential key anywhere in the request rejects
// it (P4-T12 line 146). v3 is the default; v2c needs the explicit
// per-device opt-in (validateSnmpJob enforces it). The agent-capability
// flag records execution reality: agent v0.2.0 has no v3, so a v3
// operation is policy-allowed but execution-UNMEASURED until the agent
// gains v3 and a device proves it.
export function validateSnmpOperation(input = {}) {
  const { operation, oids, version = null, securityLevel = null, device = null, agentCapabilities = null, maxRows = null } = input;
  const problems = [];
  // Credential sweep over the WHOLE input (device record included):
  // credentials are agent-side only and must never ride in a request.
  for (const hit of findCredentialKeys(input)) {
    problems.push(`credential key ${hit} must never leave the agent (P4-T12 line 146).`);
  }
  if (!SNMP_READ_OPERATIONS.includes(operation)) {
    problems.push(`operation ${operation ?? 'missing'} is not dispatchable; read-only ${SNMP_READ_OPERATIONS.join('/')} only (SET is never allowed).`);
  }
  if (!Array.isArray(oids) || oids.length === 0) {
    problems.push('oids explicit list is required.');
  } else {
    if (oids.length > SNMP_WALK_LIMITS.maxOidsPerJob) {
      problems.push(`oids max ${SNMP_WALK_LIMITS.maxOidsPerJob} per job.`);
    }
    for (const oid of oids) {
      if (typeof oid !== 'string' || !/^\d+(\.\d+)*\.?$/.test(oid)) problems.push(`malformed OID: ${oid}.`);
      else if (!isAllowedOid(oid)) problems.push(`OID outside allowlist: ${oid}.`);
    }
  }
  if (maxRows !== null && (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > SNMP_WALK_LIMITS.maxRowsPerWalk)) {
    problems.push(`maxRows must be an integer in 1-${SNMP_WALK_LIMITS.maxRowsPerWalk}.`);
  }
  const effectiveVersion = version ?? device?.snmpVersion ?? SNMP_POLICY.versionDefault;
  if (effectiveVersion !== 'v3' && effectiveVersion !== 'v2c') {
    problems.push(`unsupported SNMP version: ${effectiveVersion}.`);
  }
  let warning = null;
  if (effectiveVersion === 'v3') {
    const level = securityLevel ?? 'authPriv';
    if (!SNMP_V3_SECURITY_LEVELS.includes(level)) {
      problems.push(`unknown v3 securityLevel: ${level}.`);
    } else if (level === 'noAuthNoPriv') {
      warning = 'v3 noAuthNoPriv gives neither authentication nor privacy; authPriv is the recommended level. Recorded, not hidden.';
    } else if (level === 'authNoPriv') {
      warning = 'v3 authNoPriv authenticates but does not encrypt; authPriv is the recommended level.';
    }
  }
  if (problems.length) return { decision: 'rejected', problems, version: effectiveVersion };
  // Reuse the Phase 5 job gate for target / v2c opt-in / credential keys.
  const jobCheck = validateSnmpJob({
    job: { jobType: 'snmp_poll', parameters: { target: device?.target ?? device?.address ?? 'device', oids, snmp_version: effectiveVersion } },
    device,
  });
  if (jobCheck.decision !== 'allowed') {
    return { decision: 'rejected', problems: [jobCheck.reason], version: effectiveVersion };
  }
  const v3Implemented = agentCapabilities?.snmpV3Implemented === true;
  return {
    decision: 'allowed',
    operation,
    version: effectiveVersion,
    securityLevel: effectiveVersion === 'v3' ? (securityLevel ?? 'authPriv') : null,
    walkLimits: operation === 'WALK'
      ? { maxRows: maxRows ?? SNMP_WALK_LIMITS.maxRowsPerWalk, maxIterations: SNMP_WALK_LIMITS.maxIterations }
      : null,
    ...(warning ? { warning } : {}),
    execution_evidence: effectiveVersion === 'v3' && !v3Implemented ? 'UNMEASURED' : 'UNMEASURED',
    limitation: effectiveVersion === 'v3' && !v3Implemented
      ? 'Agent v0.2.0 implements SNMPv2c GET only; v3 execution is built server-side and harness-tested, hardware proof UNMEASURED (no SNMP device, no v3 agent build proven).'
      : 'No real SNMP device proof exists in this environment; execution evidence UNMEASURED until a D-P6-17 live proof.',
  };
}

// Credential sweep for any depth payload (job, result, aggregate).
export function rejectCredentialKeys(payload) {
  const hits = findCredentialKeys(payload ?? {});
  return hits.length
    ? { valid: false, problems: hits.map((h) => `credential key ${h} must never leave the agent (P4-T12 line 146).`) }
    : { valid: true, problems: [] };
}

// --- Interface-traffic analytics --------------------------------------------
// Rate from two counter samples. Disclosed arithmetic only:
//   delta = current - previous (counter32 wrap adds 2^32 once when the
//   counter decreased AND sysUpTime did not reset; a sysUpTime decrease
//   means device reboot -> delta unknown, rate null, never invented).
//   rate_bps = delta_octets * 8 / elapsed_seconds.
export function interfaceRate({ previous, current, counterBits = 64, provenance = null }) {
  const t = truth({ source: 'local_agent', method: 'snmp', provenance });
  const base = { truth: t, formula: 'rate_bps = delta_octets * 8 / elapsed_seconds' };
  if (!previous || !current || !isNum(previous.octets) || !isNum(current.octets) || previous.octets < 0 || current.octets < 0
      || !isNum(previous.at_ms) || !isNum(current.at_ms)) {
    return { ...base, state: 'FAILED', rate_bps: null, reason: 'two numeric counter samples with timestamps are required.' };
  }
  const elapsed_s = (current.at_ms - previous.at_ms) / 1000;
  if (elapsed_s <= 0) {
    return { ...base, state: 'FAILED', rate_bps: null, reason: 'samples must be in time order with a positive interval.' };
  }
  if (isNum(previous.sys_uptime_ticks) && isNum(current.sys_uptime_ticks)
      && current.sys_uptime_ticks < previous.sys_uptime_ticks) {
    return {
      ...base, state: 'PARTIAL', rate_bps: null, delta_octets: null, elapsed_s,
      reason: 'sysUpTime decreased: device rebooted between samples; counter delta is unknown and is not invented.',
    };
  }
  let delta = current.octets - previous.octets;
  let wrapped = false;
  if (delta < 0) {
    if (counterBits === 32) {
      delta += 2 ** 32;
      wrapped = true;
    } else {
      return {
        ...base, state: 'PARTIAL', rate_bps: null, delta_octets: null, elapsed_s,
        reason: '64-bit counter decreased without a sysUpTime reset; delta unknown, rate not invented.',
      };
    }
  }
  return {
    ...base, state: 'SUCCESS', delta_octets: delta, elapsed_s, wrapped,
    rate_bps: (delta * 8) / elapsed_s,
  };
}

// --- (2a) #22 sensors --------------------------------------------------------
// Normalizes agent-local sensor readings. A reading without a unit or
// timestamp is rejected, not guessed; staleness is disclosed against
// the caller's max age, never silently presented as current.
export const SENSOR_KINDS = Object.freeze(['temperature_c', 'fan_rpm', 'voltage_v', 'power_w', 'humidity_percent', 'disk_smart_health', 'battery_percent']);
export function normalizeSensors({ readings, now_ms, max_age_ms = 300000, provenance = null }) {
  const t = truth({ source: 'local_agent', method: 'local_os_metric', provenance });
  if (!Array.isArray(readings)) return { truth: t, state: 'FAILED', sensors: [], problems: ['readings must be an array.'] };
  const problems = [];
  const sensors = [];
  readings.forEach((r, i) => {
    if (!r || !SENSOR_KINDS.includes(r.kind)) { problems.push(`readings[${i}]: unknown sensor kind ${r?.kind}.`); return; }
    if (!isNum(r.value)) { problems.push(`readings[${i}]: value must be a finite number.`); return; }
    if (!Number.isInteger(r.measured_at) || r.measured_at <= 0) { problems.push(`readings[${i}]: measured_at epoch-ms required.`); return; }
    if (isNum(now_ms) && r.measured_at > now_ms + 60000) { problems.push(`readings[${i}]: measured_at is in the future.`); return; }
    const range = { temperature_c: [-60, 200], fan_rpm: [0, 100000], voltage_v: [0, 1000], power_w: [0, 100000], humidity_percent: [0, 100], battery_percent: [0, 100] }[r.kind];
    if (range && (r.value < range[0] || r.value > range[1])) { problems.push(`readings[${i}]: value outside plausible ${r.kind} range.`); return; }
    const age_ms = isNum(now_ms) ? now_ms - r.measured_at : null;
    sensors.push({
      kind: r.kind, value: r.value, label: typeof r.label === 'string' ? r.label : null,
      measured_at: r.measured_at, age_ms,
      stale: age_ms !== null && age_ms > max_age_ms,
    });
  });
  return {
    truth: t, state: problems.length && sensors.length === 0 ? 'FAILED' : problems.length ? 'PARTIAL' : 'SUCCESS',
    sensors, problems,
    hardware_evidence: 'UNMEASURED',
  };
}

// --- (2b) #25 Wi-Fi survey depth ---------------------------------------------
// Channel-overlap analysis with a disclosed formula (no health score):
// two 2.4 GHz networks overlap when |channel_a - channel_b| < 5; the
// overlap weight is (5 - |delta|) / 5. 5 GHz 20 MHz channels do not
// overlap unless identical. Interference index for a network = sum over
// overlapping neighbours of weight * max(0, (rssi_neighbour + 100) / 60)
// — a disclosed relative index, not a quality verdict.
export function wifiSurveyAnalysis({ networks, provenance = null }) {
  const t = truth({ source: 'local_agent', method: 'local_os_metric', provenance });
  if (!Array.isArray(networks)) return { truth: t, state: 'FAILED', networks: [], problems: ['networks must be an array.'] };
  const problems = [];
  const valid = [];
  networks.forEach((n, i) => {
    if (!n || typeof n.ssid !== 'string' || !Number.isInteger(n.channel) || n.channel < 1 || n.channel > 233
        || !isNum(n.rssi_dbm) || n.rssi_dbm < -120 || n.rssi_dbm > 0
        || (n.band !== '2.4' && n.band !== '5')) {
      problems.push(`networks[${i}]: ssid, integer channel, numeric rssi_dbm and band '2.4'|'5' are required.`);
      return;
    }
    valid.push(n);
  });
  const overlapWeight = (a, b) => {
    if (a.band !== b.band) return 0;
    if (a.band === '5') return a.channel === b.channel ? 1 : 0;
    const d = Math.abs(a.channel - b.channel);
    return d < 5 ? (5 - d) / 5 : 0;
  };
  const analysed = valid.map((n) => {
    let index = 0;
    let neighbours = 0;
    for (const m of valid) {
      if (m === n) continue;
      const w = overlapWeight(n, m);
      if (w > 0) { neighbours += 1; index += w * Math.max(0, (m.rssi_dbm + 100) / 60); }
    }
    return { ...n, overlapping_neighbours: neighbours, interference_index: Number(index.toFixed(4)) };
  });
  return {
    truth: t,
    state: problems.length && analysed.length === 0 ? 'FAILED' : problems.length ? 'PARTIAL' : 'SUCCESS',
    formula: 'interference_index = sum over overlapping neighbours of overlap_weight * max(0,(rssi_dbm+100)/60); 2.4GHz overlap_weight=(5-|channel delta|)/5 for delta<5; 5GHz same-channel=1 else 0. Relative index only — not a health score.',
    networks: analysed, problems,
    hardware_evidence: 'UNMEASURED',
  };
}

// --- (2c) Topology mapping ----------------------------------------------------
// Builds a node/edge graph from evidence the agent already produces:
// LAN discovery devices, the gateway, traceroute hops. Every edge
// cites its evidence source; nothing is inferred beyond the inputs
// (no invented links between discovered devices).
export function buildTopology({ gateway = null, lanDevices = [], tracerouteHops = [], provenance = null }) {
  const t = truth({ source: 'local_agent', method: 'tcp_connect', provenance, quality: 'INFERRED' });
  const nodes = new Map();
  const edges = [];
  const addNode = (id, kind, label = null) => {
    if (!nodes.has(id)) nodes.set(id, { id, kind, label });
  };
  if (gateway) addNode(`gateway:${gateway}`, 'gateway', gateway);
  for (const d of Array.isArray(lanDevices) ? lanDevices : []) {
    const id = d?.ip ?? d?.mac ?? null;
    if (!id) continue;
    addNode(`device:${id}`, 'device', d.hostname ?? id);
    if (gateway) edges.push({ from: `device:${id}`, to: `gateway:${gateway}`, evidence: 'lan_discovery_same_subnet', inferred: true });
  }
  let prev = gateway ? `gateway:${gateway}` : null;
  for (const hop of Array.isArray(tracerouteHops) ? tracerouteHops : []) {
    const id = hop?.ip ?? null;
    if (!id || id === gateway) continue; // gateway as first hop is not a new node/edge
    addNode(`hop:${id}`, 'traceroute_hop', id);
    if (prev) edges.push({ from: prev, to: `hop:${id}`, evidence: 'traceroute_hop_sequence', inferred: false });
    prev = `hop:${id}`;
  }
  const seenEdge = new Set();
  const dedupedEdges = edges.filter((e) => {
    if (e.from === e.to) return false;
    const k = `${e.from}->${e.to}:${e.evidence}`;
    if (seenEdge.has(k)) return false;
    seenEdge.add(k); return true;
  });
  return {
    truth: t, state: nodes.size ? 'SUCCESS' : 'PARTIAL',
    nodes: [...nodes.values()], edges: dedupedEdges,
    note: 'Device-to-gateway edges are inferred from same-subnet discovery and labelled inferred; no device-to-device link is invented.',
    hardware_evidence: 'UNMEASURED',
  };
}

// --- (2d) #23 PCAP aggregates --------------------------------------------------
// The aggregate contract: counts and distributions only. Raw capture
// (packet bytes, payloads, pcap files) must NEVER leave the agent —
// any raw-shaped field rejects the whole aggregate. Manual Npcap
// install per S-8 FAIL; capture itself is agent-local.
export const PCAP_RAW_FIELD_PATTERNS = Object.freeze(['payload', 'packet_bytes', 'raw', 'pcap', 'capture_file', 'frame_bytes', 'hex_dump']);
export function validatePcapAggregate({ aggregate, provenance = null }) {
  const t = truth({ source: 'local_agent', method: 'local_os_metric', provenance });
  const problems = [];
  if (!aggregate || typeof aggregate !== 'object' || Array.isArray(aggregate)) {
    return { truth: t, valid: false, problems: ['aggregate must be an object.'] };
  }
  // ALLOWLIST, not denylist (audit M-1): only these aggregate fields may
  // leave the agent. Any other key — raw-shaped or not — rejects the
  // whole aggregate, so a renamed raw field cannot slip through.
  const ALLOWED = new Set(['window_seconds', 'total_packets', 'total_bytes', 'protocol_mix', 'top_talkers']);
  for (const k of Object.keys(aggregate)) {
    if (!ALLOWED.has(k)) problems.push(`field ${k} is not in the aggregate allowlist; raw capture must never leave the agent.`);
  }
  if (aggregate.top_talkers !== undefined) {
    if (!Array.isArray(aggregate.top_talkers)) problems.push('top_talkers must be an array of {address, packets, bytes}.');
    else aggregate.top_talkers.forEach((tt, i) => {
      if (!tt || typeof tt !== 'object' || Object.keys(tt).some((k) => !['address', 'packets', 'bytes'].includes(k))
          || typeof tt.address !== 'string' || !isNum(tt.packets) || !isNum(tt.bytes)) {
        problems.push(`top_talkers[${i}] must be exactly {address, packets, bytes}.`);
      }
    });
  }
  for (const field of ['window_seconds', 'total_packets', 'total_bytes']) {
    if (!isNum(aggregate[field]) || aggregate[field] < 0) problems.push(`${field} must be a non-negative number.`);
  }
  if (aggregate.protocol_mix !== undefined) {
    if (typeof aggregate.protocol_mix !== 'object' || aggregate.protocol_mix === null || Array.isArray(aggregate.protocol_mix)) {
      problems.push('protocol_mix must be an object of protocol -> packet count.');
    } else {
      for (const [proto, count] of Object.entries(aggregate.protocol_mix)) {
        if (!/^[a-z0-9_+-]{1,32}$/i.test(proto)) problems.push(`protocol_mix key ${proto} is not a protocol name.`);
        if (!isNum(count) || count < 0) problems.push(`protocol_mix.${proto} must be a non-negative number.`);
      }
    }
  }
  const cred = rejectCredentialKeys(aggregate);
  problems.push(...cred.problems);
  if (problems.length) return { truth: t, valid: false, problems };
  const mix = aggregate.protocol_mix ?? {};
  const mixTotal = Object.values(mix).reduce((a, b) => a + b, 0);
  return {
    truth: t, valid: true, problems: [],
    summary: {
      window_seconds: aggregate.window_seconds,
      total_packets: aggregate.total_packets,
      total_bytes: aggregate.total_bytes,
      packets_per_second: aggregate.window_seconds > 0 ? aggregate.total_packets / aggregate.window_seconds : null,
      protocol_shares: Object.fromEntries(
        Object.entries(mix).map(([p, c]) => [p, mixTotal > 0 ? Number((c / mixTotal).toFixed(4)) : null]),
      ),
      raw_capture_location: 'agent-local only; never uploaded',
    },
    hardware_evidence: 'UNMEASURED',
  };
}

// --- (2e) #41 scheduled feeds ---------------------------------------------------
// Globalping unauthenticated budget planner (D-P6-12 (b): 250 tests/hour
// stands; no account created). Pure planning arithmetic: given feed
// definitions (target, cadence, probes per run), it computes hourly
// consumption, refuses plans over budget, and computes next-due times.
// It makes NO live call.
export const GLOBALPING_UNAUTH_TESTS_PER_HOUR = 250;
export function planScheduledFeeds({ feeds, now_ms, budget_per_hour = GLOBALPING_UNAUTH_TESTS_PER_HOUR, provenance = null }) {
  // The unauthenticated ceiling cannot be overridden upward by a caller;
  // a higher budget needs the authenticated half (owner account, gated).
  budget_per_hour = Math.min(isNum(budget_per_hour) && budget_per_hour > 0 ? budget_per_hour : GLOBALPING_UNAUTH_TESTS_PER_HOUR, GLOBALPING_UNAUTH_TESTS_PER_HOUR);
  const t = truth({ source: 'external_probe', method: 'globalping', provenance, quality: 'ESTIMATED' });
  if (!Array.isArray(feeds)) return { truth: t, state: 'FAILED', problems: ['feeds must be an array.'] };
  const problems = [];
  let hourly = 0;
  const planned = [];
  feeds.forEach((f, i) => {
    if (!f || typeof f.target !== 'string' || f.target === ''
        || !isNum(f.cadence_minutes) || f.cadence_minutes <= 0
        || !Number.isInteger(f.probes_per_run) || f.probes_per_run < 1) {
      problems.push(`feeds[${i}]: target, positive cadence_minutes and integer probes_per_run >= 1 are required.`);
      return;
    }
    const runs_per_hour = 60 / f.cadence_minutes;
    const tests_per_hour = runs_per_hour * f.probes_per_run;
    hourly += tests_per_hour;
    planned.push({
      target: f.target, cadence_minutes: f.cadence_minutes, probes_per_run: f.probes_per_run,
      tests_per_hour: Number(tests_per_hour.toFixed(4)),
      next_due_ms: isNum(now_ms) && Number.isInteger(f.last_run_ms)
        ? f.last_run_ms + f.cadence_minutes * 60000
        : (isNum(now_ms) ? now_ms : null),
      due: isNum(now_ms) && Number.isInteger(f.last_run_ms)
        ? now_ms >= f.last_run_ms + f.cadence_minutes * 60000
        : true,
    });
  });
  const over = hourly > budget_per_hour;
  return {
    truth: t,
    state: problems.length && planned.length === 0 ? 'FAILED' : over ? 'RATE_LIMITED' : problems.length ? 'PARTIAL' : 'SUCCESS',
    budget: { tests_per_hour_limit: budget_per_hour, planned_tests_per_hour: Number(hourly.toFixed(4)), within_budget: !over },
    feeds: planned, problems,
    note: 'Unauthenticated Globalping budget (D-P6-12 (b)); no account/token created; planner makes no live call. Authenticated half stays gated on an owner-created account.',
    hardware_evidence: 'UNMEASURED',
  };
}

// --- (3) Gate 5-B evidence state ------------------------------------------------
// D-P6-10 (a): Gate 5-B evidence where a host exists. No Windows host
// exists in this environment (owner has no PC), so every agent job
// type stays UNMEASURED. This function records that state and the
// proof each type would need; it never upgrades a status.
export function gate5bEvidencePlan({ host = null } = {}) {
  const hostExists = host?.os === 'windows' && host?.agent_binary_runnable === true;
  return {
    gate: '5-B',
    host_exists: hostExists,
    status_by_job_type: Object.freeze({ ...GATE_5B_STATUS }),
    measured_count: 0,
    total_job_types: AGENT_JOB_TYPES.length,
    state: 'UNMEASURED',
    reason: hostExists
      ? 'A Windows host descriptor was supplied, but Gate 5-B proof runs only under the D-P6-17 batch authorization; nothing was run in this build.'
      : 'No Windows host exists in this environment (owner has no PC) and the Go agent is a Windows binary; OS-native verification cannot run. UNMEASURED is a limitation, not a failure and never a pass.',
    proof_needed_per_type: 'Run the agent job type and the OS-native equivalent on the same Windows machine, compare within a stated tolerance, file both outputs with source + window.',
  };
}

// Agent distribution design record (D-P6-16 (a): design-only).
// No signing keys generated, no distribution built, nothing purchased
// (code-signing purchase stays STOPPED under $0).
export const AGENT_DISTRIBUTION_DESIGN = Object.freeze({
  status: 'DESIGN_ONLY',
  // Custody record completed as documentation in Phase 7 Round 4
  // (D-P7-12 (a)): algorithm/rollover/no-unsigned elements recorded;
  // still no key generated, nothing built. Full record:
  // SIGNING_CUSTODY_RECORD in rehearsal.mjs.
  signing_algorithm: 'Ed25519 detached signature over artifact + SHA-256 checksum file (design only)',
  key_rollover: 'New public key published signed by old key before first use; overlap for old-release verification; compromise = published revocation + affected versions listed.',
  no_unsigned_rule: 'No release published unsigned once signing exists; until then honest unsigned warning + checksum, never presented as signed.',
  signing_custody: 'Owner-held signing identity; private key never stored in this workspace, never generated by an agent, never uploaded. Signing happens on owner-controlled hardware at release time (Phase 8 territory).',
  channels: Object.freeze([
    'Direct download from the FS AI site (Windows app link inside the web app, per Blueprint).',
    'Checksum (SHA-256) published beside every download; version + changelog on the download page.',
  ]),
  deferred_by_decision: Object.freeze([
    'RIPE Atlas alternative (P5-T38) — decision-only, not built.',
    'macOS agent distribution (P5-T39) — decision-only, not built.',
    'Pure-local agent mode (P5-T25) — scope question, not a build commitment.',
    'Paid code-signing certificate — STOPPED under $0 (P5-T40–T47).',
  ]),
  keys_generated: false,
  distribution_built: false,
});
