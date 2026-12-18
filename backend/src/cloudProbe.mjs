/**
 * FS AI NetMonitor — Cloud Probe execution (Round 2, Phase 5).
 * Phase 5 engine build, Round 2 (2026-12-09). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call. Local harness only.
 *
 * Sources:
 * - Bundle §2 Round 2 + specs/P4-T09_CLOUD_P1_SPECS.md +
 *   specs/P4-T09_PERSISTENT_MONITORING_SPECS.md +
 *   design-notes/H-01_CLOUD_PROBE_EXECUTION_PATH.md: the probe design.
 * - P4-T19 final dispatch architecture is DEFERRED (P4-T115) — this
 *   module implements DIRECT DISPATCH IN-CRON (P4-T19 option (a)):
 *   executeDueCloudJobs lists due schedules and executes each
 *   cloud_probe check inline — NO job row is created (Round 2 fix,
 *   2026-12-09: the Round 1 job-per-check shape contradicted P4-T07
 *   line 214 and the handlers.mjs runCheck precedent). P4-T115 stays OPEN.
 *   The seam is transport injection: probeTcp takes `connect`,
 *   probeHttp takes `fetchImpl`, and the job runners take
 *   `validateTarget` — a later option (queue / service binding) replaces
 *   the tick, not the probe.
 * - S-1 (file 21): raw TCP works on the Workers free tier; gate S-1.1
 *   opened google.com:443 in 4 ms; closed ports read as 5 s timeouts;
 *   only port 25 is platform-prohibited; getPeerCertificate NOT
 *   implemented. The 5 s closed-port timeout is the PLATFORM SHAPE from
 *   S-1, not measured here (tests use short timeouts and assert the
 *   timeout behaviour shape, not the 5 s value).
 * - S-11 (file 08 §(h)): steady-state per check cloud 10 rows written.
 *   CORRECTED ACCOUNTING (Round 2 fix, 2026-12-09) — the 14-vs-10 gap
 *   is RESOLVED, not unresolved: the earlier "history 11 + job
 *   completion 3 = 14" summed a misreading of file 08 §(b) (4 usage
 *   rows per result) plus a job-completion UPDATE that the cloud path
 *   never performs. The corrected reading (history.mjs header):
 *   file 08 §(h) cloud insertion = result INSERT 7 + schedule UPDATE 2
 *   = 9; steady state 10 (9 + 1 DELETE at retention). Cloud checks
 *   have NO job lifecycle (P4-T07 line 214: "cloud check = 2 writes
 *   (result INSERT + monitoring_schedules.next_run_at UPDATE)"), and
 *   handlers.mjs runCheck executes cloud checks directly with no job
 *   row. executeProbeJob therefore charges 9 write-units at execution
 *   and records the steady-state lifecycle cost 10 alongside — the 1
 *   DELETE is NOT charged twice. Never describe 9 or 10 as a measured
 *   D1 cost: D1Store SQL is never executed in this workspace; these
 *   are the S-11 measured rows-written values from file 08, charged
 *   here as planning-model write-units (quota.mjs writeUnitsForRows,
 *   PROVISIONAL: 1 row = 1 unit).
 * - Direct cloud execution (no job rows): a cloud check is executed
 *   inline by the cloud tick (executeDueCloudJobs) — no agent_jobs
 *   row is created, no claim/completion UPDATE exists. attempt_index
 *   is 0 (direct cloud execution has no retry row — a failed cloud
 *   check's retry is the next scheduled tick, not a backoff). The
 *   dispatcher tick (scheduler.mjs runDispatcherTick) creates jobs
 *   ONLY for local_agent checks and never advances cloud_probe
 *   schedules; this module owns the cloud_probe schedules.
 * - SSRF (ssrf.mjs, T-HD-02 Option A): every probe target goes through
 *   validateTargetAddress (HTTP(S) allowlist 80/443/8080/8443, blocked
 *   hosts/IPs) and every redirect hop is re-validated through the same
 *   function (validateRedirectHop calls it — ssrf §3).
 *   validateTarget is INJECTABLE so the local harness can run localhost
 *   fixtures (127.0.0.1 test servers), which the real validator blocks
 *   by design; production callers pass nothing and get the real validator.
 * - Truth contract (truth.mjs, P4-T11): method is the method actually
 *   used (tcp_connect / https / http), latency_ms is measured (never 0
 *   when unknown — null when no attempt was made), data_quality
 *   MEASURED, confidence derived by the fixed rule (1 sample -> low on
 *   SUCCESS, none otherwise). No response body is ever stored (ssrf §4).
 * - S-1 gate boundary: cloud TCP checks are agent-only until spike S-1
 *   passes (ssrf.mjs cloudTcpPortDecision, P4-T113 BLOCKED —
 *   MEASUREMENT REQUIRED). This module performs NO live run: in this
 *   workspace it executes only against injected transports / localhost
 *   fixtures. A live cloud TCP run needs S-1 PASS + its own
 *   authorization; the gate is NOT re-decided here.
 *
 * Default transport: dynamic import of 'cloudflare:sockets' with a
 * Node `net`-based fallback. The module must load in Node — never a
 * static import of a Workers-only module.
 */
