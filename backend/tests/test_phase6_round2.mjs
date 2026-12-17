#!/usr/bin/env node
/**
 * FS AI NetMonitor — Phase 6 Round 2 tests (2026-12-11).
 * Notification channels + reports/exports + router lookup (6.3/6.7/6.9).
 * Local harness only: MemoryStore + injected fake transports.
 * $0, 0 D1 writes, 0 Worker invocations, 0 Neurons, no live sends,
 * no bot/account/token created.
 */
import { MemoryStore } from './memoryStore.mjs';
import { dispatch, ROUTE_COUNT } from '../src/router.mjs';
import { InMemoryRateLimiter } from '../src/ratelimit.mjs';
import {
  deliverToChannel, deliverAlert, encryptSecret, decryptSecret,
  encryptPushPayload, b64urlEncode, b64urlDecode, PUSH_PROMISE, TELEGRAM_FREE_STATUS,
} from '../src/delivery.mjs';
import { CHANNEL_REGISTRY } from '../src/notifications.mjs';
import { availabilityReport, ispReportCard, resultsToCsv, shareImageSvg, escapeHtml } from '../src/reports.mjs';
import { ROUTER_BRANDS, ROUTER_GROUPS, searchRouters, routerLookup, switchState, canBlockDevice } from '../src/routerLookup.mjs';
import { assertNoSecretsInDetails } from '../src/audit.mjs';
import { validatePushEndpoint } from '../src/delivery.mjs';
import { evaluateResult } from '../src/alertEngine.mjs';

