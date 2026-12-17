#!/usr/bin/env node
/**
 * FS AI NetMonitor — whole-login CPU measurement (Round 1 build verification,
 * 2026-12-09). Isolated workspace only. $0 impact: no paid resource, no new
 * account/token, no production write, no deploy, no live external call.
 *
 * Measures the FULL login path at 10,000 PBKDF2 iterations (G-S4-08 (a)
 * [DELEGATED]) through the real HTTP dispatch (router -> rate-limit check
 * -> lockout-counter read -> PBKDF2 verify -> session rotation -> audit),
 * timed with process.cpuUsage() (user + system, microseconds) and wall
 * clock per login. N = 30 successful logins of one registered user.
 *
 * Method notes (read before quoting the figure):
 * - This is a LOCAL-HARNESS figure (Node v24 on this VM), NOT a Workers
 *   CPU figure. The S-4 Workers ladder (file 37: 10k median 2.748 ms)
 *   measured PBKDF2 alone on Workers; this measures the whole login on
 *   Node. The two are not interchangeable.
 * - A fresh InMemoryRateLimiter is used per login so the strict-class
 *   per-IP/per-email caps (10/min, 10/hour) do not trip mid-run and turn
 *   measured logins into 429s. The rate-limit CHECK still runs on every
 *   login (against empty buckets); only the shared-bucket state is reset.
 *   The store (MemoryStore) is shared across all logins, as in production.
 * - Successful logins reset the lockout counter, so no progressive delay
 *   or lockout fires during the run; the measured path is the success path.
 * - PBKDF2 here runs through WebCrypto (Node), the same call the Workers
 *   build uses; the probe in /tmp/cpu_probe.mjs (2026-12-09) validated
 *   that process.cpuUsage() captures WebCrypto PBKDF2 CPU on this VM
 *   (10k: median 3,284 us CPU / 3.55 ms wall, PBKDF2 alone).
 *
 * Output: per-login table (first 5 + summary) on stdout, and the full
 * result as JSON written to the path in --out (default:
 * backend/tests/measure_login_cpu.output.json).
 */
import { performance } from 'node:perf_hooks';
import { writeFileSync } from 'node:fs';
import { MemoryStore } from './memoryStore.mjs';
import { dispatch } from '../src/router.mjs';
import { InMemoryRateLimiter } from '../src/ratelimit.mjs';
import { defaultQuotaConfig } from '../src/quota.mjs';

const N = 30;
const outPath = process.argv[2] || 'tests/measure_login_cpu.output.json';

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function mean(xs) { return xs.reduce((a, b) => a + b, 0) / xs.length; }

const store = new MemoryStore();
const CSRF = { 'x-requested-with': 'FS-AI-NetMonitor' };
async function callLogin(email, password) {
  // Fresh limiter per login (see method notes); shared store.
  const deps = { store, rateLimiter: new InMemoryRateLimiter(), quotaConfig: defaultQuotaConfig(), encryptionKeyAvailable: false, allowedOrigins: [] };
  return dispatch(deps, {
    method: 'POST', pathname: '/api/v1/auth/login',
    query: {}, headers: CSRF, body: { email, password }, ip: '127.0.0.1',
  });
}

const email = 'cpu@example.com';
const password = 'correct horse battery staple';
let r = await dispatch(
  { store, rateLimiter: new InMemoryRateLimiter(), quotaConfig: defaultQuotaConfig(), encryptionKeyAvailable: false, allowedOrigins: [] },
  { method: 'POST', pathname: '/api/v1/auth/register', query: {}, headers: CSRF, body: { email, password, display_name: 'CPU User' }, ip: '127.0.0.1' },
);
if (r.status !== 201) { console.error('setup: register failed', r.status, JSON.stringify(r.body)); process.exit(1); }

// Warm-up (3 logins, unmeasured): JIT + WebCrypto warm.
for (let i = 0; i < 3; i++) {
  const w = await callLogin(email, password);
  if (w.status !== 200) { console.error('warm-up login failed', w.status); process.exit(1); }
}

const cpuUs = [];
const wallMs = [];
for (let i = 0; i < N; i++) {
  const c0 = process.cpuUsage();
  const w0 = performance.now();
  const res = await callLogin(email, password);
  const w1 = performance.now();
  const c1 = process.cpuUsage(c0);
  if (res.status !== 200) { console.error(`measured login ${i + 1} failed`, res.status, JSON.stringify(res.body)); process.exit(1); }
  cpuUs.push(c1.user + c1.system);
  wallMs.push(w1 - w0);
}

const summary = {
  method: 'process.cpuUsage() (user+system, us) + wall clock per full HTTP login dispatch, local harness Node ' + process.version + ', NOT Workers CPU',
  iterations: 10000,
  n: N,
  warmup: 3,
  cpu_us: { median: median(cpuUs), mean: mean(cpuUs), max: Math.max(...cpuUs), min: Math.min(...cpuUs) },
  cpu_ms: { median: median(cpuUs) / 1000, mean: mean(cpuUs) / 1000, max: Math.max(...cpuUs) / 1000, min: Math.min(...cpuUs) / 1000 },
  wall_ms: { median: median(wallMs), mean: mean(wallMs), max: Math.max(...wallMs), min: Math.min(...wallMs) },
  per_login_cpu_us: cpuUs,
  per_login_wall_ms: wallMs.map((v) => Number(v.toFixed(3))),
  node: process.version,
  date: new Date().toISOString(),
};

console.log(`Whole-login CPU at 10,000 PBKDF2 iterations (N=${N}, local harness, Node ${process.version})`);
console.log(`CPU (user+system): median ${summary.cpu_ms.median.toFixed(3)} ms, mean ${summary.cpu_ms.mean.toFixed(3)} ms, max ${summary.cpu_ms.max.toFixed(3)} ms, min ${summary.cpu_ms.min.toFixed(3)} ms`);
console.log(`Wall: median ${summary.wall_ms.median.toFixed(2)} ms, mean ${summary.wall_ms.mean.toFixed(2)} ms, max ${summary.wall_ms.max.toFixed(2)} ms, min ${summary.wall_ms.min.toFixed(2)} ms`);
console.log('First 5 per-login CPU (us):', cpuUs.slice(0, 5).join(', '));
writeFileSync(outPath, JSON.stringify(summary, null, 2) + '\n');
console.log(`Full result written to ${outPath}`);