import { validateTargetAddress, isBlockedIp, checkDnsRebinding, cloudTcpPortDecision, GENERIC_SSRF_REASON } from './ssrf.mjs';
import { SSRF_LIMITS } from './constants.mjs';
import { writeUnitsForRows, h03AdmissionForChecks, orgIntervalMultiplier, orgQuotaLadder, chargeRowsWritten } from './quota.mjs';
import { findPreferLocalAgent, preferLocalJobRow } from './quotaConsumers.mjs';
import { newId } from './store.mjs';
import { randomToken } from './auth.mjs';
import { buildTruthFields } from './truth.mjs';
import { storeResult, RESULT_INSERT_ROWS_WRITTEN } from './history.mjs';
import { evaluateResult } from './incidents.mjs';
import { buildAuditRow } from './audit.mjs';
import { scheduleCheckRepairReason, disableScheduleForUnusableCheck, MAX_SCHEDULE_REPAIRS_PER_TICK } from './scheduler.mjs';

// File 08 §(h): per-check insertion cost, cloud probe path — result
// INSERT 7 (file 08 §(a)) + schedule UPDATE 2 (file 08 §(d)) = 9.
// This is the figure charged at execution.
export const CLOUD_CHECK_WRITE_UNITS = 9;
// File 08 §(h): steady-state lifecycle cost per cloud check — 9 at
// insertion + 1 DELETE at retention. Recorded alongside the charge,
// NOT charged twice.
export const CLOUD_CHECK_STEADY_STATE_WRITE_UNITS = 10;
// File 08 §(d): UPDATE next_run_at + last_run_at costs 2 rows written.
export const SCHEDULE_UPDATE_WRITE_UNITS = 2;
export const DEFAULT_TCP_TIMEOUT_MS = SSRF_LIMITS.TCP_TIMEOUT_MS;
export const DEFAULT_HTTP_TIMEOUT_MS = SSRF_LIMITS.HTTP_TOTAL_TIMEOUT_MS;
export const MAX_REDIRECTS = SSRF_LIMITS.MAX_REDIRECTS;
export const RESPONSE_BODY_CAP_BYTES = SSRF_LIMITS.RESPONSE_BODY_CAP_BYTES;

// --- Default TCP transport -------------------------------------------------
// Dynamic import only: 'cloudflare:sockets' exists on Workers, not Node.
// Falls back to node:net when the Workers import is unavailable.
export async function defaultTcpConnect(host, port, timeoutMs) {
  // Import failure (not a Workers runtime) falls back to node:net. A
  // genuine connect failure on the Workers path is thrown, never masked
  // by a silent node:net retry — so the import and the connect are
  // guarded separately.
  let sockets = null;
  try {
    sockets = await import('cloudflare:sockets');
  } catch {
    sockets = null;
  }
  if (sockets) {
    const socket = sockets.connect({ hostname: host, port });
    await Promise.race([
      socket.opened,
      new Promise((_, reject) => setTimeout(() => {
        try { socket.close(); } catch { /* already closed */ }
        const e = new Error('TCP connect timed out'); e.code = 'ETIMEDOUT'; reject(e);
      }, timeoutMs)),
    ]);
    try { socket.close(); } catch { /* already closed */ }
    return true;
  }
  return nodeTcpConnect(host, port, timeoutMs);
}

export function nodeTcpConnect(host, port, timeoutMs) {
  return import('node:net').then(({ default: net }) => new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      const e = new Error(`TCP connect timed out after ${timeoutMs} ms`);
      e.code = 'ETIMEDOUT';
      reject(e);
    }, timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(true);
    });
    socket.once('error', (err) => {
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    });
  }));
}

// --- Probe results ---------------------------------------------------------
function probeOutcome({ method, startMs, endMs, executionState, errorCode = null, errorMessage = null, latencyMs = null, value = {}, _detail_reason = null }) {
  const truth = buildTruthFields({
    probeSource: 'cloud_probe',
    executionLocation: 'cloud_probe',
    method,
    measuredAt: endMs,
    dataQuality: 'MEASURED',
    executionState,
    sampleCount: 1,
    errorCode,
    errorMessage,
  });
  return {
    ...truth,
    latency_ms: latencyMs,
    value,
    _elapsed_ms: endMs - startMs, // harness/debug only; never stored
    _detail_reason, // audit only; never stored or returned to clients
  };
}

