/**
 * FS AI NetMonitor — input validation and enums.
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call.
 * Binding free-tier limits (design constraints, not targets):
 *   Workers 100,000 requests/day (account-wide)
 *   D1 100,000 rows written/day (account-wide); D1 500 MB per database
 *   Workers AI 10,000 Neurons/day
 * Sources: P4-T05 §3 (enums, check_type -> probe_source matrix §3.3,
 * job_type allowlist §3.4, alert_type §3.5), P4-T06 §8 (SSRF rules),
 * P4-T02 §5 (password rules).
 */

export const CHECK_TYPES = Object.freeze([
  'https_rtt', 'http_status', 'http_check', 'dns_lookup', 'dns_propagation', 'reverse_dns',
  'tcp_connect', 'icmp_ping', 'traceroute', 'mtu_discovery', 'tls_check',
  'speed_download', 'speed_upload', 'bufferbloat', 'jitter_loss', 'connection_stability',
  'ssl_tls', 'ssl_expiry', 'domain_expiry', 'http_headers', 'redirect_chain',
  'security_headers', 'subdomain_ct', 'ip_reputation', 'webrtc_leak', 'ipv6_check',
  'dns_leak_probe', 'port_scan', 'lan_discovery', 'snmp_poll', 'interface_metrics',
  'device_metrics', 'pcap_capture', 'wifi_survey', 'global_ping', 'global_http',
  'global_dns', 'global_traceroute', 'multi_location', 'service_status', 'diagnostics_suite',
]);

// DB §7.3 compatibility matrix (union of rows). A check whose probe_source
// is not in this matrix is rejected at creation with 422 VALIDATION_ERROR.
export const CHECK_PROBE_SOURCES = Object.freeze({
  https_rtt: ['browser', 'cloud_probe'],
  http_status: ['browser', 'cloud_probe'],
  http_headers: ['browser', 'cloud_probe'],
  security_headers: ['browser', 'cloud_probe'],
  ssl_tls: ['browser', 'cloud_probe'],
  ssl_expiry: ['browser', 'cloud_probe'],
  domain_expiry: ['browser', 'cloud_probe'],
  connection_stability: ['browser', 'cloud_probe'],
  ipv6_check: ['browser', 'cloud_probe'],
  dns_lookup: ['cloud_probe', 'external_probe', 'local_agent'],
  dns_propagation: ['cloud_probe', 'external_probe'],
  reverse_dns: ['cloud_probe', 'external_probe'],
  ip_reputation: ['cloud_probe', 'external_probe'],
  speed_download: ['browser', 'cloud_probe'],
  speed_upload: ['browser', 'cloud_probe'],
  bufferbloat: ['browser', 'cloud_probe'],
  jitter_loss: ['browser', 'cloud_probe'],
  redirect_chain: ['cloud_probe'],
  subdomain_ct: ['external_probe'],
  global_ping: ['external_probe'],
  global_http: ['external_probe'],
  global_dns: ['external_probe'],
  global_traceroute: ['external_probe'],
  multi_location: ['external_probe'],
  service_status: ['external_probe'],
  icmp_ping: ['local_agent'],
  tcp_connect: ['local_agent'],
  http_check: ['local_agent'],
  dns_leak_probe: ['local_agent'],
  tls_check: ['local_agent'],
  traceroute: ['local_agent'],
  port_scan: ['local_agent'],
  lan_discovery: ['local_agent'],
  snmp_poll: ['local_agent'],
  interface_metrics: ['local_agent'],
  device_metrics: ['local_agent'],
  wifi_survey: ['local_agent'],
  mtu_discovery: ['local_agent'],
  pcap_capture: ['local_agent'],
  diagnostics_suite: ['browser'],
  webrtc_leak: ['browser'],
});

export const JOB_TYPES = Object.freeze([
  'icmp_ping', 'tcp_connect', 'http_check', 'dns_lookup', 'dns_leak_probe',
  'tls_check', 'traceroute', 'port_scan', 'lan_discovery', 'snmp_poll',
  'interface_metrics', 'device_metrics', 'wifi_survey', 'mtu_discovery', 'pcap_capture',
]);
// Deliberately no run_command / run_script / shell job type.

