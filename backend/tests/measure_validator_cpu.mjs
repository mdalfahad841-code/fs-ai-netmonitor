#!/usr/bin/env node
/**
 * S-3.3 validator CPU — harness isolation measurement (2026-12-11).
 *
 * The D-P6-17 live probes measured a standalone Worker invocation at
 * mean 25.41 ms CPU (median 23.70, max 32.02, n=8), but that figure
 * includes packet rebuild + JSON parse + response serialize + possible
 * cold-isolate module load. This script isolates validateEngineBOutput
 * alone in local Node (process.cpuUsage, warm loop). It is a harness
 * figure, NOT a Workers CPU figure: Workers CPU scaling and isolate
 * overhead remain unisolated until a live probe measures the validator
 * without packet rebuild. No live call is made here.
 */
import { buildLatencyPacket } from '../src/engineA.mjs';
import { validateEngineBOutput } from '../src/aiStorage.mjs';

const HOUR = 60 * 60 * 1000;
const NOW = Date.now();
const rows = [];
for (let i = 0; i < 20; i += 1) {
  rows.push({
    id: `res_b${i}`, target_id: 'tgt1', check_id: 'chk1', probe_source: 'local_agent',
    execution_location: 'local_agent', method: 'https_rtt', measured_at: NOW - (25 - i) * 2 * HOUR,
    latency_ms: 43, data_quality: 'MEASURED', execution_state: 'SUCCESS',
  });
}
for (let i = 0; i < 5; i += 1) {
  rows.push({
    id: `res_c${i}`, target_id: 'tgt1', check_id: 'chk1', probe_source: 'local_agent',
    execution_location: 'local_agent', method: 'https_rtt', measured_at: NOW - (5 - i) * HOUR,
    latency_ms: 174, data_quality: 'MEASURED', execution_state: 'SUCCESS',
  });
}
const packet = buildLatencyPacket({ packetId: 'pkt_bench', findingId: 'tgt1', results: rows, targetId: 'tgt1', now: NOW });

const cases = [
  ['good EN answer', 'en', `Current median latency is ${packet.current_median} ms from ${packet.sample_count} samples, against a baseline median of ${packet.baseline.median_ms} ms. Candidate causes include ISP congestion. Confidence: ${packet.confidence}.`],
  ['metadata dump (live 8B shape)', 'en', `packet_id pkt_live_33 created_at 1765450000000 observation_period start 1765363600000 current_median ${packet.current_median} sample_count ${packet.sample_count} confidence ${packet.confidence} ` + 'metadata '.repeat(120)],
  ['good BN answer', 'bn', 'বর্তমান median latency ১৭৪ ms, ৫টি sample থেকে। Baseline median ৪৩ ms। Confidence: হতে পারে এমন ব্যাখ্যা।'],
];

for (const [label, language, text] of cases) {
  for (let k = 0; k < 300; k += 1) validateEngineBOutput({ explanationText: text, packetJson: packet, language });
  const runs = [];
  for (let round = 0; round < 5; round += 1) {
    const n = 2000;
    const cpu0 = process.cpuUsage();
    const wall0 = performance.now();
    for (let k = 0; k < n; k += 1) validateEngineBOutput({ explanationText: text, packetJson: packet, language });
    const cpu = process.cpuUsage(cpu0);
    runs.push({ cpuMsPerRun: (cpu.user + cpu.system) / 1000 / n, wallMsPerRun: (performance.now() - wall0) / n });
  }
  const cpuValues = runs.map((r) => r.cpuMsPerRun).sort((a, b) => a - b);
  const verdict = validateEngineBOutput({ explanationText: text, packetJson: packet, language }).verdict;
  console.log(JSON.stringify({
    case: label,
    language,
    text_chars: text.length,
    verdict,
    cpu_ms_per_run_median: Number(cpuValues[2].toFixed(4)),
    cpu_ms_per_run_min: Number(cpuValues[0].toFixed(4)),
    cpu_ms_per_run_max: Number(cpuValues[4].toFixed(4)),
    note: 'local Node harness isolation only; not a Workers CPU figure',
  }));
}
