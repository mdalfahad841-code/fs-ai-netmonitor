#!/usr/bin/env node
/**
 * Cleanup Part 2 assertions (2026-12-19, owner objectives merged into
 * snippet-apply round + audit 68 M-1/L-1). Brand de-duplication, back
 * link, Transparency & Limits accordion, ready-state truth rule,
 * i18n parity, BN latency spelling, M-1 validator/prompt, PWA
 * manifest-only decision. Local only, $0.
 */
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';
import { buildLatencyPacket } from '../src/engineA.mjs';
import { buildEngineBPrompt, validateEngineBOutput, INSUFFICIENT_EVIDENCE } from '../src/aiStorage.mjs';

let passed = 0; let failed = 0;
function ok(cond, name, extra = '') {
  if (cond) { passed += 1; console.log(`PASS  ${name}`); }
  else { failed += 1; console.log(`FAIL  ${name}${extra ? ` — ${extra}` : ''}`); }
}
const fe = (p) => readFileSync(new URL(`../../frontend/${p}`, import.meta.url), 'utf8');
const index = fe('index.html');
const css = fe('assets/styles.css');

// --- 1. Brand: single, no wide/narrow duplication ---
ok(index.includes('<b>FS AI NetMonitor</b>'), 'brand single FS AI NetMonitor');
ok(index.includes('<span>FS AI Network Intelligence</span>'), 'brand subtitle FS AI Network Intelligence');
ok(!index.includes('brand-wide') && !index.includes('brand-narrow')
  && !index.includes('brandsub-wide') && !index.includes('brandsub-narrow'), 'no brand duplication spans');
ok((index.match(/FS AI NetMonitor/g) || []).length >= 1
  && !index.includes('NETMONITORNETMONITOR'), 'no NETMONITORNETMONITOR text');
ok(!css.includes('brand-narrow') && !css.includes('brand-wide'), 'no brand duplication CSS');

// --- 1. Back link EN/BN ---
ok(index.includes('class="backlink" href="https://fs-ai-bd.pages.dev" data-i18n="backToStudio"'), 'back link to FS AI Studio');
ok(index.includes('← Back to FS AI Studio'), 'back link EN default text');

// --- 1. Transparency & Limits accordion; truth/OFF/privacy stay visible ---
ok(index.includes('id="transparencyCard"'), 'Transparency & Limits accordion exists');
const tCard = index.slice(index.indexOf('id="transparencyCard"'), index.indexOf('id="transparencyCard"') + 2600);
for (const key of ['quotaTitle', 'quotaBody', 'quotaNote', 'sidebarNote', 'aiBody', 'confidenceNote', 'channelsNote']) {
  ok(tCard.includes(`data-i18n="${key}"`), `transparency card carries ${key}`);
}
const dash = index.slice(index.indexOf('id="view-dashboard"'), index.indexOf('id="view-diagnostics"'));
ok(!dash.includes('quotaNote') && !dash.includes('quotaBody') && !dash.includes('aiBody'),
  'dashboard carries no verbose quota/engine disclaimer');
ok(dash.includes('recentTransparency'), 'dashboard measurement-transparency row stays visible');
const aiView = index.slice(index.indexOf('id="view-ai"'), index.indexOf('id="view-alltools"'));
ok(aiView.includes('data-i18n="aiBody"') && aiView.includes('data-i18n="confidenceNote"'),
  'engine/confidence labels stay visible where AI results show');
ok(index.includes('data-i18n="disclosureBody"') && index.includes('data-i18n="channelsNote"'),
  'privacy disclosure + Push/Telegram OFF note accessible in Settings');

// --- 2. Zero-state ready wording + truth rule ---
const sandbox = { window: {} };
vm.runInNewContext(fe('assets/i18n.js'), sandbox);
const { en, bn } = sandbox.window.NM_I18N;
ok(en.healthUnknown === 'Ready to test', 'zero-state EN Ready to test');
ok(bn.healthUnknown === 'পরীক্ষার জন্য প্রস্তুত', 'zero-state BN ready');
ok(en.healthWhy.includes('No measurements yet'), 'zero-state subtitle EN states no measurements');
ok(bn.healthWhy.includes('এখনো কোনো মাপ নেই'), 'zero-state subtitle BN states no measurements');
ok(en.btnRunDiag === 'Run Full Diagnostics' && bn.btnRunDiag.length > 0, 'Run Full Diagnostics CTA EN+BN');
ok(index.includes('data-i18n="healthUnknown">Ready to test</span>'), 'index default ready-state');
ok((index.match(/data-i18n="btnRunDiag"/g) || []).length >= 2, 'hero + mobile CTA use btnRunDiag');
// System/health pill grey until measured: unknown kind adds no ok/warn/bad
// class (app.js) and the dot default colour is the grey --skip token.
const app = fe('assets/app.js');
ok(app.includes('kind==="ok"?"ok":kind==="warn"?"warn":kind==="bad"?"bad":""'),
  'unknown health kind gets no coloured pill class');
ok(css.includes('.syspill .dot{width:10px;height:10px;border-radius:50%;background:var(--skip)'),
  'system pill dot grey (--skip) by default');
ok(en.healthWordUnknown === 'Unknown', 'health word stays Unknown until measured');