let passed = 0; let failed = 0; const failures = [];
function assert(c, label, extra = '') {
  if (c) { passed += 1; console.log(`PASS  ${label}`); }
  else { failed += 1; failures.push(label); console.log(`FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
}
function eq(a, b, label) { assert(a === b, label, `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }

const ENC_KEY = Buffer.from(new Uint8Array(32).fill(7)).toString('base64');
function freshDeps(store, extra = {}) {
  return { store, rateLimiter: new InMemoryRateLimiter(), allowedOrigins: [], ...extra };
}
async function call(deps, method, pathname, { token = null, body = null, query = {} } = {}) {
  const h = { 'x-requested-with': 'FS-AI-NetMonitor' };
  if (token) h.authorization = `Bearer ${token}`;
  return dispatch(deps, { method, pathname, query, headers: h, body, ip: '203.0.113.11' });
}
async function setupUser(deps, email, orgName = 'Org Round2') {
  await call(deps, 'POST', '/api/v1/auth/register', { body: { email, password: 'correct horse battery', display_name: 'R2 User' } });
  let r = await call(deps, 'POST', '/api/v1/auth/login', { body: { email, password: 'correct horse battery' } });
  const token = r.body.token;
  r = await call(deps, 'POST', '/api/v1/organizations', { token, body: { name: orgName } });
  return { token, orgId: r.body.organization.id };
}
const alert = { id: 'alert_1', title: 'Target down: example', message: 'example failed 2 checks', severity: 'critical' };

// 1. Registry + picks
{
  eq(ROUTE_COUNT, 99, 'routes: 99 after Round 3 AI additions (94 after Round 2)');
  eq(CHANNEL_REGISTRY.browser_push.platform_scope, 'android', 'B-N5: push registry Android-scoped');
  assert(CHANNEL_REGISTRY.browser_push.promise.includes('UNMEASURED'), 'B-N5: promise labels iOS/Windows UNMEASURED');
  eq(CHANNEL_REGISTRY.email.sends, false, 'D-P6-5: email does not send');
  eq(PUSH_PROMISE.measured.ios, 'UNMEASURED', 'B-N5: iOS unmeasured');
  eq(TELEGRAM_FREE_STATUS.verdict, 'free for this use', 'Telegram: free-status verdict recorded');
  assert(TELEGRAM_FREE_STATUS.source.includes('core.telegram.org'), 'Telegram: official source recorded');
}

// 2. Secret encryption roundtrip
{
  const ct = await encryptSecret('123456:fake-owner-token', ENC_KEY);
  assert(!ct.includes('fake-owner-token'), 'crypto: ciphertext hides token');
  eq(await decryptSecret(ct, ENC_KEY), '123456:fake-owner-token', 'crypto: decrypt roundtrip');
  let threw = false;
  try { await decryptSecret(ct, Buffer.from(new Uint8Array(32).fill(9)).toString('base64')); } catch { threw = true; }
  assert(threw, 'crypto: wrong key fails');
}

// 3. Telegram channel create via API: encrypted only, never returned
{
  const store = new MemoryStore();
  const sent = [];
  const transport = { fetch: async (url, opts) => { sent.push({ url, opts }); return { status: 200 }; } };
  const deps = freshDeps(store, { encryptionKey: ENC_KEY, notificationTransport: transport });
  const { token, orgId } = await setupUser(deps, 'tg@example.com');
  let r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/notification-channels`, {
    token, body: { channel_type: 'telegram', name: 'TG', bot_token: '123456:fake-owner-token', config_json: { chat_id: 424242 } },
  });
  eq(r.status, 201, 'telegram: channel created with owner config');
  assert(!JSON.stringify(r.body).includes('fake-owner-token'), 'telegram: token never returned');
  assert(!JSON.stringify(r.body).includes('ciphertext'), 'telegram: ciphertext never returned');
  const rows = await store.list('notification_channels', { organization_id: orgId }, { limit: 10 });
  eq(rows.length, 1, 'telegram: one channel row');
  assert(rows[0].bot_token_ciphertext && !rows[0].bot_token_ciphertext.includes('fake-owner-token'), 'telegram: only ciphertext stored');
  assert(!JSON.stringify(rows[0].config_json).includes('fake-owner-token'), 'telegram: token not in config_json');
  const channelId = rows[0].id;
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/notification-channels/${channelId}/test`, { token, body: {} });
  eq(r.status, 200, 'telegram: test send via injected transport');
  eq(r.body.receipt.state, 'delivered', 'telegram: receipt delivered');
  eq(sent.length, 1, 'telegram: exactly one fake send');
  assert(sent[0].url.startsWith('https://api.telegram.org/bot123456:fake-owner-token/sendMessage'), 'telegram: sendMessage to owner bot');
  eq(JSON.parse(sent[0].opts.body).chat_id, 424242, 'telegram: owner chat_id used');
  // missing chat_id / missing key / email reserved
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/notification-channels`, {
    token, body: { channel_type: 'telegram', name: 'TG2', bot_token: 'x', config_json: {} },
  });
  eq(r.status, 400, 'telegram: chat_id required (opt-in)');
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/notification-channels`, {
    token, body: { channel_type: 'email', name: 'Mail', config_json: {} },
  });
  assert(r.status >= 400, 'email: reserved channel rejected (D-P6-5)');
  const depsNoKey = freshDeps(store, { notificationTransport: transport });
  r = await call(depsNoKey, 'POST', `/api/v1/organizations/${orgId}/notification-channels`, {
    token, body: { channel_type: 'telegram', name: 'TG3', bot_token: 'x', config_json: { chat_id: 1 } },
  });
  eq(r.status, 503, 'telegram: no encryption key -> 503, never plaintext');
}

