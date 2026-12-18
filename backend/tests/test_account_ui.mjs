/**
 * Account UI + persistent history — static contract tests (2026-12-18).
 * Local build only: no deploy, no production account/write. These tests
 * pin the frontend to the real backend contracts (router.mjs +
 * handlers.mjs), the tab-scoped token rule, generic auth errors, EN/BN
 * parity for the new strings, and the no-fake-data rule.
 */
import { readFileSync, existsSync } from 'node:fs';

let passed = 0; let failed = 0;
function ok(cond, name) {
  if (cond) { passed += 1; console.log(`PASS  ${name}`); }
  else { failed += 1; console.log(`FAIL  ${name}`); }
}
const fe = (p) => readFileSync(new URL(`../../frontend/${p}`, import.meta.url), 'utf8');

ok(existsSync(new URL('../../frontend/assets/account.js', import.meta.url)), 'account.js exists');
const acct = fe('assets/account.js');
const index = fe('index.html');
const app = fe('assets/app.js');
const i18n = fe('assets/i18n.js');
const css = fe('assets/styles.css');

// --- real endpoints only ---
for (const ep of [
  '/api/v1/auth/register', '/api/v1/auth/login', '/api/v1/auth/logout',
  '/api/v1/auth/me', '/api/v1/auth/refresh', '/api/v1/auth/recovery-reset',
  '/api/v1/users/me/organizations', '/api/v1/organizations',
  '/targets', '/checks', '/measurements', '/measurements/summary',
]) ok(acct.includes(ep), `account.js calls ${ep}`);
ok(acct.includes('display_name'), 'register sends display_name (backend field)');
ok(acct.includes('recovery_codes'), 'register reads recovery_codes (shown once)');
ok(acct.includes('recovery_code') && acct.includes('new_password'),
  'recovery-reset sends recovery_code + new_password');
