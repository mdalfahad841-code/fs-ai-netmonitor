#!/usr/bin/env node
/**
 * Snippet-apply assertions (2026-12-19, owner: "Sob gula miliye apply koro").
 * PWA manifest/icons/theme, i18n parity + adopted wording, exact
 * insufficient-evidence lines, 3-point AI prompt structure, cache safety
 * (version 5-min public; everything else no-store), quota pause stronger
 * than the snippet's 9500/day. Local only, $0.
 */
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';
import { buildLatencyPacket } from '../src/engineA.mjs';
import { buildEngineBPrompt, INSUFFICIENT_EVIDENCE, ENGINE_B_POLICY } from '../src/aiStorage.mjs';
import { systemVersion, systemHealth } from '../src/handlers.mjs';
import { dispatch } from '../src/router.mjs';

let passed = 0; let failed = 0;
function ok(cond, name, extra = '') {
  if (cond) { passed += 1; console.log(`PASS  ${name}`); }
  else { failed += 1; console.log(`FAIL  ${name}${extra ? ` — ${extra}` : ''}`); }
}
const fe = (p) => readFileSync(new URL(`../../frontend/${p}`, import.meta.url), 'utf8');
const feBuf = (p) => readFileSync(new URL(`../../frontend/${p}`, import.meta.url));

// --- PWA manifest ---
ok(existsSync(new URL('../../frontend/manifest.webmanifest', import.meta.url)), 'manifest exists');
const manifest = JSON.parse(fe('manifest.webmanifest'));
ok(manifest.name === 'FS AI NetMonitor', 'manifest name keeps FS AI brand');
ok(manifest.short_name === 'NetMonitor', 'manifest short_name');
ok(manifest.start_url === '/#dashboard', 'manifest start_url real hash route');
ok(manifest.scope === '/', 'manifest scope /');
ok(manifest.display === 'standalone', 'manifest standalone');
ok(manifest.theme_color === '#0A1626', 'manifest theme_color design navy');
ok(manifest.background_color === '#050B16', 'manifest background design navy');
const iconSizes = manifest.icons.map((i) => i.sizes);
ok(iconSizes.includes('192x192') && iconSizes.includes('512x512'), 'manifest 192+512 icons');
ok(manifest.icons.some((i) => i.purpose === 'maskable'), 'manifest maskable icon');

// --- Icons: real PNGs, exact dimensions (IHDR) ---
for (const [file, dim] of [['icon-192.png', 192], ['icon-512.png', 512]]) {
  const buf = feBuf(file);
  ok(buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), `${file} PNG signature`);
  ok(buf.readUInt32BE(16) === dim && buf.readUInt32BE(20) === dim, `${file} ${dim}x${dim}`);
}

// --- index.html head wiring ---
const index = fe('index.html');
const head = index.slice(0, index.indexOf('</head>'));
ok(head.includes('<meta name="theme-color" content="#0A1626">'), 'theme-color meta');
ok(head.includes('<link rel="manifest" href="/manifest.webmanifest">'), 'manifest link');
ok(head.includes('<link rel="apple-touch-icon" href="/icon-192.png">'), 'apple-touch-icon');
ok(!index.includes('serviceWorker'), 'no service worker (manifest-only, documented)');
// #dashboard is a real route: view section + app.js default hash.
ok(index.includes('id="view-dashboard"'), 'view-dashboard section exists');
ok(fe('assets/app.js').includes('"#dashboard"'), 'app.js default hash #dashboard');