// TCP connect probe. `connect` is the injected transport
// (host, port, timeoutMs) => Promise (resolves on connect, rejects on
// failure/timeout). Default: defaultTcpConnect (Workers sockets / node:net).
export async function probeTcp({ host, port, timeoutMs = DEFAULT_TCP_TIMEOUT_MS, connect = defaultTcpConnect, now = Date.now, resolve = undefined, s1Passed = false, requirePortAllowlist = false } = {}) {
  const start = now();
  if (requirePortAllowlist) {
    const decision = cloudTcpPortDecision(port, { s1Passed });
    if (!decision.allowed) {
      return probeOutcome({ method: 'tcp_connect', startMs: start, endMs: now(), executionState: 'BLOCKED', errorCode: 'SSRF_BLOCKED', errorMessage: GENERIC_SSRF_REASON, latencyMs: null, value: { connected: false, host, port }, _detail_reason: decision.reason });
    }
  }
  // A literal private/metadata host is blocked even on the direct seam.
  // Hostnames need a resolver when one is supplied by the caller; the
  // scheduled path supplies it and fails closed without one (below).
  const literal = isBlockedIp(host);
  if (literal.blocked && literal.reason !== 'not a valid IP literal') {
    return probeOutcome({ method: 'tcp_connect', startMs: start, endMs: now(), executionState: 'BLOCKED', errorCode: 'SSRF_BLOCKED', errorMessage: GENERIC_SSRF_REASON, latencyMs: null, value: { connected: false, host, port }, _detail_reason: literal.reason });
  }
  if (literal.reason === 'not a valid IP literal') {
    if (typeof resolve !== 'function') {
      return probeOutcome({ method: 'tcp_connect', startMs: start, endMs: now(), executionState: 'BLOCKED', errorCode: 'SSRF_BLOCKED', errorMessage: GENERIC_SSRF_REASON, latencyMs: null, value: { connected: false, host, port }, _detail_reason: 'no DNS resolver configured; hostname cannot be verified (fail closed)' });
    }
    try {
      const ips = await resolve(host);
      if (!Array.isArray(ips) || ips.length === 0 || ips.some((ip) => isBlockedIp(ip).blocked)) {
        return probeOutcome({ method: 'tcp_connect', startMs: start, endMs: now(), executionState: 'BLOCKED', errorCode: 'SSRF_BLOCKED', errorMessage: GENERIC_SSRF_REASON, latencyMs: null, value: { connected: false, host, port }, _detail_reason: 'hostname resolves to a blocked address or no address' });
      }
      const again = await resolve(host);
      const rebind = checkDnsRebinding(ips, again);
      if (!rebind.ok) {
        return probeOutcome({ method: 'tcp_connect', startMs: start, endMs: now(), executionState: 'BLOCKED', errorCode: 'SSRF_BLOCKED', errorMessage: GENERIC_SSRF_REASON, latencyMs: null, value: { connected: false, host, port }, _detail_reason: rebind.reason });
      }
    } catch (err) {
      return probeOutcome({ method: 'tcp_connect', startMs: start, endMs: now(), executionState: 'BLOCKED', errorCode: 'SSRF_BLOCKED', errorMessage: GENERIC_SSRF_REASON, latencyMs: null, value: { connected: false, host, port }, _detail_reason: `DNS resolution failed: ${String(err?.message || err).slice(0, 200)}` });
    }
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return probeOutcome({ method: 'tcp_connect', startMs: start, endMs: now(), executionState: 'BLOCKED', errorCode: 'INVALID_PORT', errorMessage: `port ${port} is not a valid TCP port`, latencyMs: null, value: { connected: false, host, port } });
  }
  try {
    await connect(host, port, timeoutMs);
    const end = now();
    return probeOutcome({ method: 'tcp_connect', startMs: start, endMs: end, executionState: 'SUCCESS', latencyMs: end - start, value: { connected: true, host, port } });
  } catch (err) {
    const end = now();
    const code = err?.code || '';
    const msg = String(err?.message || err);
    const isTimeout = code === 'ETIMEDOUT' || code === 'TIMEOUT' || /timed? ?out/i.test(msg);
    return probeOutcome({
      method: 'tcp_connect', startMs: start, endMs: end,
      executionState: isTimeout ? 'TIMEOUT' : 'FAILED',
      errorCode: isTimeout ? 'TIMEOUT' : (code || 'TCP_ERROR'),
      errorMessage: msg.slice(0, 500),
      latencyMs: end - start, // attempt was made: elapsed time is measured
      value: { connected: false, host, port },
    });
  }
}