// 4. Delivery retries capped at 3, honest failure, unavailable without transport
{
  const store = new MemoryStore();
  let calls = 0;
  const failing = { fetch: async () => { calls += 1; return { status: 500 }; } };
  const channel = {
    id: 'nch_t', organization_id: 'org1', channel_type: 'telegram', enabled: 1,
    config_json: JSON.stringify({ chat_id: 1 }),
    bot_token_ciphertext: await encryptSecret('tok', ENC_KEY),
  };
  const receipt = await deliverToChannel({ store, channel, alert, transport: failing, encryptionKey: ENC_KEY });
  eq(receipt.state, 'failed', 'delivery: honest failed state');
  eq(receipt.attempts, 3, 'delivery: retries capped at 3 attempts (D-P6-15)');
  eq(calls, 3, 'delivery: transport called exactly 3 times');
  const audits = await store.list('audit_logs', { organization_id: 'org1' }, { limit: 10 });
  assert(audits.some((a) => a.action === 'notification.delivery_failed'), 'delivery: failure audited');
  const noTransport = await deliverToChannel({ store, channel, alert, transport: null, encryptionKey: ENC_KEY });
  eq(noTransport.state, 'unavailable', 'delivery: no transport = honest unavailable, nothing sent');
  eq(noTransport.attempts, 1, 'delivery: unavailable does not burn retries');
  const inApp = await deliverToChannel({ store, channel: { id: 'nch_i', organization_id: 'org1', channel_type: 'in_app', enabled: 1, config_json: '{}' }, alert });
  eq(inApp.state, 'delivered', 'in-app: unconditional delivery');
  // 429 respected
  const limited = { fetch: async () => ({ status: 429 }) };
  const r429 = await deliverToChannel({ store, channel, alert, transport: limited, encryptionKey: ENC_KEY });
  assert(r429.error.includes('rate limit'), 'telegram: 429 reported honestly');
}

// 5. Browser push: subscription endpoint, VAPID send, payload decrypts, 410 gone
{
  const store = new MemoryStore();
  // UA keys (subscription) + VAPID keys, generated in-harness only
  const uaKeys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const uaPublic = new Uint8Array(await crypto.subtle.exportKey('raw', uaKeys.publicKey));
  const authSecret = crypto.getRandomValues(new Uint8Array(16));
  const subscription = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/fake-subscription',
    keys: { p256dh: b64urlEncode(uaPublic), auth: b64urlEncode(authSecret) },
  };
  const vapidKeys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const vapidPublic = new Uint8Array(await crypto.subtle.exportKey('raw', vapidKeys.publicKey));
  const vapid = {
    publicKey: b64urlEncode(vapidPublic),
    privateKeyJwk: await crypto.subtle.exportKey('jwk', vapidKeys.privateKey),
    subject: 'mailto:owner@example.com',
  };
  const sent = [];
  const transport = { fetch: async (url, opts) => { sent.push({ url, opts }); return { status: 201 }; } };
  const deps = freshDeps(store, { vapid, notificationTransport: transport });
  const { token, orgId } = await setupUser(deps, 'push@example.com');
  let r = await call(deps, 'GET', `/api/v1/organizations/${orgId}/push-config`, { token });
  eq(r.status, 200, 'push: config endpoint');
  eq(r.body.push_promise.scope, 'android', 'push: config labels Android scope');
  assert(r.body.push_promise.label.includes('UNMEASURED'), 'push: config label honest about iOS/Windows');
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/push-subscriptions`, { token, body: { subscription, platform: 'android' } });
  eq(r.status, 201, 'push: subscription created');
  const channelId = r.body.notification_channel.id;
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/notification-channels/${channelId}/test`, { token, body: {} });
  eq(r.body.receipt.state, 'delivered', 'push: test delivered via fake transport');
  eq(r.body.receipt.platform_scope, 'android', 'push: receipt Android-scoped');
  eq(sent.length, 1, 'push: one fake send');
  assert(sent[0].opts.headers.Authorization.startsWith('vapid t='), 'push: VAPID authorization present');
  eq(sent[0].opts.headers['Content-Encoding'], 'aes128gcm', 'push: aes128gcm encoding');
  // Decrypt payload as the UA would (RFC 8291) to prove real encryption
  const body = sent[0].opts.body;
  const salt = body.slice(0, 16);
  const idlen = body[20];
  const asPublic = body.slice(21, 21 + idlen);
  const ct = body.slice(21 + idlen);
  const asKey = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, uaKeys.privateKey, 256));
  const hkdf = async (ikm, saltB, info, len) => {
    const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: saltB, info }, k, len * 8));
  };
  const enc = new TextEncoder();
  const ikm = await hkdf(shared, authSecret, new Uint8Array([...enc.encode('WebPush: info\0'), ...uaPublic, ...asPublic]), 32);
  const cek = await hkdf(ikm, salt, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(ikm, salt, enc.encode('Content-Encoding: nonce\0'), 12);
  const cekKey = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const pt = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, cekKey, ct));
  const payload = JSON.parse(new TextDecoder().decode(pt.slice(0, -1)));
  assert(payload.title.includes('test'), 'push: payload decrypts to the notification');
  eq(payload.platform_scope, 'android', 'push: payload carries Android scope');
  // 410 subscription gone, no retry burn
  const gone = { fetch: async () => ({ status: 410 }) };
  const rows = await store.list('notification_channels', { organization_id: orgId }, { limit: 5 });
  const goneReceipt = await deliverToChannel({ store, channel: rows[0], alert, transport: gone, vapid });
  assert(goneReceipt.state === 'failed' && goneReceipt.error.includes('gone'), 'push: 410 reported as subscription gone');
  eq(goneReceipt.attempts, 1, 'push: gone subscription not retried');
  // delete subscription
  r = await call(deps, 'DELETE', `/api/v1/organizations/${orgId}/push-subscriptions/${channelId}`, { token });
  eq(r.status, 200, 'push: subscription deleted');
  // encryptPushPayload direct shape
  const encrypted = await encryptPushPayload(subscription, 'hello');
  assert(encrypted.length > 21 + 65, 'push: encrypted payload has header + ciphertext');
  assert(b64urlDecode(b64urlEncode(uaPublic)).length === 65, 'push: b64url roundtrip');
}

