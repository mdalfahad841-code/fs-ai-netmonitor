/**
 * FS AI NetMonitor — external probe stubs (Globalping, DoH, RDAP, crt.sh).
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call.
 * Binding free-tier limits (design constraints, not targets):
 *   Workers 100,000 requests/day (account-wide)
 *   D1 100,000 rows written/day (account-wide); D1 500 MB per database
 *   Workers AI 10,000 Neurons/day
 * Sources: P4-T06 §8 (API §10.7 third-party disclosure), P4-T19 (cloud-probe
 * design analysis — design only, no commitment), P4-T05 §3.3 (matrix).
 *
 * THESE ARE STUBS, NOT IMPLEMENTATIONS. No live external call is made by
 * this codebase — ever. Every stub returns an explicit NOT_IMPLEMENTED /
 * NOT_SUPPORTED result with the honest truth contract, never fabricated
 * measurements. A probe that cannot run returns execution_state
 * NOT_SUPPORTED with error_code NOT_IMPLEMENTED; it is never presented
 * as a measured result.
 *
 * Why stubs: Globalping needs a token (S-1.18 stays BLOCKED — no new
 * external accounts or tokens under the owner delegation); cloud TCP
 * needs S-1 (P4-T113, BLOCKED — MEASUREMENT REQUIRED); the cloud-probe
 * execution path itself is undecided (P4-T19: five options analysed,
 * final architecture DEFERRED until measurement, P4-T115).
 * The interfaces below are the seam a later wave implements against.
 */

import { isBlockedIp, isIpLiteral } from './ssrf.mjs';

// A probe outcome in the truth-contract shape (P4-T11). `supported: false`
// means "this probe cannot run here"; the caller stores nothing and the
// API returns the honest failure state.
export function notImplementedResult({ probeSource, executionLocation, method, checkType, reason }) {
  return {
    supported: false,
    check_type: checkType,
    probe_source: probeSource,
    execution_location: executionLocation,
    method,
    measured_at: Date.now(),
    data_quality: 'STALE',
    execution_state: 'NOT_SUPPORTED',
    confidence: 'none',
    error_code: 'NOT_IMPLEMENTED',
    error_message: reason,
    latency_ms: null, // unknown stays null — never 0
    value: { failed_probes: null },
    sample_count: 0,
    success_count: 0,
    disclosure: null,
  };
}

// Globalping stub. No token exists (S-1.18 BLOCKED); no request is made.
// When a token and a measurement exist, the result carries the disclosure:
// { service: 'Globalping', sent: <target hostname>, purpose: 'global latency measurement' }.
export async function globalpingProbe({ target, checkType }) {
  return notImplementedResult({
    probeSource: 'external_probe',
    executionLocation: 'external_probe',
    method: 'globalping',
    checkType,
    reason: 'Globalping probe is not implemented: no token exists (S-1.18 BLOCKED — no new external accounts or tokens) and no live call is made.',
  });
}

// DNS-over-HTTPS stub. No resolver is called; no hostname is resolved.
// The SSRF layer (ssrf.mjs) accepts an injected resolver — this stub is
// what it receives until a real DoH implementation lands.
export async function dohResolve({ hostname }) {
  return {
    supported: false,
    hostname,
    ips: [],
    error_code: 'NOT_IMPLEMENTED',
    error_message: 'DNS-over-HTTPS resolution is not implemented: no live resolver call is made.',
  };
}

// RDAP / WHOIS stub (domain_expiry, subdomain_ct via external_probe).
export async function rdapLookup({ domain }) {
  return notImplementedResult({
    probeSource: 'external_probe',
    executionLocation: 'external_probe',
    method: 'rdap',
    checkType: 'domain_expiry',
    reason: 'RDAP lookup is not implemented: no live external call is made.',
  });
}

// Cloud probe dispatcher (P4-T19: design only, no commitment).
// Options analysed: (a) direct dispatch in-cron; (b) Queues (only if
// feasibility confirmed by measurement); (c) Containers (no cost check);
// (d) precompute in dispatcher + separate worker; (e) service binding to
// a dedicated probe Worker. Final architecture DEFERRED until measurement
// (P4-T115). This dispatcher therefore routes NOTHING live: browser-safe
// checks that the browser itself can run are labelled REAL for the
// browser path; cloud execution returns NOT_SUPPORTED until an option is
// chosen and measured.
export async function dispatchCloudProbe({ checkType, target }) {
  const browserExecutable = ['https_rtt', 'http_status', 'http_headers', 'security_headers', 'ssl_tls', 'ssl_expiry', 'domain_expiry', 'connection_stability', 'ipv6_check', 'speed_download', 'speed_upload', 'bufferbloat', 'jitter_loss', 'diagnostics_suite', 'webrtc_leak'].includes(checkType);
  return notImplementedResult({
    probeSource: 'cloud_probe',
    executionLocation: 'cloud_probe',
    method: checkType === 'https_rtt' ? 'https' : checkType === 'dns_lookup' ? 'dns_over_https' : 'https',
    checkType,
    reason: browserExecutable
      ? 'Cloud-probe execution path is undecided (P4-T19; final architecture deferred to P4-T115). This check is browser-executable (REAL) — run it from the browser, not the cloud.'
      : 'Cloud-probe execution path is undecided (P4-T19; final architecture deferred to P4-T115). No live probe is dispatched.',
  });
}