// --- 3. i18n parity exact ---
const enKeys = Object.keys(en).sort(); const bnKeys = Object.keys(bn).sort();
ok(enKeys.length === bnKeys.length, `i18n parity count ${enKeys.length}/${bnKeys.length}`);
ok(JSON.stringify(enKeys) === JSON.stringify(bnKeys), 'i18n parity exact key sets');
ok(en.backToStudio === '← Back to FS AI Studio' && bn.backToStudio.includes('FS AI Studio'), 'backToStudio EN/BN');
ok(en.transparencyTitle === 'Transparency & Limits' && bn.transparencyTitle === 'স্বচ্ছতা ও সীমা', 'transparencyTitle EN/BN');
ok(Boolean(en.transparencySub) && Boolean(bn.transparencySub), 'transparencySub EN/BN');

// --- L-1: BN latency spelling consistent everywhere in frontend ---
for (const f of ['assets/i18n.js', 'assets/app.js', 'assets/tools.js', 'assets/account.js', 'index.html']) {
  ok(!fe(f).includes('লেটেন্সি'), `L-1 no লেটেন্সি in ${f}`);
}
ok(bn.kpiLat === 'ল্যাটেন্সি' && bn.rowHttps === 'HTTPS ল্যাটেন্সি' && bn.acctLatency === 'ল্যাটেন্সি',
  'L-1 ল্যাটেন্সি consistent (kpi/row/account)');

// --- 4. PWA: manifest dark colours aligned to design; SW decision ---
const manifest = JSON.parse(fe('manifest.webmanifest'));
ok(manifest.display === 'standalone' && manifest.theme_color === '#0A1626'
  && manifest.background_color === '#050B16', 'manifest standalone dark design colours');
ok(css.includes('--bg:#050B16') && css.includes('--band:#0A1626'), 'manifest colours match CSS dark tokens');
ok(!index.includes('serviceWorker') && !existsSync(new URL('../../frontend/sw.js', import.meta.url)),
  'no service worker (manifest-only, documented decision)');
ok(fe('google90e8697476c1d976.html') === 'google-site-verification: google90e8697476c1d976.html',
  'google verification file exact body untouched');

// --- M-1: exact insufficient line accepted when evidence insufficient ---
const NOW = Date.now(); const HOUR = 3600000;
const emptyPacket = buildLatencyPacket({ packetId: 'pkt_m1_empty', findingId: 't1', results: [], targetId: 't1', now: NOW });
ok(emptyPacket.confidence === 'Insufficient evidence', 'M-1 empty packet confidence insufficient',
  emptyPacket.confidence);
ok(validateEngineBOutput({ explanationText: INSUFFICIENT_EVIDENCE.en, packetJson: emptyPacket, language: 'en' }).verdict === 'pass',
  'M-1 exact EN line accepted as complete answer');
ok(validateEngineBOutput({ explanationText: INSUFFICIENT_EVIDENCE.bn, packetJson: emptyPacket, language: 'bn' }).verdict === 'pass',
  'M-1 exact BN line accepted as complete answer (was rejected: no confidence label)');
ok(validateEngineBOutput({ explanationText: `  ${INSUFFICIENT_EVIDENCE.en}  `, packetJson: emptyPacket, language: 'en' }).verdict === 'pass',
  'M-1 exact line with surrounding whitespace accepted');
// With measured facts, the exact line must still fail (would hide evidence).
const rows = [];
for (let i = 0; i < 20; i += 1) rows.push({ id: `b${i}`, target_id: 't1', check_id: 'c1', probe_source: 'local_agent', execution_location: 'local_agent', method: 'https_rtt', measured_at: NOW - (25 - i) * 2 * HOUR, latency_ms: 43, data_quality: 'MEASURED', execution_state: 'SUCCESS' });
for (let i = 0; i < 5; i += 1) rows.push({ id: `c${i}`, target_id: 't1', check_id: 'c1', probe_source: 'local_agent', execution_location: 'local_agent', method: 'https_rtt', measured_at: NOW - (5 - i) * HOUR, latency_ms: 174, data_quality: 'MEASURED', execution_state: 'SUCCESS' });
const fullPacket = buildLatencyPacket({ packetId: 'pkt_m1_full', findingId: 't1', results: rows, targetId: 't1', now: NOW });
ok(fullPacket.confidence !== 'Insufficient evidence', 'M-1 full packet confidence measured', fullPacket.confidence);
ok(validateEngineBOutput({ explanationText: INSUFFICIENT_EVIDENCE.en, packetJson: fullPacket, language: 'en' }).verdict === 'fail',
  'M-1 exact line rejected when measured facts exist');
ok(validateEngineBOutput({ explanationText: INSUFFICIENT_EVIDENCE.bn, packetJson: fullPacket, language: 'bn' }).verdict === 'fail',
  'M-1 exact BN line rejected when measured facts exist');
// Prompt no longer self-contradicts.
const promptEn = buildEngineBPrompt({ packet: fullPacket, question: 'why slow?', language: 'en' });
ok(promptEn.includes('that line alone is the complete answer; add nothing else, no confidence sentence'),
  'M-1 prompt exact line is complete answer');
ok(promptEn.includes('Otherwise — The final sentence must be exactly: Confidence:'),
  'M-1 prompt confidence sentence only otherwise');

console.log(`\nCleanup Part 2 tests: ${passed} PASS, ${failed} FAIL`);
process.exit(failed ? 1 : 0);