// 6. Alert -> delivery wiring (notify hook, dedup suppresses repeat)
{
  const store = new MemoryStore();
  await store.insert('notification_channels', {
    id: 'nch_a', organization_id: 'org1', channel_type: 'in_app', name: 'In-app',
    config_json: '{}', bot_token_ciphertext: null, enabled: 1, verified_at: null,
    created_by_user_id: null, created_at: 1, updated_at: 1,
  });
  const receipts = [];
  const notify = async (a) => { receipts.push(...await deliverAlert({ store, orgId: 'org1', alert: a })); };
  const mk = (i, state) => ({
    id: `res_${i}`, organization_id: 'org1', check_id: 'chk1', target_id: 'tgt1',
    execution_state: state, method: 'https', measured_at: 1000 + i, created_at: 1000 + i, value_json: '{}',
  });
  await store.insert('monitoring_results', mk(1, 'FAILED'));
  await evaluateResult({ store, orgId: 'org1', checkId: 'chk1', targetId: 'tgt1', result: mk(1, 'FAILED'), now: 2000, notify });
  const r2 = mk(2, 'FAILED');
  await store.insert('monitoring_results', r2);
  await evaluateResult({ store, orgId: 'org1', checkId: 'chk1', targetId: 'tgt1', result: r2, now: 3000, notify });
  assert(receipts.length >= 1 && receipts[0].state === 'delivered', 'wiring: new alert delivered to in-app channel');
  const before = receipts.length;
  const r3 = mk(3, 'FAILED');
  await store.insert('monitoring_results', r3);
  await evaluateResult({ store, orgId: 'org1', checkId: 'chk1', targetId: 'tgt1', result: r3, now: 4000, notify });
  eq(receipts.length, before, 'wiring: dedup/cooldown suppresses repeat delivery');
}