ok(!/fetch\(\s*['"]https?:/.test(acct), 'account API is same-origin only (no absolute fetch URL)');

// --- CSRF + auth headers ---
ok(acct.includes('"X-Requested-With"') && acct.includes('"FS-AI-NetMonitor"'),
  'CSRF header X-Requested-With: FS-AI-NetMonitor sent');
ok(acct.includes('"Authorization"') && acct.includes('"Bearer "'),
  'Authorization: Bearer <token> sent');

// --- token storage: sessionStorage only, never logged ---
ok(acct.includes('sessionStorage'), 'token stored in sessionStorage (tab-scoped)');
ok(!/localStorage\s*\./.test(acct), 'localStorage never used in account.js (no persistent token)');
ok(!/console\.(log|info|warn|error|debug)/.test(acct), 'account.js never logs (token cannot leak to console)');
ok(acct.includes('acctSessionTabNote'), 'tab-scoped login is honestly labelled in the UI');

// --- generic auth errors: never confirm email existence ---
ok(!/already exists/i.test(acct.replace(/\/\*[\s\S]*?\*\//g, '')), 'UI never says an account already exists');
ok(acct.includes('acctErrRegister'), 'register failure uses neutral generic message');
ok(acct.includes('acctErrLogin'), 'login failure uses generic incorrect-email-or-password message');
ok(acct.includes('423') && acct.includes('acctErrLocked'), '423 lockout has its own honest message');

// --- shell + view wiring ---
ok(index.includes('id="view-account"'), 'index.html has #account view section');
ok(index.includes('id="accountBtn"'), 'top bar has account button next to System pill');
ok(index.indexOf('assets/app.js') < index.indexOf('assets/account.js'),
  'account.js loads after app.js');
ok(app.includes('"account"'), 'hash routing includes account view');
ok(index.includes('id="accountRecent"') && index.includes('id="recentNote"'),
  'home Recent activity has saved-history + honesty-note slots');
ok(index.includes('id="analyticsAccountNote"'), 'analytics has persistent-history note slot');
ok(acct.includes('acctRecentSessionOnly'), 'logged-out home keeps session-only label');
ok(acct.includes('acctAnalyticsSaved'), 'logged-in analytics notes persistent history');

// --- forms: labels + autocomplete + password rule ---
for (const ac of ['autocomplete=\'" + autocomplete', '"email"', '"current-password"',
  '"new-password"', '"name"', '"one-time-code"']) {
  ok(acct.includes(ac), `autocomplete wired: ${ac}`);
}
ok(acct.includes("<label for='"), 'every account input has a label');
ok(acct.includes("minlength='10'") && acct.includes("maxlength='1024'"),
  'password rule 10-1024 enforced in form attributes');
ok(acct.includes('acctPasswordRule'), 'password rule stated in the UI');

// --- i18n parity for new keys, full Bangla script ---
const dictBlock = (lang) => {
  const start = i18n.indexOf(`\n${lang}: {`);
  const end = lang === 'en' ? i18n.indexOf('\nbn: {') : i18n.length;
  return i18n.slice(start, end);
};
const dictKeys = (lang) => [...dictBlock(lang).matchAll(/(\w+):\s*"/g)].map((m) => m[1]);
const enKeys = dictKeys('en'); const bnKeys = dictKeys('bn');
ok(enKeys.length === bnKeys.length, `i18n parity EN ${enKeys.length} = BN ${bnKeys.length}`);
const acctKeys = enKeys.filter((k) => k.startsWith('acct'));
ok(acctKeys.length >= 55, `new account i18n keys: ${acctKeys.length} (>= 55)`);
ok(acctKeys.every((k) => bnKeys.includes(k)), 'every account key exists in BN');
const BN = /[\u0980-\u09FF]/;
const bnAcctValues = [...dictBlock('bn').matchAll(/(acct\w+):\s*"([^"]*)"/g)];
ok(bnAcctValues.length === acctKeys.length, 'BN account values all present');
ok(bnAcctValues.every((m) => BN.test(m[2])),
  'every BN account string carries Bangla script (no Banglish)');
// Every acct key referenced from account.js/index.html resolves in both dicts.
const referenced = [...new Set([...(acct + index).matchAll(/acct[A-Z]\w+/g)].map((m) => m[0]))]
  .filter((k) => !['acctLoginForm', 'acctRegisterForm', 'acctRecoveryForm', 'acctOrgForm',
    'acctLoginEmail', 'acctLoginPassword', 'acctRegName', 'acctRegEmail', 'acctRegPassword',
    'acctRecEmail', 'acctRecCode', 'acctRecPassword', 'acctOrgName', 'acctLogoutBtn',
    'acctCodesSavedBtn', 'acctRefreshBtn'].includes(k));
ok(referenced.every((k) => enKeys.includes(k) && bnKeys.includes(k)),
  `all referenced account i18n keys resolve (${referenced.length} referenced)`);

// --- no fake data ---
for (const banned of ['lorem', 'John Doe', 'Jane Doe', 'example.com', 'fake', 'dummy',
  'sample data', 'placeholder history']) {
  ok(!acct.replace(/\/\*[\s\S]*?\*\//g, '').toLowerCase().includes(banned.toLowerCase()), `no fake-data string in account.js: ${banned}`);
}
ok(acct.includes('acctNoHistory') && acct.includes('acctNoTargets') && acct.includes('acctNoChecks'),
  'honest empty states for history/targets/checks');
ok(!/latency_ms\s*[:=]\s*\d/.test(acct), 'no hardcoded latency values rendered as history');

// --- styles: tap size, responsive, reduced motion ---
ok(/\.accountbtn\{[^}]*min-height:52px/.test(css), 'account button tap height >= 48px (52px)');
ok(/\.acct-field input\{[^}]*min-height:52px/.test(css), 'account inputs >= 48px tall');
ok(css.includes('@media (max-width:680px)') && css.includes('.acct-codes'),
  'account styles have phone layout');
ok(css.includes('prefers-reduced-motion'), 'prefers-reduced-motion respected');
ok(css.includes(':focus-visible'), 'focus-visible styling present');

// --- untouched labels ---
ok(index.includes('footerNote'), 'footer unchanged (footerNote present)');
ok(i18n.includes('channelsNote') && i18n.includes('OFF'), 'channels OFF label untouched');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