export const ALERT_TYPES = Object.freeze([
  'target_down', 'device_offline', 'high_latency', 'packet_loss', 'high_jitter',
  'ssl_expiry', 'domain_expiry', 'dns_failure', 'service_degradation',
  'agent_offline', 'security_finding',
]);

export const TARGET_KINDS = Object.freeze(['website', 'service', 'device', 'network', 'domain', 'ip']);
export const TARGET_STATUSES = Object.freeze(['healthy', 'warning', 'degraded', 'down', 'unknown', 'maintenance']);
export const AGENT_STATUSES = Object.freeze(['pending', 'active', 'unresponsive', 'offline', 'revoked']);
export const AGENT_OS = Object.freeze(['windows', 'linux', 'macos', 'docker']);
// P5-T104 Option A (delegated 2026-12-09): the RETRY stored status is
// dropped — a retry is the same-row UPDATE back to 'scheduled' (see
// scheduler.mjs retryTransition). The Phase 3 §5.1 RETRY state is
// superseded for stored status; spec-text change only, no schema change.
export const JOB_STATUSES = Object.freeze(['scheduled', 'queued', 'claimed', 'running', 'success', 'failed', 'timeout']);
export const ALERT_STATUSES = Object.freeze(['firing', 'acknowledged', 'resolved', 'suppressed']);
export const SEVERITIES = Object.freeze(['info', 'warning', 'critical']);
export const CHANNEL_TYPES = Object.freeze(['in_app', 'browser_push', 'telegram']);
// Email/SMS are NOT in this enum — added only when a reliable free delivery
// option is verified (OD-4). They are rejected with 422 until approved.
export const RESERVED_CHANNEL_TYPES = Object.freeze(['email', 'sms']);
export const USER_PREF_KEYS = Object.freeze([
  'theme', 'language', 'dashboard_layout', 'isp_plan_mbps',
  'notification_mute_until', 'default_project_id', 'speed_test_size', 'data_retention_days', 'notification_read_alert_ids',
]);

// --- Validation helpers (return an array of { field, message } problems; [] = valid) ---
export function requireString(body, field, { maxLength = 512 } = {}) {
  if (body[field] === undefined || body[field] === null || body[field] === '') {
    return [{ field, message: `${field} is required.` }];
  }
  if (typeof body[field] !== 'string') return [{ field, message: `${field} must be a string.` }];
  if (body[field].length > maxLength) return [{ field, message: `${field} must be at most ${maxLength} characters.` }];
  return [];
}

export function optionalString(body, field, { maxLength = 512 } = {}) {
  if (body[field] === undefined || body[field] === null) return [];
  if (typeof body[field] !== 'string') return [{ field, message: `${field} must be a string.` }];
  if (body[field].length > maxLength) return [{ field, message: `${field} must be at most ${maxLength} characters.` }];
  return [];
}

export function requireEnum(body, field, values) {
  if (body[field] === undefined || body[field] === null) return [{ field, message: `${field} is required.` }];
  if (!values.includes(body[field])) {
    return [{ field, message: `${field} must be one of: ${values.join(', ')}.` }];
  }
  return [];
}

export function requireIntInRange(body, field, min, max) {
  if (body[field] === undefined || body[field] === null) return [{ field, message: `${field} is required.` }];
  if (!Number.isInteger(body[field])) return [{ field, message: `${field} must be an integer.` }];
  if (body[field] < min || body[field] > max) {
    return [{ field, message: `${field} must be between ${min} and ${max}.` }];
  }
  return [];
}

export function validateJsonObject(body, field) {
  if (body[field] === undefined || body[field] === null) return [];
  if (typeof body[field] !== 'object' || Array.isArray(body[field])) {
    return [{ field, message: `${field} must be a JSON object.` }];
  }
  if (JSON.stringify(body[field]).length > 8192) {
    return [{ field, message: `${field} is too large.` }];
  }
  const stack = [body[field]];
  while (stack.length) {
    const current = stack.pop();
    if (!current || typeof current !== 'object') continue;
    for (const [k, v] of Object.entries(current)) {
      if (/token|secret|password|credential|api[_-]?key|private[_-]?key|bearer/i.test(k)) {
        return [{ field, message: `${field} must not contain secret-like keys.` }];
      }
      if (v && typeof v === 'object') stack.push(v);
    }
  }
  return [];
}

export function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

