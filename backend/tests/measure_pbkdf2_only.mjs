#!/usr/bin/env node
/**
 * FS AI NetMonitor — PBKDF2-alone CPU probe (Round 1 build verification,
 * 2026-12-09). Isolated workspace only. $0 impact: no paid resource, no new
 * account/token, no production write, no deploy, no live external call.
 *
 * Measures ONLY the PBKDF2-SHA256 hash at 10,000 iterations (G-S4-08 (a)
 * [DELEGATED]) via auth.mjs hashPassword, timed with process.cpuUsage()
 * (user + system, microseconds) and wall clock per hash. N = 30 hashes
 * after 3 unmeasured warm-ups. This is the comparison figure for the
 * whole-login measurement (measure_login_cpu.mjs): hash-alone vs whole
 * login. Same method as the pre-build /tmp probe (2026-12-09), re-run here
 * so the figures are verifiable from a filed script + filed JSON instead
 * of an ephemeral /tmp file (audit F-4).
 *
 * LOCAL-HARNESS figure (Node v24 on this VM), NOT a Workers CPU figure.
 * The 10,000-iteration parameter itself stands on the S-4 Workers ladder
 * (file 37: 10k median 2.748 ms, max 3.427 ms, 0/10 over); this probe does
 * not re-grade it.
 *
 * Output: summary on stdout, full result as JSON to the path in argv[2]
 * (default: tests/measure_pbkdf2_only.output.json).
 */
import { performance } from 'node:perf_hooks';
import { writeFileSync } from 'node:fs';
import { hashPassword } from '../src/auth.mjs';

const N = 30;
const outPath = process.argv[2] || 'tests/measure_pbkdf2_only.output.json';

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function mean(xs) { return xs.reduce((a, b) => a + b, 0) / xs.length; }

for (let i = 0; i < 3; i++) await hashPassword('correct horse battery staple');

const cpuUs = [];
const wallMs = [];
for (let i = 0; i < N; i++) {
  const c0 = process.cpuUsage();
  const w0 = performance.now();
  await hashPassword('correct horse battery staple');
  const w1 = performance.now();
  const c1 = process.cpuUsage(c0);
  cpuUs.push(c1.user + c1.system);
  wallMs.push(w1 - w0);
}

const summary = {
  method: 'process.cpuUsage() (user+system, us) + wall clock per hashPassword() call at 10,000 PBKDF2-SHA256 iterations, local harness Node ' + process.version + ', NOT Workers CPU',
  iterations: 10000,
  n: N,
  warmup: 3,
  cpu_us: { median: median(cpuUs), mean: mean(cpuUs), max: Math.max(...cpuUs), min: Math.min(...cpuUs) },
  cpu_ms: { median: median(cpuUs) / 1000, mean: mean(cpuUs) / 1000, max: Math.max(...cpuUs) / 1000, min: Math.min(...cpuUs) / 1000 },
  wall_ms: { median: median(wallMs), mean: mean(wallMs), max: Math.max(...wallMs), min: Math.min(...wallMs) },
  per_hash_cpu_us: cpuUs,
  per_hash_wall_ms: wallMs.map((v) => Number(v.toFixed(3))),
  node: process.version,
  date: new Date().toISOString(),
};

console.log(`PBKDF2-alone CPU at 10,000 iterations (N=${N}, local harness, Node ${process.version})`);
console.log(`CPU (user+system): median ${summary.cpu_ms.median.toFixed(3)} ms, mean ${summary.cpu_ms.mean.toFixed(3)} ms, max ${summary.cpu_ms.max.toFixed(3)} ms, min ${summary.cpu_ms.min.toFixed(3)} ms`);
console.log(`Wall: median ${summary.wall_ms.median.toFixed(2)} ms, mean ${summary.wall_ms.mean.toFixed(2)} ms, max ${summary.wall_ms.max.toFixed(2)} ms, min ${summary.wall_ms.min.toFixed(2)} ms`);
writeFileSync(outPath, JSON.stringify(summary, null, 2) + '\n');
console.log(`Full result written to ${outPath}`);