// 7. Reports + exports + share-image + XSS + tenant isolation
{
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const a = await setupUser(deps, 'rep-a@example.com', '<script>alert(1)</script>');
  const b = await setupUser(deps, 'rep-b@example.com', 'Org B');
  const mkRow = (orgId, i, state, latency) => ({
    id: `res_${orgId}_${i}`, organization_id: orgId, check_id: 'chk1', target_id: 'tgt1',
    execution_state: state, method: 'https', latency_ms: latency,
    measured_at: 10000 + i * 1000, created_at: 10000 + i * 1000, value_json: '{}',
  });
  for (let i = 0; i < 8; i++) await store.insert('monitoring_results', mkRow(a.orgId, i, 'SUCCESS', 100 + i * 10));
  for (let i = 8; i < 10; i++) await store.insert('monitoring_results', mkRow(a.orgId, i, 'FAILED', null));
  await store.insert('monitoring_results', mkRow(b.orgId, 0, 'FAILED', 9999));
  let r = await call(deps, 'GET', `/api/v1/organizations/${a.orgId}/reports/availability`, { token: a.token });
  eq(r.body.report.samples, 10, 'reports: availability samples tenant-only');
  eq(r.body.report.uptime_pct, 80, 'reports: uptime 80% computed');
  r = await call(deps, 'GET', `/api/v1/organizations/${a.orgId}/reports/performance`, { token: a.token });
  eq(r.body.report.median_latency_ms, 140, 'reports: median latency computed');
  r = await call(deps, 'GET', `/api/v1/organizations/${a.orgId}/reports/isp`, { token: a.token });
  eq(r.body.report.kind, 'isp_report_card', 'reports: ISP card kind');
  assert(r.body.report.verdict.includes('10 stored'), 'reports: ISP verdict from stored rows');
  r = await call(deps, 'GET', `/api/v1/organizations/${a.orgId}/reports/share-image`, { token: a.token });
  eq(r.status, 200, 'share-image: 200');
  assert(r.headers['Content-Type'].includes('image/svg+xml'), 'share-image: SVG content type');
  assert(!r.body.includes('<script>alert(1)</script>'), 'share-image: XSS escaped');
  assert(r.body.includes('&lt;script&gt;'), 'share-image: org name escaped, present');
  r = await call(deps, 'POST', `/api/v1/organizations/${a.orgId}/reports/export`, { token: a.token, body: { format: 'csv' } });
  assert(r.headers['Content-Type'].includes('text/csv'), 'export: CSV content type');
  assert(r.body.startsWith('id,check_id,'), 'export: CSV header');
  eq(r.body.trim().split('\r\n').length, 11, 'export: CSV 10 rows + header, tenant-only');
  r = await call(deps, 'POST', `/api/v1/organizations/${a.orgId}/reports/export`, { token: a.token, body: { format: 'pdf' } });
  eq(r.status, 400, 'export: PDF refused (D-P6-8)');
  r = await call(deps, 'POST', `/api/v1/organizations/${a.orgId}/reports/export`, { token: a.token, body: { format: 'json', saved_definition: { name: 'x' } } });
  eq(r.status, 400, 'export: saved definitions refused (D-P6-7)');
  r = await call(deps, 'POST', `/api/v1/organizations/${a.orgId}/reports/export`, { token: a.token, body: { format: 'json' } });
  eq(r.body.export.results.length, 10, 'export: JSON tenant-only');
  // cross-tenant read blocked
  r = await call(deps, 'GET', `/api/v1/organizations/${a.orgId}/reports/availability`, { token: b.token });
  eq(r.status, 404, 'reports: cross-tenant 404');
  // unit: CSV formula injection + empty honesty
  const csv = resultsToCsv([{ id: '=cmd', check_id: 'c', target_id: 't', execution_state: 'SUCCESS', method: 'https', latency_ms: 1, measured_at: 1 }]);
  assert(csv.includes("'=cmd"), 'export: formula injection neutralised');
  eq(availabilityReport([]).uptime_pct, null, 'reports: empty period invents no figure');
  assert(ispReportCard({}).verdict.includes('No stored'), 'reports: empty ISP card honest');
  assert(!shareImageSvg({ organization: '<img onerror=x>', samples: 0 }).includes('<img'), 'share-image: unit XSS escaped');
  eq(escapeHtml('<a>'), '&lt;a&gt;', 'escapeHtml works');
}