// Check creation: check_type + probe_source must be compatible (DB §7.3),
// interval 60..86400, timeout <= 30000. Returns problems array.
export function validateCheckCreate(body) {
  const problems = [];
  problems.push(...requireEnum(body, 'check_type', CHECK_TYPES));
  problems.push(...requireEnum(body, 'probe_source', ['browser', 'cloud_probe', 'local_agent', 'external_probe', 'local_calculation']));
  problems.push(...requireString(body, 'name', { maxLength: 200 }));
  if (body.check_type && body.probe_source) {
    const allowed = CHECK_PROBE_SOURCES[body.check_type] || [];
    if (!allowed.includes(body.probe_source)) {
      problems.push({
        field: 'probe_source',
        message: `probe_source ${body.probe_source} is not compatible with check_type ${body.check_type}. Allowed: ${allowed.join(', ')}.`,
      });
    }
  }
  if (body.interval_seconds !== undefined) {
    problems.push(...requireIntInRange(body, 'interval_seconds', 60, 86400));
  }
  if (body.timeout_ms !== undefined) {
    problems.push(...requireIntInRange(body, 'timeout_ms', 1, 30000));
  }
  problems.push(...validateJsonObject(body, 'thresholds_json'));
  problems.push(...optionalBooleanInt(body, 'enabled'));
  if (body.target_id !== undefined && body.target_id !== null && typeof body.target_id !== 'string') problems.push({ field: 'target_id', message: 'target_id must be a string.' });
  return problems;
}

// Target creation: SSRF-relevant shape only (address rules live in ssrf.mjs).
// Phase 7 Round 1 defect D-P7R1-4 (T-XSS-04): a target address carrying a
// non-HTTP scheme (javascript:, data:, file:, ...) must never be stored —
// it could later render as a clickable link. Bare hostnames/IPs and
// http(s):// URLs are the only address forms. (Host:port without scheme
// is not a scheme: the part before ':' must be alphabetic-scheme shaped
// AND followed by something other than a bare port number.)
export function validateTargetAddressScheme(address) {
  if (typeof address !== 'string') return [];
  // Audit M-1: URL parsers strip tab/newline/control chars, so
  // "java\tscript:" must be judged after stripping them too.
  const cleaned = address.replace(/[\u0000-\u0020]+/g, '');
  const m = cleaned.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):(.*)$/);
  if (!m) return [];
  const scheme = m[1].toLowerCase();
  if (scheme === 'http' || scheme === 'https') return [];
  // host:port forms only: bare port, or port/path on a dotted hostname.
  // "javascript:1/alert(1)" is a scheme, not a host:port (audit M-1).
  if (/^\d+$/.test(m[2])) return [];
  if (/^\d+\//.test(m[2]) && scheme.includes('.')) return [];
  return [{ field: 'address', message: 'address scheme is not allowed; use a hostname, IP address, or http(s) URL.' }];
}

export function validateTargetCreate(body) {
  const problems = [];
  problems.push(...requireString(body, 'name', { maxLength: 200 }));
  problems.push(...requireEnum(body, 'target_kind', TARGET_KINDS));
  problems.push(...requireString(body, 'address', { maxLength: 2048 }));
  problems.push(...validateTargetAddressScheme(body.address));
  if (body.port !== undefined && body.port !== null) {
    problems.push(...requireIntInRange(body, 'port', 1, 65535));
  }
  problems.push(...validateScopeJson(body.scope_json));
  problems.push(...validateJsonObject(body, 'device_json'));
  problems.push(...validateJsonObject(body, 'labels_json'));
  return problems;
}

// Alert-rule creation: bare null target_id/check_id means org-wide / all
// checks of the type (DB §6.13) — that is the design, and it is why FK-34
// and FK-40 are RESTRICT (D-RULE-1): nulling a scoped rule would silently
// widen it. The API therefore never nulls these columns on parent delete.
export function validateAlertRuleCreate(body) {
  const problems = [];
  problems.push(...requireEnum(body, 'alert_type', ALERT_TYPES));
  problems.push(...validateJsonObject(body, 'threshold_json'));
  if (body.threshold_json === undefined || body.threshold_json === null) {
    problems.push({ field: 'threshold_json', message: 'threshold_json is required.' });
  }
  if (body.severity !== undefined) problems.push(...requireEnum(body, 'severity', SEVERITIES));
  if (body.cooldown_seconds !== undefined) {
    problems.push(...requireIntInRange(body, 'cooldown_seconds', 0, 86400));
  }
  problems.push(...optionalBooleanInt(body, 'enabled'));
  if (body.notify_channel_ids_json !== undefined && (!Array.isArray(body.notify_channel_ids_json) || body.notify_channel_ids_json.length > 32 || body.notify_channel_ids_json.some((v) => typeof v !== 'string'))) {
    problems.push({ field: 'notify_channel_ids_json', message: 'notify_channel_ids_json must be an array of at most 32 channel ids.' });
  }
  return problems;
}


