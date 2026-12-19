/**
 * Phase 7 Round 3 regression tests (2026-12-11): responsive/accessibility
 * static guards, EN/BN completeness, Fix Guide Bangla, CSP (T-XSS-06),
 * 8B BN honest labelling (D-P7-9 (a)). Local harness only — 0 D1 writes,
 * 0 Worker invocations, 0 Neurons. Live renders were verified separately
 * with headless Chromium (see PHASE7_ROUND3_REPORT_2026-12-11.md).
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { ENGINE_B_MODELS, chooseEngineBModel, runEngineB } from '../src/aiStorage.mjs';

let passed = 0; let failed = 0;
function eq(actual, expected, name) {
  if (actual === expected) { passed += 1; console.log(`PASS  ${name}`); }
  else { failed += 1; console.log(`FAIL  ${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); }
}
function ok(cond, name) { eq(Boolean(cond), true, name); }

const fe = (p) => readFileSync(new URL(`../../frontend/${p}`, import.meta.url), 'utf8');
const indexHtml = fe('index.html');
const styles = fe('assets/styles.css');
const appJs = fe('assets/app.js');
const toolsJs = fe('assets/tools.js');

// --- CSP / T-XSS-06 ---
const csp = indexHtml.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1] || '';
ok(csp.includes("script-src 'self'"), 'csp: script-src self');
ok(!/script-src[^;]*unsafe-inline/.test(csp), 'csp: no unsafe-inline scripts');
ok(!/script-src[^;]*unsafe-eval/.test(csp), 'csp: no unsafe-eval');
ok(csp.includes("object-src 'none'"), 'csp: object-src none');
ok(csp.includes("base-uri 'self'"), 'csp: base-uri self');
ok(!/<script>(?![^>]*src=)/.test(indexHtml.replace(/<script src="[^"]+"><\/script>/g, '')), 'csp: no inline script block in index.html');
ok(indexHtml.includes('assets/theme-init.js'), 'csp: pre-paint theme externalised');
ok(!/\son\w+=/.test(indexHtml), 'csp: no inline event handlers in index.html');
ok(!/\beval\s*\(/.test(appJs + toolsJs), 'csp: no eval() in frontend JS');

// --- Responsive / accessibility static guards ---
ok(indexHtml.includes('name="viewport" content="width=device-width, initial-scale=1"'), 'a11y: viewport meta');
ok(indexHtml.includes('class="skip-link"'), 'a11y: skip link present');
ok(styles.includes(':focus-visible{outline:3px'), 'a11y: visible focus outline');
ok(styles.includes('@media (prefers-reduced-motion:reduce)'), 'a11y: reduced-motion media query');
ok(/\.mnav a\{[^}]*min-height:56px/.test(styles), 'a11y: bottom-nav tap target >= 48px (56px icon+label, design pack 2026-12-18)');
ok(/\.iconbtn\{[^}]*min-height:48px/.test(styles), 'a11y: icon button tap target >= 48px (design pack 2026-12-18)');
ok(styles.includes('@media (max-width:1023px)'), 'responsive: tablet band <=1023px (design-pack MATCH: no sidebar)');
ok(!indexHtml.includes('<aside'), 'layout: no sidebar anywhere (design-pack MATCH 2026-12-18)');
ok(/\.mnav\{position:fixed/.test(styles), 'layout: fixed bottom icon nav on all widths');
ok(styles.includes('@media (max-width:680px)'), 'responsive: phone band <=680px');
ok(indexHtml.includes('© 2026 <a href="https://fs-ai-bd.pages.dev" target="_blank" rel="noopener">FS AI</a>'), 'footer: owner footer rule intact');
eq((indexHtml.match(/©/g) || []).length, 1, 'footer: exactly one copyright sign');
ok(!indexHtml.includes('All rights reserved'), 'footer: no All rights reserved');

// --- EN/BN completeness ---
const sandbox = { window: {} };
vm.runInNewContext(fe('assets/i18n.js'), sandbox);
const en = sandbox.window.NM_I18N.en; const bn = sandbox.window.NM_I18N.bn;
eq(Object.keys(en).sort().join(','), Object.keys(bn).sort().join(','), 'i18n: EN/BN key parity');
eq(Object.keys(en).length, 265, 'i18n: 265 keys per language (262 + 3 cleanup Part 2 keys 2026-12-19: backToStudio, transparencyTitle, transparencySub)');
const hooks = [...indexHtml.matchAll(/data-i18n(?:-ph)?="(\w+)"/g)].map((m) => m[1]);
ok(hooks.length >= 70, 'i18n: at least 70 data-i18n hooks in index.html');
eq(hooks.filter((h) => !(h in en) || !(h in bn)).length, 0, 'i18n: every hook has EN+BN string');
ok(!Object.values(bn).some((v) => v.includes('\uFFFD')), 'i18n: no replacement chars in BN strings');
const lPairs = [...appJs.matchAll(/\bL\("((?:[^"\\]|\\.)*)","((?:[^"\\]|\\.)*)"\)/g)];
ok(lPairs.length >= 80, 'i18n: tool name/desc L() pairs present');
eq(lPairs.filter((m) => !/[\u0980-\u09FF]/.test(m[2])).length, 0, 'i18n: every L() BN side contains Bangla script');

// --- Fix Guide Bangla (D-P7-13 (a)) ---
const fgSandbox = { window: { NMApp: { lang: 'bn' }, addEventListener: () => {} }, console, setTimeout, clearTimeout, setInterval, clearInterval };
fgSandbox.window.NM = undefined;
fgSandbox.NMApp = fgSandbox.window.NMApp; // browser: window.NMApp is the bare global
vm.runInNewContext(toolsJs, fgSandbox);
const NM = fgSandbox.window.NM;
eq(NM.FIX_GUIDE.length, 11, 'fixguide: 11 entries');
eq(NM.FIX_GUIDE.filter((f) => !f.bnSteps || f.bnSteps.length !== f.steps.length).length, 0,
  'fixguide: bnSteps same step count as EN for 11/11');
eq(NM.FIX_GUIDE.filter((f) => !f.bn || !f.bnWhen).length, 0, 'fixguide: BN title+when for 11/11');
const bnHtml = NM.fixGuideHTML(['noConn']);
ok(bnHtml.includes('আপনার রানে মিলেছে'), 'fixguide: matched chip in Bangla when lang=bn');
ok(!bnHtml.includes('MATCHED BY YOUR RUN'), 'fixguide: no EN matched chip in BN render');
ok(!bnHtml.includes('Look at the router'), 'fixguide: no EN step body in BN render');
ok(bnHtml.includes('রাউটারের দিকে তাকান'), 'fixguide: BN step body rendered');
fgSandbox.NMApp.lang = 'en';
const enHtml = NM.fixGuideHTML(['noConn']);
ok(enHtml.includes('MATCHED BY YOUR RUN'), 'fixguide: EN matched chip when lang=en');
ok(enHtml.includes('Look at the router'), 'fixguide: EN step body rendered');
// XSS escaping on the fix-guide surface (T-XSS-07/08 render seam)
eq(NM.esc('<img src=x onerror=1>'), '&lt;img src=x onerror=1&gt;', 'xss: NM.esc escapes payload');

// --- 8B BN honest labelling (D-P7-9 (a)) ---
eq(ENGINE_B_MODELS.primary.languages.join(','), 'en,bn', '8b-bn: Granite labelled EN+BN');
eq(ENGINE_B_MODELS.fallback.languages.join(','), 'en', '8b-bn: 8B labelled EN-only');
const quota = (g, f) => ({
  primary: { remaining: g }, fallback: { remaining: f },
  global: { neurons_charged: 0 },
});
eq(chooseEngineBModel(quota(5, 5), 'bn').model.label, 'Granite', '8b-bn: BN picks Granite');
const bnExhausted = chooseEngineBModel(quota(0, 5), 'bn');
eq(bnExhausted.model, null, '8b-bn: BN never falls back to 8B');
eq(bnExhausted.state, 'fallback_not_available_for_language', '8b-bn: BN exhaustion state named honestly');
eq(chooseEngineBModel(quota(0, 5), 'en').model.label, '8B', '8b-bn: EN fallback still 8B');
eq(chooseEngineBModel(quota(0, 0), 'bn').state, 'user_allowance_exhausted', '8b-bn: both exhausted state unchanged');
eq(chooseEngineBModel(quota(0, 5)).model.label, '8B', '8b-bn: default language EN unchanged');
let adapterCalled = false;
const guarded = await runEngineB({
  packet: {}, question: 'q', language: 'bn',
  model: { ...ENGINE_B_MODELS.fallback },
  modelAdapter: async () => { adapterCalled = true; return { text: 'x' }; },
});
eq(guarded.state, 'unavailable', '8b-bn: runEngineB refuses 8B for BN');
eq(guarded.reason, 'fallback_not_available_for_language', '8b-bn: refusal reason named');
eq(guarded.attempted, false, '8b-bn: no attempt charged');
eq(adapterCalled, false, '8b-bn: adapter never called for BN 8B');
const guardedUnknown = await runEngineB({
  packet: {}, question: 'q', language: 'bn',
  model: { id: 'unknown-model', label: 'Unknown' },
  modelAdapter: async () => { adapterCalled = true; return { text: 'x' }; },
});
eq(guardedUnknown.state, 'unavailable', '8b-bn: unknown model fails closed for BN');
eq(adapterCalled, false, '8b-bn: adapter never called for unknown BN model');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