// 8. Router lookup: 44 + Other, groups, rules, protected, guest lock
{
  eq(ROUTER_BRANDS.length, 45, 'router: 44 brands + Other');
  eq(ROUTER_BRANDS.filter((x) => x.brand !== 'Other').length, 44, 'router: exactly 44 named brands');
  for (const g of ROUTER_GROUPS) assert(ROUTER_BRANDS.some((x) => x.group === g), `router: group ${g} populated`);
  assert(ROUTER_BRANDS.every((x) => x.brand === 'Other' || /^192\.168\.\d+\.1$/.test(x.gateway)), 'router: all gateways private 192.168.x.1');
  assert(searchRouters('tp').some((x) => x.brand === 'TP-Link'), 'router: search finds TP-Link');
  const tp = routerLookup('TP-Link');
  eq(tp.gateway, '192.168.0.1', 'router: TP-Link gateway from source table');
  eq(tp.login_url, 'http://192.168.0.1/', 'router: login by router own IP');
  eq(tp.rules.password_field, null, 'router: NO password field');
  eq(tp.rules.nothing_saved_or_sent, true, 'router: nothing saved/sent');
  assert(tp.forgot_password_help.some((h) => h.includes('10 seconds')), 'router: 10s reset help present');
  assert(tp.forgot_password_help.some((h) => h.includes('wipes ALL')), 'router: full-wipe warning present');
  assert(tp.forgot_password_help.some((h) => h.includes('cannot recover')), 'router: cannot-recover stated');
  eq(routerLookup('NoSuchBrand').brand, 'Other', 'router: unknown brand falls to Other');
  const guest = switchState({ isOwner: false });
  assert(guest.every((s) => s.locked && s.label === 'Owner login required'), 'router: guest switches locked with label');
  assert(switchState({ isOwner: true }).every((s) => !s.locked), 'router: owner switches unlocked');
  eq(canBlockDevice({ isGateway: true }).allowed, false, 'router: gateway can never be blocked');
  eq(canBlockDevice({ deviceIp: '192.168.0.5', ownDeviceIp: '192.168.0.5' }).allowed, false, 'router: own device can never be blocked');
  eq(canBlockDevice({ deviceIp: '192.168.0.9', gatewayIp: '192.168.0.1', ownDeviceIp: '192.168.0.5' }).allowed, true, 'router: other device blockable');
  // via API
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const { token, orgId } = await setupUser(deps, 'router@example.com');
  let r = await call(deps, 'GET', '/api/v1/router-lookup', { token, query: { brand: 'MikroTik' } });
  eq(r.status, 200, 'router API: lookup 200');
  eq(r.body.router.gateway, '192.168.88.1', 'router API: MikroTik gateway');
  assert(!('password' in r.body.router), 'router API: no password field in response');
  r = await call(deps, 'GET', '/api/v1/router-lookup', { token, query: { q: 'huawei' } });
  assert(r.body.brands.some((x) => x.brand === 'Huawei'), 'router API: search works');
  r = await call(deps, 'GET', '/api/v1/router-lookup', {});
  eq(r.status, 401, 'router API: auth required');
}

// 9. Low residuals: audit bearer pattern
{
  let threw = false;
  try { assertNoSecretsInDetails({ nested: { deep: { bearer: 'x' } } }); } catch { threw = true; }
  assert(threw, 'audit: bearer key refused in details (Round 1 Low residual)');
  assert(assertNoSecretsInDetails({ channel_type: 'telegram', attempts: 3 }), 'audit: legitimate delivery details pass');
}