// --- Phase 6 Round 1 server-side validation hardening ---
export function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function unknownFieldProblems(body, allowedFields) {
  if (!isPlainObject(body)) return [{ field: 'body', message: 'request body must be a JSON object.' }];
  const allowed = new Set(allowedFields);
  return Object.keys(body)
    .filter((k) => !allowed.has(k))
    .map((k) => ({ field: k, message: `${k} is not an accepted field.` }));
}

export function optionalBooleanInt(body, field) {
  if (body[field] === undefined) return [];
  if (![true, false, 0, 1].includes(body[field])) return [{ field, message: `${field} must be a boolean.` }];
  return [];
}

export function validateScopeJson(scope, field = 'scope_json') {
  if (scope === undefined || scope === null) return [];
  if (!isPlainObject(scope)) return [{ field, message: `${field} must be a JSON object.` }];
  const problems = [];
  const allowed = ['address', 'allowed_hosts', 'allowed_cidr', 'scan_allowed', 'ownership_confirmed', 'max_ports'];
  problems.push(...unknownFieldProblems(scope, allowed).map((p) => ({ field: `${field}.${p.field}`, message: p.message })));
  if (scope.address !== undefined && (typeof scope.address !== 'string' || scope.address.length > 2048)) {
    problems.push({ field: `${field}.address`, message: 'scope address must be a string of at most 2048 characters.' });
  }
  for (const key of ['allowed_hosts', 'allowed_cidr']) {
    if (scope[key] !== undefined && (!Array.isArray(scope[key]) || scope[key].length > 64 || scope[key].some((v) => typeof v !== 'string' || v.length > 255))) {
      problems.push({ field: `${field}.${key}`, message: `${key} must be an array of at most 64 short strings.` });
    }
  }
  if (Array.isArray(scope.allowed_cidr)) {
    for (const cidr of scope.allowed_cidr) {
      if (!isValidCidr(cidr)) {
        problems.push({ field: `${field}.allowed_cidr`, message: `allowed_cidr entry ${cidr} is not a valid CIDR.` });
      } else {
        const prefix = Number(cidr.split('/')[1]);
        const minPrefix = cidr.includes(':') ? 16 : 8;
        if (prefix < minPrefix) problems.push({ field: `${field}.allowed_cidr`, message: `allowed_cidr entry ${cidr} is too wide.` });
      }
    }
  }
  for (const key of ['scan_allowed', 'ownership_confirmed']) {
    if (scope[key] !== undefined && typeof scope[key] !== 'boolean') {
      problems.push({ field: `${field}.${key}`, message: `${key} must be a boolean.` });
    }
  }
  if (scope.scan_allowed === true && scope.ownership_confirmed !== true) {
    problems.push({ field: `${field}.ownership_confirmed`, message: 'ownership_confirmed must be true when scan_allowed is true.' });
  }
  if (scope.max_ports !== undefined && (!Number.isInteger(scope.max_ports) || scope.max_ports < 1 || scope.max_ports > 1024)) {
    problems.push({ field: `${field}.max_ports`, message: 'max_ports must be an integer between 1 and 1024.' });
  }
  return problems;
}

export function isValidCidr(cidr) {
  if (typeof cidr !== 'string') return false;
  const parts = cidr.split('/');
  if (parts.length !== 2) return false;
  const prefix = Number(parts[1]);
  if (!Number.isInteger(prefix) || String(prefix) !== parts[1].trim()) return false;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(parts[0]);
  if (v4) return prefix >= 0 && prefix <= 32 && v4.slice(1).every((o) => Number(o) <= 255 && !(o.length > 1 && o.startsWith('0')));
  // IPv6 CIDR: hex groups/colons only, prefix 0..128. Full parse lives in
  // agentTools/ssrf; this shape check rejects malformed stored scopes.
  return prefix >= 0 && prefix <= 128 && /^[0-9a-fA-F:]+$/.test(parts[0]) && parts[0].includes(':');
}