// HTTP(S) status probe. One TOTAL deadline covers validation, every
// redirect hop, fetch and bounded body discard. Redirects are manual
// (max 5), each hop is re-validated and re-resolved immediately before
// fetch. Body bytes are counted up to cap+1 and discarded; the body is
// never stored or returned. A timeout returns no partial status/body.
async function discardBoundedBody(res, capBytes, deadlineMs, now) {
  const declared = Number(res?.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > capBytes) {
    try { await res.body?.cancel?.(); } catch { /* already closed */ }
    return { bytesRead: 0, truncated: true, declaredBytes: declared };
  }
  const body = res?.body;
  if (!body) return { bytesRead: 0, truncated: false, declaredBytes: Number.isFinite(declared) ? declared : null };
  if (typeof body.getReader === 'function') {
    const reader = body.getReader();
    let bytesRead = 0;
    try {
      for (;;) {
        const remaining = deadlineMs - now();
        if (remaining <= 0) {
          try { await reader.cancel(); } catch { /* ignore */ }
          const err = new Error('response body timed out');
          err.name = 'TimeoutError';
          throw err;
        }
        const chunk = await Promise.race([
          reader.read(),
          new Promise((_, reject) => setTimeout(() => {
            const err = new Error('response body timed out');
            err.name = 'TimeoutError';
            reject(err);
          }, remaining)),
        ]);
        if (chunk.done) break;
        bytesRead += chunk.value?.byteLength ?? chunk.value?.length ?? 0;
        if (bytesRead > capBytes) {
          try { await reader.cancel(); } catch { /* ignore */ }
          return { bytesRead: capBytes + 1, truncated: true, declaredBytes: Number.isFinite(declared) ? declared : null };
        }
      }
      return { bytesRead, truncated: false, declaredBytes: Number.isFinite(declared) ? declared : null };
    } finally {
      try { reader.releaseLock?.(); } catch { /* ignore */ }
    }
  }
  if (body && typeof body[Symbol.asyncIterator] === 'function') {
    let bytesRead = 0;
    const iterator = body[Symbol.asyncIterator]();
    for (;;) {
      const remaining = deadlineMs - now();
      if (remaining <= 0) {
        const err = new Error('response body timed out');
        err.name = 'TimeoutError';
        throw err;
      }
      const step = await Promise.race([
        iterator.next(),
        new Promise((_, reject) => setTimeout(() => {
          const err = new Error('response body timed out');
          err.name = 'TimeoutError';
          reject(err);
        }, remaining)),
      ]);
      if (step.done) break;
      bytesRead += step.value?.byteLength ?? step.value?.length ?? 0;
      if (bytesRead > capBytes) {
        try { await iterator.return?.(); } catch { /* ignore */ }
        return { bytesRead: capBytes + 1, truncated: true, declaredBytes: Number.isFinite(declared) ? declared : null };
      }
    }
    return { bytesRead, truncated: false, declaredBytes: Number.isFinite(declared) ? declared : null };
  }
  if (typeof res.arrayBuffer === 'function') {
    const buf = await res.arrayBuffer();
    return { bytesRead: Math.min(buf.byteLength, capBytes + 1), truncated: buf.byteLength > capBytes, declaredBytes: buf.byteLength };
  }
  if (typeof res.text === 'function') {
    const text = await res.text();
    const bytes = new TextEncoder().encode(text).byteLength;
    return { bytesRead: Math.min(bytes, capBytes + 1), truncated: bytes > capBytes, declaredBytes: bytes };
  }
  return { bytesRead: 0, truncated: false, declaredBytes: Number.isFinite(declared) ? declared : null };
}