// 10. Audit fixes: M-1 endpoint SSRF, M-2 retry semantics, Lows
{
  for (const bad of ['https://127.0.0.1/push', 'https://169.254.169.254/latest', 'https://[::1]/push',
    'https://localhost/push', 'https://metadata.google.internal/push', 'http://fcm.googleapis.com/push',
    'https://user:pass@fcm.googleapis.com/push', 'https://10.0.0.5/push', 'https://host.internal/push']) {
    assert(validatePushEndpoint(bad) !== null, `M-1: push endpoint refused ${bad}`);
  }
  eq(validatePushEndpoint('https://fcm.googleapis.com/fcm/send/abc'), null, 'M-1: real push endpoint allowed');
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const { token, orgId } = await setupUser(deps, 'ssrf@example.com');
  let r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/push-subscriptions`, {
    token, body: { subscription: { endpoint: 'https://169.254.169.254/latest/meta-data', keys: { p256dh: 'x', auth: 'y' } } },
  });
  eq(r.status, 400, 'M-1: metadata endpoint refused on subscription create');
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/notification-channels`, {
    token, body: { channel_type: 'browser_push', name: 'evil', config_json: { subscription: { endpoint: 'https://127.0.0.1/admin', keys: { p256dh: 'x', auth: 'y' } } } },
  });
  eq(r.status, 400, 'M-1: generic channel create cannot bypass endpoint guard');
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/push-subscriptions`, {
    token, body: { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'x', auth: 'y' } }, platform: 'ios' },
  });
  eq(r.status, 400, 'Low: platform ios claim refused (B-N5 Android-scoped)');
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/push-subscriptions`, {
    token, body: { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: Buffer.from([4, ...new Array(64).fill(0x53)]).toString('base64url'), auth: Buffer.from(new Array(16).fill(0x41)).toString('base64url') } } },
  });
  eq(r.status, 201, 'push: valid subscription still created');
  assert(!JSON.stringify(r.body).includes('BFNTU1NT'), 'Low: subscription keys redacted in response');
  r = await call(deps, 'GET', `/api/v1/organizations/${orgId}/notification-channels`, { token });
  assert(!JSON.stringify(r.body).includes('BFNTU1NT') && !JSON.stringify(r.body).includes('QUFBQUFB'), 'Low: subscription keys redacted org-wide in list');
  // M-2: 429 / 4xx not retried; 5xx retried with backoff
  const channel = {
    id: 'nch_m2', organization_id: orgId, channel_type: 'telegram', enabled: 1,
    config_json: JSON.stringify({ chat_id: 1 }), bot_token_ciphertext: await encryptSecret('tok', ENC_KEY),
  };
  let calls429 = 0;
  const r429 = await deliverToChannel({ store, channel, alert, transport: { fetch: async () => { calls429 += 1; return { status: 429 }; } }, encryptionKey: ENC_KEY, sleepImpl: async () => {} });
  eq(calls429, 1, 'M-2: 429 not retried');
  eq(r429.attempts, 1, 'M-2: 429 single attempt');
  let calls400 = 0;
  await deliverToChannel({ store, channel, alert, transport: { fetch: async () => { calls400 += 1; return { status: 400 }; } }, encryptionKey: ENC_KEY, sleepImpl: async () => {} });
  eq(calls400, 1, 'M-2: non-retryable 400 not retried');
  const sleeps = [];
  let calls500 = 0;
  const r500 = await deliverToChannel({ store, channel, alert, transport: { fetch: async () => { calls500 += 1; return { status: 500 }; } }, encryptionKey: ENC_KEY, sleepImpl: async (ms) => { sleeps.push(ms); } });
  eq(calls500, 3, 'M-2: 5xx retried to cap 3');
  eq(sleeps.length, 2, 'M-2: backoff between retries');
  assert(sleeps[1] > sleeps[0], 'M-2: backoff grows');
  // token never leaks via transport error
  const leaky = { fetch: async (url) => { throw new Error(`failed ${url}`); } };
  const rLeak = await deliverToChannel({ store, channel: { ...channel, bot_token_ciphertext: await encryptSecret('SECRETTOKEN', ENC_KEY) }, alert, transport: leaky, encryptionKey: ENC_KEY, sleepImpl: async () => {} });
  assert(!rLeak.error.includes('SECRETTOKEN'), 'Info: bot token redacted from transport error');
  const audits = await store.list('audit_logs', { organization_id: orgId }, { limit: 50 });
  assert(!JSON.stringify(audits).includes('SECRETTOKEN'), 'Info: bot token absent from audit rows');
  // CSV leading-space formula + export validation + share CSP
  const { resultsToCsv: toCsv } = await import('../src/reports.mjs');
  assert(toCsv([{ id: ' =cmd', check_id: 'c', target_id: 't', execution_state: 'SUCCESS', method: 'https', latency_ms: 1, measured_at: 1 }]).includes("' =cmd"), 'Low: leading-space formula neutralised');
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/reports/export`, { token, body: { format: 'json', kind: 'bogus' } });
  eq(r.status, 400, 'Low: export kind validated');
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/reports/export`, { token, body: { format: 'json', from: 2000, to: 1000 } });
  eq(r.status, 400, 'Low: export period from<=to validated');
  r = await call(deps, 'GET', `/api/v1/organizations/${orgId}/reports/share-image`, { token });
  assert((r.headers['Content-Security-Policy'] || '').includes("default-src 'none'"), 'Info: share-image CSP sandbox header');
  r = await call(deps, 'GET', `/api/v1/organizations/${orgId}/reports/availability`, { token });
  assert('truncation_note' in r.body.report, 'Low: truncation note field present');
}

