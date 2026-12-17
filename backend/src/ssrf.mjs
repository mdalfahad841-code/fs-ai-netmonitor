/**
 * FS AI NetMonitor — SSRF protection + safe ports.
 * Phase 6 Round 1 hardening (2026-12-11), isolated workspace only.
 *
 * Recorded numbers (constants.mjs SSRF_LIMITS): 10 s TOTAL HTTP deadline,
 * 5 s TCP timeout (S-1 shape), max 5 redirects, 64 KiB response-body cap,
 * HTTP(S) ports 80/443/8080/8443 only. Ports 465/587 stay DISABLED
 * (D-P6-14 (vi)); 22/25/3306/5432 are never cloud ports.
 *
 * P5-T10 finalisation: hostname cloud probes FAIL CLOSED without a DNS
 * resolver. Every A/AAAA answer must be globally routable; a mixed
 * public/private answer is rejected whole. The probe re-resolves
 * immediately before fetch and compares the validated set
 * (checkDnsRebinding). Residual limitation, recorded not hidden: Workers
 * fetch() resolves again internally and exposes no remote IP, so a DNS
 * change between the final check and the platform fetch cannot be pinned
 * from this code. The controls bound that window and reject every
 * non-public answer we can observe; they do not claim IP pinning.
 *
 * External callers get a generic reason; detailReason is for audit only.
 */
import { CLOUD_PORT_ALLOWLIST, CLOUD_PORT_REJECTED, HTTP_PORT_ALLOWLIST, SSRF_LIMITS } from './constants.mjs';

export const GENERIC_SSRF_REASON = 'The target address is not allowed for cloud probing.';

export function ipv4Octets(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip || ''));
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  if (m.slice(1).some((p) => p.length > 1 && p.startsWith('0'))) return null;
  return parts;
}

function ipv4BlockedReason([a, b, c]) {
  if (a === 0) return 'unspecified/software 0.0.0.0/8';
  if (a === 10) return 'private 10/8';
  if (a === 100 && b >= 64 && b <= 127) return 'shared/CGNAT 100.64/10';
  if (a === 127) return 'loopback 127.0.0.0/8';
  if (a === 169 && b === 254) return 'link-local 169.254/16 (incl. cloud metadata 169.254.169.254)';
  if (a === 172 && b >= 16 && b <= 31) return 'private 172.16/12';
  if (a === 192 && b === 0 && c === 0) return 'IETF special 192.0.0.0/24';
  if (a === 192 && b === 0 && c === 2) return 'documentation 192.0.2.0/24';
  if (a === 192 && b === 88 && c === 99) return 'deprecated relay 192.88.99.0/24';
  if (a === 192 && b === 168) return 'private 192.168/16';
  if (a === 198 && (b === 18 || b === 19)) return 'benchmarking 198.18/15';
  if (a === 198 && b === 51 && c === 100) return 'documentation 198.51.100.0/24';
  if (a === 203 && b === 0 && c === 113) return 'documentation 203.0.113.0/24';
  if (a >= 224 && a <= 239) return 'multicast 224/4';
  if (a >= 240) return 'reserved 240/4';
  return null;
}