export async function probeHttp({
  url,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_HTTP_TIMEOUT_MS,
  maxRedirects = MAX_REDIRECTS,
  responseBodyCapBytes = RESPONSE_BODY_CAP_BYTES,
  validateTarget = validateTargetAddress,
  resolve = undefined,
  now = Date.now,
} = {}) {
  const start = now();
  const deadline = start + timeoutMs;
  const boundedTimeout = Math.max(1, Math.min(timeoutMs, SSRF_LIMITS.HTTP_TOTAL_TIMEOUT_MS));
  const effectiveDeadline = start + boundedTimeout;
  let currentUrl = url;
  let redirects = 0;
  const blockedOutcome = (validation, status = null) => probeOutcome({
    method: methodForUrl(currentUrl), startMs: start, endMs: now(),
    executionState: 'BLOCKED', errorCode: validation.code || 'SSRF_BLOCKED',
    errorMessage: GENERIC_SSRF_REASON, latencyMs: redirects || status !== null ? now() - start : null,
    value: { status, url: currentUrl, redirects }, _detail_reason: validation.detailReason || validation.reason || 'target blocked',
  });
  try {
    let validation = await validateTarget({ address: currentUrl, resolve });
    if (!validation.ok) return blockedOutcome(validation);
    for (;;) {
      // Fetch-time DNS re-check (P5-T10): only for the real validator,
      // which returns the validated address set. Fixture validators in
      // the harness return no set and are not a production path.
      if (validation && validation.isLiteral === false && Array.isArray(validation.resolvedIps)) {
        if (typeof resolve !== 'function') return blockedOutcome({ code: 'SSRF_BLOCKED', detailReason: 'resolver missing at fetch time' });
        const dnsRemaining = effectiveDeadline - now();
        if (dnsRemaining <= 0) { const e = new Error('probe timed out'); e.name = 'TimeoutError'; throw e; }
        const fetchTimeIps = await Promise.race([
          resolve(validation.hostname),
          new Promise((_, reject) => setTimeout(() => { const e = new Error('probe timed out'); e.name = 'TimeoutError'; reject(e); }, dnsRemaining)),
        ]);
        const rebind = checkDnsRebinding(validation.resolvedIps, fetchTimeIps);
        if (!rebind.ok) return blockedOutcome({ code: 'SSRF_BLOCKED', detailReason: rebind.reason });
      }
      const remaining = effectiveDeadline - now();
      if (remaining <= 0) {
        const err = new Error('probe timed out');
        err.name = 'TimeoutError';
        throw err;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), remaining);
      let res;
      try {
        res = await Promise.race([
          fetchImpl(currentUrl, { redirect: 'manual', signal: controller.signal, headers: { accept: '*/*' } }),
          new Promise((_, reject) => setTimeout(() => {
            const err = new Error('probe timed out');
            err.name = 'TimeoutError';
            reject(err);
          }, remaining)),
        ]);
      } finally {
        clearTimeout(timer);
      }
      const status = res.status;
      // Opaque redirect (fetch-spec 'manual' on some runtimes): status 0,
      // no readable Location. The hop cannot be SSRF-validated, so it is
      // BLOCKED, never a generic FAILED (live T-SSRF-10, 2026-12-11:
      // redirect-to-metadata returned FAILED).
      if (status === 0 || res.type === 'opaqueredirect') {
        try { await res.body?.cancel?.(); } catch { /* ignore */ }
        return blockedOutcome({ code: 'SSRF_BLOCKED', detailReason: 'opaque redirect response; redirect target cannot be validated' }, status || null);
      }
      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = (res.headers && typeof res.headers.get === 'function')
          ? res.headers.get('location') : null;
        if (!location) {
          try { await res.body?.cancel?.(); } catch { /* ignore */ }
          return blockedOutcome({ code: 'SSRF_BLOCKED', detailReason: `redirect status ${status} without a readable Location header; hop cannot be validated` }, status);
        }
        if (location) {
          await discardBoundedBody(res, responseBodyCapBytes, effectiveDeadline, now);
          if (redirects >= maxRedirects) {
            const end = now();
            return probeOutcome({
              method: methodForUrl(currentUrl), startMs: start, endMs: end,
              executionState: 'FAILED', errorCode: 'TOO_MANY_REDIRECTS',
              errorMessage: `redirect limit ${maxRedirects} exceeded`, latencyMs: end - start,
              value: { status, ok: false, url: currentUrl, redirects, response_truncated: false },
            });
          }
          const nextUrl = new URL(location, currentUrl).toString();
          const hop = await validateTarget({ address: nextUrl, resolve });
          if (!hop.ok) return blockedOutcome(hop, status);
          validation = hop;
          currentUrl = nextUrl;
          redirects += 1;
          continue;
        }
      }
      const bodyInfo = await discardBoundedBody(res, responseBodyCapBytes, effectiveDeadline, now);
      const end = now();
      const ok = status >= 200 && status < 300;
      return probeOutcome({
        method: methodForUrl(currentUrl), startMs: start, endMs: end,
        executionState: ok ? 'SUCCESS' : 'FAILED',
        errorCode: ok ? null : `HTTP_${status}`,
        errorMessage: ok ? null : `HTTP status ${status}`,
        latencyMs: end - start,
        value: {
          status, ok, url: currentUrl, redirects,
          response_bytes_read: bodyInfo.bytesRead,
          // Declared length over cap is truncation even if the stream
          // ended early (live T-SSRF-17, 2026-12-11: oversize body
          // reported response_truncated false).
          response_truncated: bodyInfo.truncated
            || (bodyInfo.declaredBytes != null && bodyInfo.declaredBytes > responseBodyCapBytes),
          response_body_cap_bytes: responseBodyCapBytes,
        },
      });
    }
  } catch (err) {
    const end = now();
    const name = err?.name || '';
    const msg = String(err?.message || err);
    const isTimeout = name === 'TimeoutError' || name === 'AbortError' || /timed? ?out|aborted/i.test(msg);
    return probeOutcome({
      method: methodForUrl(currentUrl), startMs: start, endMs: end,
      executionState: isTimeout ? 'TIMEOUT' : 'FAILED',
      errorCode: isTimeout ? 'TIMEOUT' : (err?.code || 'FETCH_ERROR'),
      // No partial response on timeout; fetch errors are genericised so a
      // resolver/connect error cannot become an internal-network oracle.
      errorMessage: isTimeout ? 'The probe timed out.' : 'The probe could not be completed.',
      latencyMs: end - start,
      value: { status: null, url: currentUrl, redirects, response_truncated: false }, _detail_reason: msg.slice(0, 300),
    });
  }
}

function methodForUrl(url) {
  return String(url).startsWith('http://') ? 'http' : 'https';
}