// 11. Re-audit fixes: allowlist endpoints, key shape, truncation everywhere
{
  for (const bad of ['https://localhost./push', 'https://host.internal./push', 'https://metadata.google.internal./push',
    'https://instance-data./push', 'https://evil.example.com/push', 'https://127.0.0.1.nip.io/push',
    'https://fcm.googleapis.com:2379/push', 'https://fcm.googleapis.com.evil.com/push',
    `https://fcm.googleapis.com/${'a'.repeat(3000)}`]) {
    assert(validatePushEndpoint(bad) !== null, `M-1r: endpoint refused ${bad.slice(0, 60)}`);
  }
  eq(validatePushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc'), null, 'M-1r: Mozilla push host allowed');
  eq(validatePushEndpoint('https://abc.notify.windows.com/w/?token=x'), null, 'M-1r: WNS suffix allowed');
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const { token, orgId } = await setupUser(deps, 'reaudit@example.com');
  const goodKeys = { p256dh: Buffer.from([4, ...new Array(64).fill(1)]).toString('base64url'), auth: Buffer.from(new Array(16).fill(2)).toString('base64url') };
  let r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/push-subscriptions`, {
    token, body: { subscription: { endpoint: 'https://localhost./admin', keys: goodKeys } },
  });
  eq(r.status, 400, 'M-1r: trailing-dot localhost refused on create');
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/push-subscriptions`, {
    token, body: { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 12345, auth: 'x' } } },
  });
  eq(r.status, 400, 'M-1r: numeric/short keys refused');
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/reports/export`, { token, body: { format: 'json', from: 'not-a-date' } });
  eq(r.status, 400, 'L-6r: invalid from refused, not silently null');
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/reports/export`, { token, body: { format: 'json', bogus_field: 1 } });
  eq(r.status, 400, 'L-6r: unknown export field refused');
  // truncation disclosure on incidents + ISP with 501 rows
  for (let i = 0; i < 501; i++) {
    await store.insert('monitoring_results', {
      id: `res_t_${i}`, organization_id: orgId, check_id: 'c', target_id: 't',
      execution_state: 'SUCCESS', method: 'https', latency_ms: 10, measured_at: i, created_at: i, value_json: '{}',
    });
  }
  r = await call(deps, 'GET', `/api/v1/organizations/${orgId}/reports/isp`, { token });
  assert(r.body.report.truncation_note?.includes('500'), 'L-3r: ISP card discloses truncation');
  assert(r.body.report.note.includes('PARTIAL'), 'L-6r: ISP card discloses PARTIAL-as-up');
  r = await call(deps, 'GET', `/api/v1/organizations/${orgId}/reports/incidents`, { token });
  assert('truncation_note' in r.body.report, 'L-3r: incidents report carries truncation_note');
}

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total.`);
if (failed) { console.log('Failures:', failures.join(' | ')); process.exit(1); }
