/**
 * Phase 8 deploy attempt 3 — audit 58 M-2 regression (2026-12-17):
 * health/version truthful. With d1Connected injected (production entry
 * binds env.DB) health reports d1 'connected' and version '1.0.0';
 * without it, 'not-connected' (harness honesty preserved). No stale
 * Phase-4 version string anywhere in either response.
 */
import { MemoryStore } from './memoryStore.mjs';
import { dispatch } from '../src/router.mjs';
import { InMemoryRateLimiter } from '../src/ratelimit.mjs';
import { defaultQuotaConfig } from '../src/quota.mjs';

let passed = 0; let failed = 0;
function ok(cond, name) {
  if (cond) { passed += 1; console.log(`PASS  ${name}`); }
  else { failed += 1; console.log(`FAIL  ${name}`); }
}
const base = { store: new MemoryStore(), rateLimiter: new InMemoryRateLimiter(),
  quotaConfig: defaultQuotaConfig(), encryptionKeyAvailable: true, allowedOrigins: [] };
const call = (deps, pathname) => dispatch(deps, {
  method: 'GET', pathname, query: {}, body: null, ip: '203.0.113.1', headers: {},
});

const prod = await call({ ...base, d1Connected: true }, '/api/v1/system/health');
ok(prod.status === 200, `health 200 (${prod.status})`);
ok(prod.body.components.d1 === 'connected', `d1 connected when bound (${prod.body.components.d1})`);
ok(prod.body.version === '1.0.0', `version 1.0.0 (${prod.body.version})`);
ok(prod.body.components.encryption_key === 'ok', 'encryption_key ok');

const harness = await call({ ...base }, '/api/v1/system/health');
ok(harness.body.components.d1 === 'not-connected', 'd1 not-connected without binding (honest)');
ok(harness.body.version === '1.0.0', 'version 1.0.0 in harness too');

const ver = await call({ ...base, d1Connected: true }, '/api/v1/system/version');
ok(ver.body.version === '1.0.0' && ver.body.api === 'v1', 'version endpoint 1.0.0/v1');
ok(!JSON.stringify([prod.body, ver.body]).includes('phase4'), 'no stale phase4 string');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