export function parseIpv6Groups(ip) {
  let s = String(ip || '').trim().toLowerCase();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  if (!s.includes(':') || s.includes('%')) return null;
  const lastColon = s.lastIndexOf(':');
  const tail = s.slice(lastColon + 1);
  if (tail.includes('.')) {
    const embedded = ipv4Octets(tail);
    if (!embedded) return null;
    s = `${s.slice(0, lastColon)}:${((embedded[0] << 8) | embedded[1]).toString(16)}:${((embedded[2] << 8) | embedded[3]).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 ? (halves[1] ? halves[1].split(':') : []) : null;
  let groups;
  if (rest === null) {
    if (head.length !== 8) return null;
    groups = head;
  } else {
    const missing = 8 - head.length - rest.length;
    if (missing < 1) return null;
    groups = [...head, ...Array(missing).fill('0'), ...rest];
  }
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

function ipv6BlockedReason(groups) {
  const [a, b] = groups;
  if (groups.every((g) => g === 0)) return 'IPv6 unspecified ::';
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return 'IPv6 loopback ::1';
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) return 'IPv4-mapped IPv6';
  if (groups.slice(0, 6).every((g) => g === 0)) return 'IPv4-compatible/embedded IPv6';
  if ((a & 0xffc0) === 0xfe80) return 'IPv6 link-local fe80::/10';
  if ((a & 0xfe00) === 0xfc00) return 'IPv6 ULA fc00::/7';
  if ((a & 0xff00) === 0xff00) return 'IPv6 multicast ff00::/8';
  if (a === 0x2001 && b === 0x0db8) return 'IPv6 documentation 2001:db8::/32';
  if (a === 0x2001 && b === 0x0000) return 'IPv6 Teredo 2001::/32';
  if (a === 0x2001 && b === 0x0002) return 'IPv6 benchmarking 2001:2::/48';
  if (a === 0x2001 && (b & 0xfff0) === 0x0020) return 'IPv6 ORCHID 2001:20::/28';
  if (a === 0x2002) return 'IPv6 6to4 2002::/16 (embedded IPv4)';
  if ((a & 0xe000) !== 0x2000) return 'IPv6 not in global unicast 2000::/3';
  return null;
}

export function isBlockedIp(ip) {
  if (!ip || typeof ip !== 'string') return { blocked: true, reason: 'missing address' };
  const v4 = ipv4Octets(ip);
  if (v4) {
    const reason = ipv4BlockedReason(v4);
    return reason ? { blocked: true, reason } : { blocked: false };
  }
  const groups = parseIpv6Groups(ip);
  if (groups) {
    const reason = ipv6BlockedReason(groups);
    return reason ? { blocked: true, reason } : { blocked: false };
  }
  return { blocked: true, reason: 'not a valid IP literal' };
}

export function isIpLiteral(value) {
  return ipv4Octets(value) !== null || parseIpv6Groups(value) !== null;
}

const BLOCKED_HOSTNAMES = new Set(['localhost', 'metadata.google.internal', 'instance-data', 'instance-data-compute']);

function blocked(code, detailReason) {
  return { ok: false, code, reason: GENERIC_SSRF_REASON, detailReason };
}

async function resolveAll(resolve, host) {
  const answers = await resolve(host);
  if (!Array.isArray(answers)) throw new Error('resolver returned a non-array answer');
  return [...new Set(answers.map((a) => String(a).trim().toLowerCase()))];
}

export async function validateTargetAddress({ address, resolve } = {}) {
  if (typeof address !== 'string' || address.length === 0 || address.length > 2048) {
    return blocked('VALIDATION_ERROR', 'address must be a non-empty string of at most 2048 characters');
  }
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(address) ? address : `https://${address}`);
  } catch {
    return blocked('VALIDATION_ERROR', 'address is not a valid URL or hostname');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return blocked('VALIDATION_ERROR', `scheme ${url.protocol} is not http/https`);
  }
  if (url.username || url.password) return blocked('SSRF_BLOCKED', 'URL userinfo credentials are not allowed');
  if (url.port !== '' && !HTTP_PORT_ALLOWLIST.includes(Number(url.port))) {
    return blocked('SSRF_BLOCKED', `port ${url.port} is not allowed for HTTP(S) targets (allowed: 80, 443, 8080, 8443)`);
  }
  let host = url.hostname.toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (!host || host.includes('%') || host.includes('_') || host.includes('..')) {
    return blocked('SSRF_BLOCKED', `hostname ${host || '(empty)'} is malformed`);
  }
  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith('.localhost')) {
    return blocked('SSRF_BLOCKED', `hostname ${host} is blocked`);
  }
  if (isIpLiteral(host)) {
    const check = isBlockedIp(host);
    if (check.blocked) return blocked('SSRF_BLOCKED', `address ${host} is blocked (${check.reason})`);
    return { ok: true, hostname: host, isLiteral: true, resolvedIps: [host], url: url.toString() };
  }
  if (typeof resolve !== 'function') {
    return blocked('SSRF_BLOCKED', `no DNS resolver configured; hostname ${host} cannot be verified (fail closed)`);
  }
  let ips;
  try {
    ips = await resolveAll(resolve, host);
  } catch (err) {
    return blocked('SSRF_BLOCKED', `DNS resolution failed for ${host}: ${String(err?.message || err).slice(0, 200)}`);
  }
  if (ips.length === 0) return blocked('SSRF_BLOCKED', `DNS resolution returned no addresses for ${host}`);
  for (const ip of ips) {
    const check = isBlockedIp(ip);
    if (check.blocked) {
      return blocked('SSRF_BLOCKED', `hostname ${host} resolves to blocked address ${ip} (${check.reason}); mixed answers are rejected whole`);
    }
  }
  return { ok: true, hostname: host, isLiteral: false, resolvedIps: ips, url: url.toString() };
}