// --- Direct cloud execution (no job rows) ---------------------------------
// A cloud check is executed directly — no agent_jobs row is created, no
// claim/completion UPDATE exists (P4-T07 line 214; handlers.mjs runCheck
// precedent). attempt_index is 0: direct cloud execution has no retry
// row — a failed cloud check's retry is the next scheduled tick, not a
// backoff.
// targetUrl / targetHost are exported for the on-demand handlers
// (handlers.mjs probeTarget / runCheck cloud path): the same URL/host
// derivation the scheduled path uses, not a second copy.
export function targetUrl(target) {
  const address = target.address || '';
  if (address.startsWith('http://') || address.startsWith('https://')) {
    // A schemed address is used as-is, except that an explicit target
    // port is applied when the URL carries no port of its own.
    const u = new URL(address);
    if (!u.port && target.port && target.port !== 80 && target.port !== 443) u.port = String(target.port);
    return u.toString();
  }
  const port = target.port;
  const suffix = (port && port !== 80 && port !== 443) ? `:${port}` : '';
  return `https://${address}${suffix}`;
}

export function targetHost(target) {
  const address = target.address || '';
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:/i.test(address) ? address : `https://${address}`).hostname.replace(/^\[|\]$/g, '');
  } catch {
    return address.replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
  }
}

async function auditSystem(store, audit, orgId, action, resourceType, resourceId, details) {
  try {
    if (typeof audit === 'function') { await audit(action, resourceType, resourceId, details); return; }
    await store.insertAudit(buildAuditRow({ organizationId: orgId, actorType: 'system', action, resourceType, resourceId, details }));
  } catch { /* audit failure must not turn a blocked probe into an executed one */ }
}

// Execute one cloud check directly: SSRF-validate, probe, store the
// result, correlate the incident. No job row is created or updated.
// SSRF-rejected targets are NOT probed and NOT stored — the outcome
// carries the rejection reason and the caller (executeDueCloudJobs)
// does NOT advance the schedule: a run that did not happen (Engine
// §4.2 step 5). Returns the per-check outcome with the charged write
// accounting (cloud 9 at execution, file 08 §(h); steady-state 10
// recorded alongside, not charged twice).
export async function executeProbeJob({ check, target, store, now = Date.now(), transport = null, fetchImpl = undefined, validateTarget = validateTargetAddress, resolve = undefined, s1Passed = false, audit = null, notify = null } = {}) {
  if (!check || !target) {
    return { ok: false, executed: false, checkId: check?.id ?? null, targetId: target?.id ?? null, reason: 'check-or-target-missing' };
  }
  const orgId = check.organization_id;

  let probe;
  if (check.check_type === 'tcp_connect') {
    const host = targetHost(target);
    probe = await probeTcp({ host, port: target.port, connect: transport || undefined, resolve, s1Passed, requirePortAllowlist: true });
    if (probe.execution_state === 'BLOCKED') {
      await auditSystem(store, audit, orgId, 'security.ssrf_blocked', 'target', target.id, { check_id: check.id, reason: String(probe._detail_reason || 'blocked').slice(0, 300) });
      return { ok: false, executed: false, checkId: check.id, targetId: target.id, reason: probe.error_code || 'SSRF_BLOCKED', error: GENERIC_SSRF_REASON, detailReason: probe._detail_reason };
    }
  } else if (check.check_type === 'http_status' || check.check_type === 'https_rtt' || check.check_type === 'http_check') {
    const url = targetUrl(target);
    probe = await probeHttp({ url, fetchImpl, validateTarget, resolve });
    if (probe.execution_state === 'BLOCKED') {
      await auditSystem(store, audit, orgId, 'security.ssrf_blocked', 'target', target.id, { check_id: check.id, reason: String(probe._detail_reason || 'blocked').slice(0, 300) });
      return { ok: false, executed: false, checkId: check.id, targetId: target.id, reason: probe.error_code || 'SSRF_BLOCKED', error: GENERIC_SSRF_REASON, detailReason: probe._detail_reason };
    }
  } else {
    return { ok: false, executed: false, checkId: check.id, targetId: target.id, reason: `unsupported cloud check type: ${check.check_type}`, error: null };
  }

  const stored = await storeResult({
    store, orgId,
    result: {
      target_id: target.id,
      check_id: check.id,
      project_id: check.project_id ?? null,
      agent_id: null,
      job_id: null, // direct cloud execution: no job row exists
      attempt_index: 0, // no retry row — the next tick is the retry
      probe_source: 'cloud_probe',
      execution_location: 'cloud_probe',
      method: probe.method,
      measured_at: probe.measured_at,
      data_quality: probe.data_quality,
      execution_state: probe.execution_state,
      confidence: probe.confidence,
      error_code: probe.error_code,
      error_message: probe.error_message,
      latency_ms: probe.latency_ms,
      value: probe.value,
      sample_count: probe.sample_count ?? 1,
      success_count: probe.success_count ?? (probe.execution_state === 'SUCCESS' ? 1 : 0),
      granularity: 'raw',
      check_type: check.check_type,
    },
    attemptIndex: 0,
    now,
  });
  if (!stored.ok) {
    return { ok: false, executed: false, checkId: check.id, targetId: target.id, reason: 'truth-contract-violation', errors: stored.errors };
  }

  // Deduplicated re-save (2026-12-18): the row already existed and was
  // already correlated when first stored — do not evaluate twice.
  const incident = stored.deduplicated ? null : await evaluateResult({
    store, orgId, checkId: check.id, targetId: target.id, result: stored.result, now, notify,
  });

  return {
    ok: true,
    executed: true,
    deduplicated: stored.deduplicated === true,
    checkId: check.id,
    targetId: target.id,
    result: stored.result,
    incident,
    writeAccounting: stored.deduplicated ? {
      // Audit 65 M-3: deduplicated re-save wrote no result row — charge
      // only the schedule UPDATE (2), never the full 9.
      writeUnits: writeUnitsForRows(SCHEDULE_UPDATE_WRITE_UNITS),
      resultInsertWriteUnits: 0,
      scheduleUpdateWriteUnits: writeUnitsForRows(SCHEDULE_UPDATE_WRITE_UNITS),
      steadyStateWriteUnits: writeUnitsForRows(SCHEDULE_UPDATE_WRITE_UNITS),
      accountingNote: 'Deduplicated re-save: no result INSERT; charged schedule UPDATE 2 only.',
    } : {
      // Charged figure at execution: result INSERT 7 + schedule UPDATE 2
      // = 9 (file 08 §(h) recomputation; §(a) + §(d)).
      writeUnits: writeUnitsForRows(CLOUD_CHECK_WRITE_UNITS),
      resultInsertWriteUnits: writeUnitsForRows(RESULT_INSERT_ROWS_WRITTEN),
      scheduleUpdateWriteUnits: writeUnitsForRows(SCHEDULE_UPDATE_WRITE_UNITS),
      // Steady-state lifecycle cost (9 + 1 DELETE at retention,
      // file 08 §(h)) — recorded alongside, NOT charged twice.
      steadyStateWriteUnits: writeUnitsForRows(CLOUD_CHECK_STEADY_STATE_WRITE_UNITS),
      accountingNote: 'Charged figure is the file 08 §(h) cloud insertion cost 9 (result 7 + schedule UPDATE 2); steady-state lifecycle cost 10 (9 + 1 DELETE at retention) is recorded, not charged twice. The 14-vs-10 gap is RESOLVED by the corrected file 08 §(b) reading (history.mjs header).',
    },
  };
}

