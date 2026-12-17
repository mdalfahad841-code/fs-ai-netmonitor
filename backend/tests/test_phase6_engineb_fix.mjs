#!/usr/bin/env node
/**
 * FS AI NetMonitor — Engine B fix round tests (2026-12-11).
 * Regression tests for the D-P6-17 live smoke FAIL (0/40 answers):
 * adapter extraction shapes, prompt/validator contract, timeout.
 * Local harness only: fake adapters replay the live failure shapes.
 * $0, 0 D1 writes, 0 Worker invocations, 0 Neurons, NO live AI call.
 */
import { buildLatencyPacket, buildQuestionPacket, CONFIDENCE_BN, toBanglaDigits } from '../src/engineA.mjs';
import {
  buildEngineBAnswerCard, buildEngineBPrompt, createWorkersAiAdapter,
  extractWorkersAiText, extractWorkersAiUsage, runEngineB, validateEngineBOutput,
  ENGINE_B_MODELS, ENGINE_B_POLICY,
} from '../src/aiStorage.mjs';

let passed = 0; let failed = 0; const failures = [];
function assert(c, label, extra = '') {
  if (c) { passed += 1; console.log(`PASS  ${label}`); }
  else { failed += 1; failures.push(label); console.log(`FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
}
function eq(a, b, label) { assert(a === b, label, `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }

const HOUR = 60 * 60 * 1000;
const NOW = Date.now();
function latencyRows({ method = 'https_rtt', baselineMs = 43, currentMs = 174 } = {}) {
  const rows = [];
  for (let i = 0; i < 20; i += 1) {
    rows.push({
      id: `res_b${i}`, target_id: 'tgt1', check_id: 'chk1', probe_source: 'local_agent',
      execution_location: 'local_agent', method, measured_at: NOW - (25 - i) * 2 * HOUR,
      latency_ms: baselineMs, data_quality: 'MEASURED', execution_state: 'SUCCESS',
    });
  }
  for (let i = 0; i < 5; i += 1) {
    rows.push({
      id: `res_c${i}`, target_id: 'tgt1', check_id: 'chk1', probe_source: 'local_agent',
      execution_location: 'local_agent', method, measured_at: NOW - (5 - i) * HOUR,
      latency_ms: currentMs, data_quality: 'MEASURED', execution_state: 'SUCCESS',
    });
  }
  return rows;
}
const packet = buildLatencyPacket({ packetId: 'pkt_fix', findingId: 'tgt1', results: latencyRows(), targetId: 'tgt1', now: NOW });
const goodEn = `Current median latency is ${packet.current_median} ms from ${packet.sample_count} samples, against a baseline median of ${packet.baseline.median_ms} ms. Candidate causes include ISP congestion. Confidence: ${packet.confidence}.`;
const goodBn = `বর্তমান median latency ${toBanglaDigits(packet.current_median)} ms, ${toBanglaDigits(packet.sample_count)}টি sample থেকে। Baseline median ${toBanglaDigits(packet.baseline.median_ms)} ms। Confidence: ${CONFIDENCE_BN[packet.confidence]}।`;

// 1. Adapter extraction — live shapes (Granite choices, 8B response)
{
  const graniteShape = {
    id: 'chatcmpl-x', object: 'chat.completion', created: 1765450000,
    model: '@cf/ibm-granite/granite-4.0-h-micro',
    choices: [{ message: { role: 'assistant', content: goodEn }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 550, completion_tokens: 60, total_tokens: 610 },
  };
  eq(extractWorkersAiText(graniteShape), goodEn, 'extract: Granite choices[0].message.content (live shape, was "" 10/10)');
  const eightBShape = { response: goodEn, choices: [{ message: { content: 'other' } }], usage: { prompt_tokens: 550, completion_tokens: 80 } };
  eq(extractWorkersAiText(eightBShape), goodEn, 'extract: 8B response field (live shape, 9/9)');
  eq(extractWorkersAiText({ result: { response: goodEn } }), goodEn, 'extract: nested result.response');
  eq(extractWorkersAiText({ result: graniteShape }), goodEn, 'extract: nested result.choices');
  eq(extractWorkersAiText({ choices: [{ text: goodEn }] }), goodEn, 'extract: choices[0].text');
  eq(extractWorkersAiText({ choices: [{ message: { content: [{ type: 'text', text: 'part ' }, { type: 'text', text: 'two' }] } }] }), 'part two', 'extract: array content parts joined');
  eq(extractWorkersAiText({ response: '' }), '', 'extract: empty response stays empty');
  eq(extractWorkersAiText(null), '', 'extract: null result is empty, never throws');
  eq(extractWorkersAiText({ choices: [] }), '', 'extract: empty choices is empty');
  eq(extractWorkersAiUsage(graniteShape).completion_tokens, 60, 'extract: usage from top level');
  eq(extractWorkersAiUsage({ result: { usage: { neurons: 3 } } }).neurons, 3, 'extract: usage nested');
  eq(extractWorkersAiUsage(null), null, 'extract: usage null-safe');
}

// 2. Adapter request shape: max_tokens cap + extraction end to end
{
  let captured = null;
  const env = { AI: { run: async (model, input) => { captured = { model, input }; return { choices: [{ message: { content: goodEn } }], usage: { prompt_tokens: 550, completion_tokens: 60 } }; } } };
  const adapter = createWorkersAiAdapter(env, { live: true });
  const out = await adapter({ model: ENGINE_B_MODELS.primary.id, prompt: 'card' });
  eq(out.text, goodEn, 'adapter: Granite-shaped result returns text end to end');
  eq(captured.input.max_tokens, 240, 'adapter: max_tokens 240 (was 700; 8B ran to cap live)');
  eq(ENGINE_B_POLICY.maxOutputTokens, 240, 'policy: maxOutputTokens 240');
  eq(createWorkersAiAdapter(env), null, 'adapter: still inert without explicit live flag');
}

// 3. Prompt: sanitized card, no metadata, exact format, allowed numbers
{
  const prompt = buildEngineBPrompt({ packet, question: 'why is it slow?', language: 'en' });
  assert(prompt.length <= ENGINE_B_POLICY.maxPromptCharsForModel, 'prompt: within char cap', `${prompt.length}`);
  assert(prompt.length < JSON.stringify(packet).length / 3, 'prompt: far smaller than raw packet JSON', `${prompt.length} vs ${JSON.stringify(packet).length}`);
  for (const leak of ['pkt_fix', 'tgt1', 'res_b0', 'res_c4', 'created_at', 'evidence_ids', 'observation_period', 'Evidence packet JSON', String(NOW)]) {
    assert(!prompt.includes(leak), `prompt: no metadata leak (${leak.slice(0, 24)})`);
  }
  assert(!/\d{4}-\d{2}-\d{2}T/.test(prompt), 'prompt: no ISO timestamp for the model to copy');
  assert(prompt.includes(`The final sentence must be exactly: Confidence: ${packet.confidence}.`), 'prompt: exact final confidence sentence required verbatim');
  assert(prompt.includes('ALLOWED NUMBERS'), 'prompt: explicit allowed-numbers list');
  for (const entry of packet.allowed_numbers) {
    assert(prompt.includes(entry.unit ? `${entry.value} ${entry.unit}` : String(entry.value)), `prompt: allowed number listed (${entry.value} ${entry.unit || ''})`);
  }
  assert(!/no forecast is offered/i.test(prompt), 'prompt: packet forecast clause stripped (live copies triggered validator)');
  const trendPacket = buildQuestionPacket({ packetId: 'pkt_trend', findingId: 'tgt1', question: 'trend?', results: latencyRows(), targetId: 'tgt1', now: NOW });
  const trendPrompt = buildEngineBPrompt({ packet: trendPacket, question: 'trend?', language: 'en' });
  assert(!/forecast/i.test(trendPrompt.split('ANSWER CARD:')[1]), 'prompt: trend card carries no forecast wording');
  // A card line with a non-packet number is dropped, so verbatim copying is safe.
  const poisoned = structuredClone(packet);
  poisoned.facts.display_lines.en.push('Epoch 1765450000000 and a spike of 999 ms were recorded.');
  const card = buildEngineBAnswerCard({ packet: poisoned, language: 'en' });
  assert(!card.includes('999') && !card.includes('1765450000000'), 'card: line with non-packet numbers dropped');
  // BN card: allowed numbers in Bangla digits, no Latin digits in card.
  const bnCard = buildEngineBAnswerCard({ packet, language: 'bn' });
  assert(bnCard.includes(toBanglaDigits(packet.current_median)), 'card BN: allowed numbers in Bangla digits');
  assert(!/[0-9]/.test(bnCard), 'card BN: no Latin digits for the model to copy');
  const bnPrompt = buildEngineBPrompt({ packet, question: 'কেন ধীর?', language: 'bn' });
  assert(bnPrompt.includes(`Confidence: ${CONFIDENCE_BN[packet.confidence]}।`), 'prompt BN: exact BN confidence sentence required verbatim');
}

// 4. runEngineB replaying the live failure shapes
{
  const graniteAdapter = createWorkersAiAdapter(
    { AI: { run: async () => ({ choices: [{ message: { content: goodEn } }], usage: { prompt_tokens: 550, completion_tokens: 60 } }) } },
    { live: true },
  );
  const okRun = await runEngineB({ packet, question: 'why?', model: ENGINE_B_MODELS.primary, modelAdapter: graniteAdapter });
  eq(okRun.state, 'available', 'run: Granite choices-shape good answer is available (was empty live)');

  // Live seq 16 shape: display-line copy, confidence label omitted.
  const omitted = 'Current median latency is 174 ms from 5 samples. Baseline median is 43 ms. Trend direction is worsening; no forecast is offered.';
  const omittedRun = await runEngineB({ packet, question: 'why?', model: ENGINE_B_MODELS.primary, modelAdapter: async () => ({ text: omitted }) });
  eq(omittedRun.state, 'validator_rejected', 'run: confidence-label omission still rejected (live failure shape)');

  // Live 8B shape: packet metadata dump with non-packet numbers.
  const dump = `packet_id pkt_live_33 created_at 1765450000000 observation_period start 1765363600000 current_median ${packet.current_median} sample_count ${packet.sample_count} confidence ${packet.confidence} ` + 'metadata '.repeat(120);
  const dumpRun = await runEngineB({ packet, question: 'why?', model: ENGINE_B_MODELS.fallback, modelAdapter: async () => ({ text: dump }) });
  eq(dumpRun.state, 'validator_rejected', 'run: metadata dump still rejected (live 8B failure shape)');

  // Token-cap runaway text (long, repetitive) is rejected, never served.
  const runaway = (`Current median latency is ${packet.current_median} ms. `).repeat(80) + `Confidence: ${packet.confidence}.`;
  const runawayRun = await runEngineB({ packet, question: 'why?', model: ENGINE_B_MODELS.fallback, modelAdapter: async () => ({ text: runaway }) });
  eq(runawayRun.state, 'validator_rejected', 'run: runaway-length answer rejected by length cap');

  const bnRun = await runEngineB({ packet, question: 'কেন?', language: 'bn', model: ENGINE_B_MODELS.primary, modelAdapter: async () => ({ text: goodBn }) });
  eq(bnRun.state, 'available', 'run: BN answer in exact format is available');
  const bnLatin = await runEngineB({ packet, question: 'কেন?', language: 'bn', model: ENGINE_B_MODELS.primary, modelAdapter: async () => ({ text: `বর্তমান median latency ${packet.current_median} ms। Confidence: ${CONFIDENCE_BN[packet.confidence]}।` }) });
  eq(bnLatin.state, 'validator_rejected', 'run: BN answer with Latin digits still rejected (live failure shape)');

  // Timeout: policy raised; a slow adapter past the limit is model_timeout.
  eq(ENGINE_B_POLICY.timeoutMs, 20000, 'policy: timeout 20 s (was 5 s; 9/40 live timeouts)');
  const slowRun = await runEngineB({ packet, question: 'why?', model: ENGINE_B_MODELS.primary, modelAdapter: () => new Promise((r) => setTimeout(() => r({ text: goodEn }), 60)), timeoutMs: 10 });
  eq(slowRun.state, 'unavailable', 'run: adapter past timeout is unavailable');
  eq(slowRun.reason, 'model_timeout', 'run: timeout reason recorded');
  const withinRun = await runEngineB({ packet, question: 'why?', model: ENGINE_B_MODELS.primary, modelAdapter: () => new Promise((r) => setTimeout(() => r({ text: goodEn }), 20)), timeoutMs: 5000 });
  eq(withinRun.state, 'available', 'run: slow-but-within-limit answer is available');
}

// 5. Validator not weakened: Round 3 rejection classes still reject
{
  const cases = [
    [`Current median latency is 999 ms. Confidence: ${packet.confidence}.`, 'non-packet number'],
    [`Current median latency is ${packet.current_median} ms. Wi-Fi interference is present. Confidence: ${packet.confidence}.`, 'cause not in packet'],
    [`Current median latency is ${packet.current_median} ms. It will worsen tomorrow. Confidence: ${packet.confidence}.`, 'forecast'],
    [`Current median latency is ${packet.current_median} ms. Confidence: Medium.`, 'medium confidence'],
    [`Current median latency is ${packet.current_median} ms from five samples. Confidence: ${packet.confidence}.`, 'spelled number'],
    [`Current median latency is ${packet.current_median} ms. Health score is 40. Confidence: ${packet.confidence}.`, 'health score'],
  ];
  for (const [text, label] of cases) {
    eq(validateEngineBOutput({ explanationText: text, packetJson: packet }).verdict, 'fail', `validator still rejects: ${label}`);
  }
  eq(validateEngineBOutput({ explanationText: goodEn, packetJson: packet }).verdict, 'pass', 'validator: exact-format good answer passes');
  eq(validateEngineBOutput({ explanationText: goodBn, packetJson: packet, language: 'bn' }).verdict, 'pass', 'validator: exact-format BN answer passes');
}

// 6. Audit findings M-1/L-1/L-2/L-4 regressions
{
  eq(extractWorkersAiText({ response: '   ', choices: [{ message: { content: goodEn } }] }), goodEn, 'extract: whitespace response does not shadow choices (L-4)');
  const poisoned = structuredClone(packet);
  poisoned.finding = 'Spike 9999 at epoch 1765450000000';
  poisoned.source = 'Agent 9999';
  poisoned.candidate_causes = [{ cause_id: 'isp_congestion', cause: 'ISP congestion 9999', cause_bn: 'ISP congestion 9999', confidence: packet.confidence, evidence_for: 'x', evidence_against: 'y' }];
  poisoned.recommended_next_test = { tool_id: 'traceroute9999', reason: 'x' };
  const card = buildEngineBAnswerCard({ packet: poisoned, language: 'en' });
  assert(!card.includes('9999') && !card.includes('1765450000000'), 'card: finding/source/cause/tool lines sanitized (L-2)');
  const bnCard = buildEngineBAnswerCard({ packet: poisoned, language: 'bn' });
  assert(!/[0-9]/.test(bnCard), 'card BN: poisoned packet still yields no Latin digits (L-2)');
  const big = structuredClone(packet);
  big.facts.display_lines.en = Array.from({ length: 60 }, (_, i) => `Current median latency is ${packet.current_median} ms from ${packet.sample_count} samples, line ${packet.sample_count}.`);
  const bigPrompt = buildEngineBPrompt({ packet: big, question: 'why? '.repeat(100), language: 'en' });
  assert(bigPrompt.length <= ENGINE_B_POLICY.maxPromptCharsForModel, 'prompt: oversized card fitted to cap (L-1)', `${bigPrompt.length}`);
  assert(bigPrompt.includes('ALLOWED NUMBERS'), 'prompt: ALLOWED NUMBERS survives truncation (L-1)');
  assert(bigPrompt.includes(`Confidence: ${packet.confidence}.`), 'prompt: confidence format survives truncation (L-1)');
}

  const manyAllowed = structuredClone(packet);
  manyAllowed.allowed_numbers = Array.from({ length: 2000 }, (_, i) => ({ value: i + 1000, unit: 'ms' }));
  const manyPrompt = buildEngineBPrompt({ packet: manyAllowed, question: 'why?', language: 'en' });
  assert(manyPrompt.length <= ENGINE_B_POLICY.maxPromptCharsForModel, 'prompt: pathological allowed-numbers list still fits cap (R-1)', `${manyPrompt.length}`);
  assert(manyPrompt.includes('ALLOWED NUMBERS'), 'prompt: ALLOWED NUMBERS present under pathological list (R-1)');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) { console.log(`FAILURES: ${failures.join('; ')}`); process.exit(1); }