// Quick-run allowlist (API §7.8): https_rtt, http_status, dns_lookup,
// reverse_dns only, from the cloud probe, result NOT stored. Anything else
// -> 422. The result is not stored because no organization_id exists to
// own it. The only write is the platform-wide quick-run counter.
//
// Phase 6 Round 4 (bundle Round 4 step (3)): dns_lookup / reverse_dns are
// implemented against an INJECTED DoH transport ({ query(name, type) ->
// { answers: [{type, data, ttl}], resolver } }). With no transport
// injected — the only state this build runs in — the honest
// NOT_SUPPORTED stub below stands; no live resolver call is made by the
// build or its tests (fixtures are labelled SIMULATED by the caller).
// A verified free DoH endpoint is wired only under the D-P6-17 live
// authorization; until then there is no silent stub and no fake answer.
export const QUICK_RUN_ALLOWLIST = Object.freeze(['https_rtt', 'http_status', 'dns_lookup', 'reverse_dns']);

export function reverseDnsName(ip) {
  const parts = String(ip).split('.');
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return null;
  return `${parts.reverse().join('.')}.in-addr.arpa`;
}

export async function quickRun({ checkType, target, dohTransport = null }) {
  if (!QUICK_RUN_ALLOWLIST.includes(checkType)) {
    return { ok: false, status: 422, reason: `quick-run supports only ${QUICK_RUN_ALLOWLIST.join(', ')}` };
  }
  // Phase 7 Round 1 defect D-P7R1-1 (T-PRIV-01): a private/reserved IP
  // literal must be rejected BEFORE any third-party resolver query — the
  // address itself is the leak. Plain-language reason, nothing sent.
  // Audit M-2: encoded forms (2130706433, 0x7f.0.0.1, 127.1, trailing
  // dot) and local names (localhost, *.local, *.internal) leak the same
  // way — normalize through the URL parser before judging.
  if (typeof target === 'string') {
    const t = target.trim().toLowerCase().replace(/\.$/, '');
    let host = t;
    try { host = new URL(`http://${t}`).hostname.replace(/^\[|\]$/g, '').replace(/\.$/, ''); } catch { /* keep raw */ }
    const localName = host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal');
    if (localName || (isIpLiteral(host) && isBlockedIp(host).blocked)) {
      return { ok: false, status: 422, reason: 'That is a private or reserved IP address. Quick lookup only accepts public addresses, and nothing was sent to any third party.' };
    }
  }
  if ((checkType === 'dns_lookup' || checkType === 'reverse_dns') && dohTransport) {
    const name = checkType === 'reverse_dns' ? reverseDnsName(target) : target;
    if (!name || typeof name !== 'string') {
      return { ok: true, stored: false, result: notImplementedResult({
        probeSource: 'cloud_probe', executionLocation: 'cloud_probe', method: 'dns_over_https',
        checkType, reason: `reverse_dns requires an IPv4 target; got ${target}.`,
      }) };
    }
    const type = checkType === 'reverse_dns' ? 'PTR' : 'A';
    let out;
    try { out = await dohTransport.query(name, type); } catch (e) {
      return { ok: true, stored: false, result: { ...notImplementedResult({
        probeSource: 'cloud_probe', executionLocation: 'cloud_probe', method: 'dns_over_https',
        checkType, reason: `DoH transport failed: ${e?.message ?? 'unknown error'}`,
      }), execution_state: 'FAILED', error_code: 'DOH_TRANSPORT_FAILED' } };
    }
    const answers = Array.isArray(out?.answers) ? out.answers : [];
    return {
      ok: true, stored: false,
      result: {
        supported: true, check_type: checkType,
        probe_source: 'cloud_probe', execution_location: 'cloud_probe',
        method: 'dns_over_https', measured_at: Date.now(),
        data_quality: 'MEASURED', execution_state: answers.length ? 'SUCCESS' : 'PARTIAL',
        confidence: 'low', error_code: answers.length ? null : 'NO_ANSWERS',
        error_message: answers.length ? null : 'resolver returned no answers',
        latency_ms: typeof out?.latency_ms === 'number' ? out.latency_ms : null,
        value: { name, record_type: type, answers, resolver: out?.resolver ?? 'injected_doh_transport' },
        sample_count: 1, success_count: answers.length ? 1 : 0, disclosure: null,
      },
    };
  }
  return {
    ok: true,
    stored: false, // never stored
    result: notImplementedResult({
      probeSource: 'cloud_probe',
      executionLocation: 'cloud_probe',
      method: checkType === 'https_rtt' ? 'https' : 'dns_over_https',
      checkType,
      reason: 'Quick-run probe is not implemented: no live external call is made. The interface and truth contract are defined; the measurement is not faked.',
    }),
  };
}