export function checkDnsRebinding(validatedIps, fetchTimeIps) {
  if (!Array.isArray(validatedIps) || !Array.isArray(fetchTimeIps) || validatedIps.length === 0 || fetchTimeIps.length === 0) {
    return { ok: false, reason: 'both resolutions are required for the rebinding check' };
  }
  for (const ip of fetchTimeIps) {
    const check = isBlockedIp(ip);
    if (check.blocked) return { ok: false, reason: `fetch-time resolution ${ip} is blocked (${check.reason})` };
  }
  const a = [...new Set(validatedIps.map((x) => String(x).toLowerCase()))].sort();
  const b = [...new Set(fetchTimeIps.map((x) => String(x).toLowerCase()))].sort();
  if (a.length !== b.length || a.some((ip, i) => ip !== b[i])) {
    return { ok: false, reason: `DNS rebinding suspected: fetch-time resolution [${b.join(', ')}] differs from validated [${a.join(', ')}]` };
  }
  return { ok: true };
}

export async function validateRedirectHop(location, resolve) {
  return validateTargetAddress({ address: location, resolve });
}

// DNS-over-HTTPS resolver factory. Code only in this round: it runs only
// when a deployment configures an endpoint and a probe executes. The
// hostname is sent to the configured resolver — a deployment must record
// that disclosure; with no endpoint configured, probes fail closed.
export function createDohResolver({ endpoint, fetchImpl = globalThis.fetch, timeoutMs = SSRF_LIMITS.DNS_TIMEOUT_MS } = {}) {
  if (!endpoint) return null;
  const base = new URL(endpoint);
  if (base.protocol !== 'https:') throw new Error('DoH endpoint must be https');
  return async function dohResolve(hostname) {
    const answers = [];
    for (const type of ['A', 'AAAA']) {
      const u = new URL(base.toString());
      u.searchParams.set('name', hostname);
      u.searchParams.set('type', type);
      const res = await fetchImpl(u.toString(), {
        headers: { accept: 'application/dns-json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res || res.status !== 200) throw new Error(`DoH ${type} query failed with status ${res?.status}`);
      const body = await res.json();
      const records = Array.isArray(body?.Answer) ? body.Answer : [];
      if (records.length > 64) throw new Error('DoH answer too large');
      for (const record of records) {
        if ((type === 'A' && record.type === 1) || (type === 'AAAA' && record.type === 28)) {
          if (isIpLiteral(String(record.data || ''))) answers.push(String(record.data));
        }
      }
    }
    return [...new Set(answers)];
  };
}

export function cloudTcpPortDecision(port, { s1Passed = false } = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { allowed: false, reason: GENERIC_SSRF_REASON, detailReason: `port ${port} is not a valid TCP port` };
  }
  if (Object.prototype.hasOwnProperty.call(CLOUD_PORT_REJECTED, port)) {
    return { allowed: false, reason: GENERIC_SSRF_REASON, detailReason: `port ${port}: ${CLOUD_PORT_REJECTED[port]}` };
  }
  if (!s1Passed) {
    return { allowed: false, reason: GENERIC_SSRF_REASON, detailReason: 'cloud TCP checks are agent-only until the S-1 capability gate is opened by its own authorization' };
  }
  if (CLOUD_PORT_ALLOWLIST.includes(port)) return { allowed: true };
  return { allowed: false, reason: GENERIC_SSRF_REASON, detailReason: `port ${port} is not on the cloud allowlist; agent-only` };
}

export const SCAN_JOB_TYPES = Object.freeze(['port_scan', 'lan_discovery', 'snmp_poll']);

export function parseTargetScope(target) {
  if (!target) return {};
  if (target.scope_json && typeof target.scope_json === 'object') return target.scope_json;
  try { return target.scope_json ? JSON.parse(target.scope_json) : {}; } catch { return {}; }
}

/**
 * Ownership confirmation for every scan path. A scan needs BOTH
 * scope_json.scan_allowed === true AND an explicit confirmation (manual
 * request, job payload recorded at creation, or standing
 * ownership_confirmed=true in the target scope for scheduled scans).
 * Explicit attestation + audit, not cryptographic proof — a limitation.
 */
export function checkScanAuthorization({ jobType, target, confirmed = false, payload = null } = {}) {
  if (!SCAN_JOB_TYPES.includes(jobType)) return { ok: true };
  if (!target) return { ok: false, reason: 'scan target not found' };
  const scope = parseTargetScope(target);
  if (scope.scan_allowed !== true) return { ok: false, reason: 'scan_allowed is not true in the target scope' };
  const standing = scope.ownership_confirmed === true;
  const jobConfirmed = payload && (payload.ownership_confirmed === true || payload.scan_confirmed === true);
  if (confirmed !== true && !standing && !jobConfirmed) {
    return { ok: false, reason: 'explicit ownership confirmation is required before scanning' };
  }
  return { ok: true, standing };
}