export function validateAuthorizedScopes(scopes, field = 'authorized_scopes') {
  if (!Array.isArray(scopes)) return [{ field, message: `${field} must be an array of CIDR strings.` }];
  if (scopes.length > 64) return [{ field, message: `${field} must contain at most 64 CIDRs.` }];
  const problems = [];
  for (const scope of scopes) {
    if (!isValidCidr(scope)) problems.push({ field, message: `authorized scope ${scope} is not a valid CIDR.` });
    // A scope that authorises the whole internet defeats the control,
    // including split halves (0.0.0.0/1 + 128.0.0.0/1).
    if (isValidCidr(scope)) {
      const prefix = Number(scope.split('/')[1]);
      const minPrefix = scope.includes(':') ? 16 : 8;
      if (prefix < minPrefix) problems.push({ field, message: `authorized scope ${scope} is too wide.` });
    }
  }
  return problems;
}

export function parseAuthorizedScopes(agent) {
  if (!agent) return [];
  if (Array.isArray(agent.authorizedScopes)) return agent.authorizedScopes;
  const raw = agent.authorized_scopes_json;
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || raw === '') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && validateAuthorizedScopes(parsed).length === 0 ? parsed : [];
  } catch {
    return []; // malformed stored scope never widens access
  }
}

export function validateTargetUpdate(body) {
  const problems = [];
  if (body.name !== undefined) problems.push(...requireString(body, 'name', { maxLength: 200 }));
  if (body.target_kind !== undefined) problems.push(...requireEnum(body, 'target_kind', TARGET_KINDS));
  if (body.address !== undefined) { problems.push(...requireString(body, 'address', { maxLength: 2048 })); problems.push(...validateTargetAddressScheme(body.address)); }
  if (body.port !== undefined && body.port !== null) problems.push(...requireIntInRange(body, 'port', 1, 65535));
  problems.push(...validateScopeJson(body.scope_json));
  problems.push(...validateJsonObject(body, 'device_json'));
  problems.push(...validateJsonObject(body, 'labels_json'));
  return problems;
}

export function validateCheckUpdate(body) {
  const problems = [];
  if (body.name !== undefined) problems.push(...requireString(body, 'name', { maxLength: 200 }));
  if (body.check_type !== undefined) problems.push(...requireEnum(body, 'check_type', CHECK_TYPES));
  if (body.probe_source !== undefined) problems.push(...requireEnum(body, 'probe_source', ['browser', 'cloud_probe', 'local_agent', 'external_probe', 'local_calculation']));
  if (body.check_type && body.probe_source) {
    const allowed = CHECK_PROBE_SOURCES[body.check_type] || [];
    if (!allowed.includes(body.probe_source)) problems.push({ field: 'probe_source', message: `probe_source ${body.probe_source} is not compatible with check_type ${body.check_type}.` });
  }
  if (body.interval_seconds !== undefined) problems.push(...requireIntInRange(body, 'interval_seconds', 60, 86400));
  if (body.timeout_ms !== undefined) problems.push(...requireIntInRange(body, 'timeout_ms', 1, 30000));
  problems.push(...optionalBooleanInt(body, 'enabled'));
  problems.push(...validateJsonObject(body, 'thresholds_json'));
  return problems;
}

export function validateAlertRuleUpdate(body) {
  const problems = [];
  if (body.alert_type !== undefined) problems.push(...requireEnum(body, 'alert_type', ALERT_TYPES));
  if (body.threshold_json !== undefined) problems.push(...validateJsonObject(body, 'threshold_json'));
  if (body.severity !== undefined) problems.push(...requireEnum(body, 'severity', SEVERITIES));
  if (body.cooldown_seconds !== undefined) problems.push(...requireIntInRange(body, 'cooldown_seconds', 0, 86400));
  problems.push(...optionalBooleanInt(body, 'enabled'));
  if (body.notify_channel_ids_json !== undefined && !Array.isArray(body.notify_channel_ids_json)) {
    problems.push({ field: 'notify_channel_ids_json', message: 'notify_channel_ids_json must be an array.' });
  }
  return problems;
}