// Direct dispatch in-cron (P4-T19 option (a); P4-T115 stays OPEN).
// Lists due schedules and executes each cloud_probe check inline — NO
// job row is created for any check. Agent checks (probe_source
// 'local_agent') are skipped WITHOUT creating jobs or advancing
// next_run_at: the dispatcher tick (scheduler.mjs runDispatcherTick)
// handles them. SSRF-rejected targets, H-03 pauses and missing targets
// are skipped without advancing (Engine §4.2 step 5 — the run did not
// happen). SCHEDULER-LAG SELF-HEAL (2026-12-18, scheduler.mjs header):
// a due schedule whose check is missing, disabled, or soft-deleted is
// NOT skipped forever — its schedule row is disabled (enabled=0,
// next_run_at untouched), counted in `disabledSchedules`, audited as
// 'scheduler.schedule_disabled'; repairs do not consume the execution
// budget (the tick refetches after a repair window, seen ids excluded,
// up to MAX_SCHEDULE_REPAIRS_PER_TICK), so stuck rows cannot starve a
// real schedule behind them. Only an executed check advances its
// schedule (next_run_at + last_run_at; last_job_id is left untouched —
// no job row exists to link).
// Returns { executed, skipped, dueRemaining, outcomes, totalWriteUnits,
// disabledSchedules } where outcomes holds one entry per check that
// reached the probe stage (executed or rejected with its reason),
// `skipped` counts only skip-without-advance rows, and totalWriteUnits
// sums the charged per-check figure (cloud 9 each).
export async function executeDueCloudJobs({ store, now = Date.now(), transport = null, fetchImpl = undefined, budget = 10, orgId = null, validateTarget = validateTargetAddress, resolve = undefined, s1Passed = false, audit = null, enforceH03 = true, notify = null } = {}) {
  let executed = 0;
  let skipped = 0;
  let disabledSchedules = 0;
  let dueRemaining = 0;
  const outcomes = [];
  const h03AuditedOrgs = new Set();
  const seenScheduleIds = new Set();

  // Window loop (scheduler.mjs header): fetch remaining-budget + seen + 1;
  // refetch only when repairs freed slots and budget remains, so stuck
  // rows cannot starve a real schedule. No-repair windows keep the old
  // single-window semantics (H-03 / SSRF skips are not re-scanned).
  for (;;) {
    const dueRows = await store.listDueSchedules(
      orgId, now, (budget - executed) + seenScheduleIds.size + 1, 'cloud_probe');
    const unseen = dueRows.filter((row) => !seenScheduleIds.has(row.id));
    const due = unseen.slice(0, Math.max(0, budget - executed));
    dueRemaining = Math.max(0, unseen.length - due.length);
    let repairedThisWindow = 0;
    for (const schedule of due) {
      seenScheduleIds.add(schedule.id);
      // Tenant-scoped by the schedule's org: a check in another org
      // reads as missing and the schedule is repaired, never executed
      // cross-tenant.
      const check = await store.get('monitoring_checks', schedule.check_id, schedule.organization_id);
      if (scheduleCheckRepairReason(check)) {
        if (disabledSchedules >= MAX_SCHEDULE_REPAIRS_PER_TICK) {
          skipped += 1; // repair cap reached: stays due, next tick repairs
          continue;
        }
        await disableScheduleForUnusableCheck({ store, schedule, check, now, audit, tick: 'cloud' });
        disabledSchedules += 1;
        repairedThisWindow += 1;
        continue;
      }
      if (check.probe_source !== 'cloud_probe') {
        skipped += 1;
        continue; // agent checks belong to the dispatcher tick — no job here, NOT advanced
      }
      const target = await store.get('monitoring_targets', check.target_id, schedule.organization_id);
      if (!target) {
        skipped += 1;
        continue; // missing target: counted, NOT advanced
      }
      if (enforceH03) {
        const orgChecks = await store.list('monitoring_checks', { organization_id: check.organization_id }, { limit: 500 });
        const admission = h03AdmissionForChecks(orgChecks, check);
        if (!admission.admit) {
          outcomes.push({ ok: false, executed: false, checkId: check.id, targetId: target.id, reason: 'H03_PAUSED', error: admission.message, h03: admission });
          if (!h03AuditedOrgs.has(check.organization_id)) {
            h03AuditedOrgs.add(check.organization_id);
            await auditSystem(store, audit, check.organization_id, 'quota.paused', 'organization', check.organization_id, { cloud_equivalents: admission.cloudEquivalents, limit: admission.cloudLimit });
          }
          skipped += 1;
          continue;
        }
      }
      // Phase 8 Round 3 (D-P7R2-4 prefer-local, ladder step 7): under
      // quota pressure a matrix-compatible cloud check (dns_lookup today)
      // with a fresh, in-scope agent is dispatched as an agent job instead
      // of spending a cloud probe invocation. The check's stored
      // probe_source is never mutated; the schedule advances with the
      // stretch multiplier exactly as an executed cloud run would.
      {
        const ladder = await orgQuotaLadder(store, check.organization_id, now);
        if (ladder.actions.preferLocal) {
          const routed = await findPreferLocalAgent({ store, orgId: check.organization_id, check, target, now });
          if (routed.agent) {
            const job = preferLocalJobRow({
              id: newId('job'), orgId: check.organization_id, check, now,
              idempotencyKey: `job_${randomToken(12)}`,
            });
            await store.insert('agent_jobs', job);
            await store.update('monitoring_schedules', schedule.id, {
              next_run_at: now + schedule.interval_seconds * 1000 * ladder.actions.intervalMultiplier,
              last_run_at: now,
              last_job_id: job.id,
              updated_at: now,
            }, orgId);
            await auditSystem(store, audit, check.organization_id, 'check.run', 'check', check.id, { job_id: job.id, routing: 'local_agent', quota_ladder_step: 7 }); // audit M-3: tick dispatch audit row
            await chargeRowsWritten(store, check.organization_id, writeUnitsForRows(6), now); // audit H-2 producer
            outcomes.push({ ok: true, executed: false, routedLocal: true, checkId: check.id, targetId: target.id, jobId: job.id, reason: 'quota_prefer_local', writeAccounting: { writeUnits: writeUnitsForRows(6) } });
            executed += 1; // dispatched this tick; result arrives via agent ingestion
            continue;
          }
        }
      }
      const outcome = await executeProbeJob({ check, target, store, now, transport, fetchImpl, validateTarget, resolve, s1Passed, audit, notify });
      outcomes.push(outcome);
      if (!outcome.executed) {
        skipped += 1;
        continue; // rejected target / truth violation: the run did not happen, NOT advanced
      }
      await store.update('monitoring_schedules', schedule.id, {
        next_run_at: now + schedule.interval_seconds * 1000 * (await orgIntervalMultiplier(store, schedule.organization_id, now)), // ladder step 2 stretch
        last_run_at: now,
        updated_at: now,
      }, orgId);
      await chargeRowsWritten(store, check.organization_id, outcome.writeAccounting?.writeUnits || 0, now); // audit H-2 producer
      executed += 1;
    }
    if (repairedThisWindow === 0 || executed >= budget
        || disabledSchedules >= MAX_SCHEDULE_REPAIRS_PER_TICK) break;
  }

  const totalWriteUnits = outcomes
    .filter((o) => o.executed || o.routedLocal)
    .reduce((sum, o) => sum + (o.writeAccounting?.writeUnits || 0), 0);
  return { executed, skipped, dueRemaining, outcomes, totalWriteUnits, disabledSchedules };
}