// --- i18n parity + adopted wording ---
const sandbox = { window: {} };
vm.runInNewContext(fe('assets/i18n.js'), sandbox);
const { en, bn } = sandbox.window.NM_I18N;
const enKeys = Object.keys(en).sort(); const bnKeys = Object.keys(bn).sort();
ok(enKeys.length === bnKeys.length, `i18n parity count ${enKeys.length}/${bnKeys.length}`);
ok(JSON.stringify(enKeys) === JSON.stringify(bnKeys), 'i18n parity exact key sets');
ok(en.btnRunDiag === 'Run Full Diagnostics', 'adopted run button EN');
ok(bn.btnRunDiag === 'ডায়াগনস্টিকস শুরু করুন', 'adopted run button BN');
ok(en.aiPlaceholder === 'Ask about your test results…', 'adopted AI placeholder EN');
ok(bn.aiPlaceholder === 'ফলাফল সম্পর্কে প্রশ্ন করুন…', 'adopted AI placeholder BN');
ok(en.aiAsk === 'Analyze' && bn.aiAsk === 'বিশ্লেষণ করুন', 'adopted Analyze label EN/BN');
ok(bn.kpiLat === 'ল্যাটেন্সি', 'latency BN spelling, no misleading (পিং)');
ok(!bn.kpiLat.includes('পিং'), 'latency never labelled ping (HTTPS RTT is not ICMP)');
ok(en.kpiDown === 'Download' && en.kpiUp === 'Upload' && en.kpiLat === 'Latency' && en.kpiJit === 'Jitter', 'KPI labels EN kept');
// Cleanup Part 2 (2026-12-19, owner merged objectives): ready-state wording
// adopted ONLY with truth subtitle + grey pill; see test_cleanup_part2.mjs.
ok(en.healthUnknown === 'Ready to test' && bn.healthUnknown === 'পরীক্ষার জন্য প্রস্তুত', 'ready-state EN/BN (Part 2)');
ok(en.healthWhy.includes('No measurements yet'), 'ready-state truth subtitle EN');
ok(en.aiNoEvidence === 'Insufficient evidence. Run diagnostics first.', 'exact insufficient line EN (frontend)');
ok(bn.aiNoEvidence === 'পর্যাপ্ত তথ্য নেই। আগে ডায়াগনস্টিক রান করুন।', 'exact insufficient line BN (frontend)');
ok(en.aiNoEvidence === INSUFFICIENT_EVIDENCE.en && bn.aiNoEvidence === INSUFFICIENT_EVIDENCE.bn, 'frontend/backend insufficient lines identical');

// --- AI prompt: exact line + 3-point structure, rules not weakened ---
const NOW = Date.now(); const HOUR = 3600000;
const rows = [];
for (let i = 0; i < 20; i += 1) rows.push({ id: `b${i}`, target_id: 't1', check_id: 'c1', probe_source: 'local_agent', execution_location: 'local_agent', method: 'https_rtt', measured_at: NOW - (25 - i) * 2 * HOUR, latency_ms: 43, data_quality: 'MEASURED', execution_state: 'SUCCESS' });
for (let i = 0; i < 5; i += 1) rows.push({ id: `c${i}`, target_id: 't1', check_id: 'c1', probe_source: 'local_agent', execution_location: 'local_agent', method: 'https_rtt', measured_at: NOW - (5 - i) * HOUR, latency_ms: 174, data_quality: 'MEASURED', execution_state: 'SUCCESS' });
const packet = buildLatencyPacket({ packetId: 'pkt_snip', findingId: 't1', results: rows, targetId: 't1', now: NOW });
const promptEn = buildEngineBPrompt({ packet, question: 'why slow?', language: 'en' });
const promptBn = buildEngineBPrompt({ packet, question: 'কেন ধীর?', language: 'bn' });
ok(promptEn.includes('reply exactly: Insufficient evidence. Run diagnostics first.'), 'prompt exact insufficient line EN');
ok(promptBn.includes('reply exactly: পর্যাপ্ত তথ্য নেই। আগে ডায়াগনস্টিক রান করুন।'), 'prompt exact insufficient line BN');
ok(promptEn.includes('at most three points') && promptEn.includes('observation') && promptEn.includes('likely cause') && promptEn.includes('next step'), 'prompt 3-point structure');
ok(promptBn.includes('simple, everyday Bangla'), 'prompt simple Bangla rule');
ok(promptEn.includes('ALLOWED NUMBERS') && promptEn.includes('Never write ping or packet loss'), 'prompt evidence rules not weakened');
ok(promptEn.length <= ENGINE_B_POLICY.maxPromptCharsForModel, 'prompt within char cap');

// --- Cache safety ---
const version = await systemVersion({});
ok(version.headers['Cache-Control'] === 'public, max-age=300', 'version static data cached 5 min');
const health = await systemHealth({ d1Connected: true, encryptionKeyAvailable: true });
ok(!('Cache-Control' in (health.headers || {})), 'health handler sets no cache (router no-store applies)');
const notFound = await dispatch({}, { method: 'GET', pathname: '/api/v1/nope', headers: {} });
ok(notFound.headers['Cache-Control'] === 'no-store', 'API default no-store (never cache personal/measurement)');

// --- Quota pause stronger than snippet 9500/day ---
ok(ENGINE_B_POLICY.operatingNeuronBudgetPerDay === 8000, 'AI operating budget 8000 Neurons/day');
ok(ENGINE_B_POLICY.operatingNeuronBudgetPerDay < 9500, 'pause threshold stricter than snippet 9500');
ok(ENGINE_B_POLICY.freeAllocationNeuronsPerDay === 10000, 'free allocation 10000 Neurons/day');

console.log(`\nSnippet-apply tests: ${passed} PASS, ${failed} FAIL`);
process.exit(failed ? 1 : 0);
