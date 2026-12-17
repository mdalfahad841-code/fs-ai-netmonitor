/**
 * Phase 8 Round 1 regressions (2026-12-16): privacy ruling implementation.
 * Owner-ruled: D-P8-3 audit retention 180 days (08:36 Dhaka), D-P8-4 IP
 * null at collection except auth/security + null those at 30 days (08:37),
 * D-P8-1 controller "FS AI" / Bangladesh (08:37), D-P8-2 lawful-basis +
 * processors adopted (08:38). Harness only — 0 D1 writes, 0 invocations,
 * 0 Neurons, no live call.
 */
import { MemoryStore } from './memoryStore.mjs';
import { RETENTION } from '../src/constants.mjs';
import { buildAuditRow, ipRetainedForAction, IP_RETAINED_ACTIONS, AUDIT_ACTIONS } from '../src/audit.mjs';
import { auditRetentionSweep, retentionSweep, RETENTION_WINDOWS, isPastRetention } from '../src/retention.mjs';
import { PRIVACY_DISCLOSURE, PRIVACY_CONTROLLER, LAWFUL_BASIS, PROCESSORS } from '../src/privacy.mjs';
import { D1Store } from '../src/d1Store.mjs';
import { getMyPreferences } from '../src/handlers.mjs';
import { ROUTES } from '../src/router.mjs';

let passed = 0; let failed = 0;
function eq(actual, expected, name) {
  if (actual === expected) { passed += 1; console.log(`PASS  ${name}`); }
  else { failed += 1; console.log(`FAIL  ${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); }
}
function ok(cond, name) { eq(Boolean(cond), true, name); }

const NOW = 1765850000000;
const DAY = 86400000;
const IP = '203.0.113.7';

// --- Ruled figures in code ---
eq(RETENTION.AUDIT_LOGS_DAYS, 180, 'D-P8-3: AUDIT_LOGS_DAYS = 180');
eq(RETENTION.AUDIT_IP_DAYS, 30, 'D-P8-4: AUDIT_IP_DAYS = 30');
eq(RETENTION_WINDOWS.audit_logs, 180, 'D-P8-3: retention window audit_logs = 180');
eq(isPastRetention('audit_logs', 181 * DAY), true, 'D-P8-3: 181d audit row past retention');
eq(isPastRetention('audit_logs', 179 * DAY), false, 'D-P8-3: 179d audit row inside retention');

// --- IP null at collection except auth/security (choke point) ---
for (const action of ['auth.login', 'auth.login_failed', 'auth.register', 'security.ssrf_blocked', 'agent.enroll_failed']) {
  eq(buildAuditRow({ actorType: 'user', action, ipAddress: IP }).ip_address, IP,
    `D-P8-4: ${action} retains IP at collection`);
}
for (const action of ['target.create', 'check.run', 'organization.update', 'ai.explanation_created', 'alert.fired', 'retention.audit_swept']) {
  eq(buildAuditRow({ actorType: 'user', action, ipAddress: IP }).ip_address, null,
    `D-P8-4: ${action} IP nulled at collection even when caller passes one`);
}
ok(IP_RETAINED_ACTIONS.every((a) => AUDIT_ACTIONS.includes(a)),
  'D-P8-4: every IP-retained action is a real audit action');
eq(ipRetainedForAction('auth.password_change'), true, 'D-P8-4: password change is auth/security');
eq(ipRetainedForAction('user.preferences_update'), false, 'D-P8-4: preferences update is not');

// --- Sweeper: 180d delete, 30d IP null, P-11 notice + verification ---
{
  const s = new MemoryStore();
  const seed = async (id, action, ageDays, ip) => s.insert('audit_logs', {
    id, organization_id: 'org_1', user_id: 'usr_1', agent_id: null, actor_type: 'user',
    action, resource_type: 'x', resource_id: 'r1', details_json: '{}',
    ip_address: ip, created_at: NOW - ageDays * DAY,
  });
  await seed('aud_old', 'auth.login', 181, IP); // past 180 -> deleted
  await seed('aud_edge', 'auth.login', 179, IP); // inside 180, IP past 30 -> IP nulled, row kept
  await seed('aud_ip_old', 'auth.login_failed', 31, IP); // IP nulled
  await seed('aud_ip_fresh', 'auth.login', 29, IP); // IP kept
  await seed('aud_legacy', 'target.create', 40, IP); // legacy non-auth IP past 30 -> nulled
  await seed('aud_fresh', 'target.create', 1, null); // untouched

  const out = await auditRetentionSweep({ store: s, now: NOW });
  eq(out.deleted, 1, 'sweeper: only the 181d row deleted');
  eq(out.ipsNulled, 3, 'sweeper: IPs nulled at 30d (179d, 31d, legacy 40d)');
  eq(out.noticeWritten, true, 'P-11: notice audit row written (never silent)');
  eq(out.remainingPastWindow, 0, 'P-11: verification — none past 180d remain');
  eq(out.remainingIpPastWindow, 0, 'P-11: verification — no IP past 30d remains');
  eq(out.truncated, false, 'sweeper: not truncated');
  eq(await s.get('audit_logs', 'aud_old'), null, 'sweeper: 181d row gone');
  const edge = await s.get('audit_logs', 'aud_edge');
  ok(edge && edge.ip_address === null, 'sweeper: 179d row kept, IP nulled');
  eq((await s.get('audit_logs', 'aud_ip_fresh')).ip_address, IP, 'sweeper: 29d auth IP kept');
  const notices = (await s.list('audit_logs', { action: 'retention.audit_swept' }, { limit: 10 }));
  eq(notices.length, 1, 'P-11: exactly one notice row');
  const d = JSON.parse(notices[0].details_json);
  eq(d.audit_logs_deleted, 1, 'P-11: notice records deleted count');
  eq(d.ips_nulled, 3, 'P-11: notice records IP-null count');
  eq(d.audit_retention_days, 180, 'P-11: notice records 180d figure');
  eq(d.ip_retention_days, 30, 'P-11: notice records 30d figure');
  eq(notices[0].ip_address, null, 'P-11: notice row itself carries no IP');

  // Idempotent: second sweep changes nothing, writes no second notice.
  const again = await auditRetentionSweep({ store: s, now: NOW });
  eq(again.deleted, 0, 'sweeper: re-run deletes nothing');
  eq(again.ipsNulled, 0, 'sweeper: re-run nulls nothing');
  eq(again.noticeWritten, false, 'sweeper: re-run writes no notice');
}

// --- Sweeper paging reaches oldest rows (list is newest-first) ---
{
  const s = new MemoryStore();
  for (let i = 0; i < 5; i += 1) {
    await s.insert('audit_logs', {
      id: `aud_new_${i}`, organization_id: null, user_id: null, agent_id: null,
      actor_type: 'system', action: 'check.run', resource_type: 'x', resource_id: 'r',
      details_json: '{}', ip_address: null, created_at: NOW - i * DAY,
    });
  }
  await s.insert('audit_logs', {
    id: 'aud_ancient', organization_id: null, user_id: null, agent_id: null,
    actor_type: 'system', action: 'auth.login', resource_type: 'x', resource_id: 'r',
    details_json: '{}', ip_address: IP, created_at: NOW - 400 * DAY,
  });
  const out = await auditRetentionSweep({ store: s, now: NOW, limit: 2 });
  eq(out.deleted, 1, 'sweeper paging: oldest row reached and deleted at page size 2');
  eq(await s.get('audit_logs', 'aud_ancient'), null, 'sweeper paging: ancient row gone');
}

// --- Disclosure: controller, figures, basis, processors, no false claim ---
eq(PRIVACY_CONTROLLER.name, 'FS AI', 'D-P8-1: controller is "FS AI"');
eq(PRIVACY_CONTROLLER.jurisdiction, 'Bangladesh', 'D-P8-1: jurisdiction Bangladesh');
eq(PRIVACY_DISCLOSURE.audit_logs_days, 180, 'disclosure: audit 180d from RETENTION');
eq(PRIVACY_DISCLOSURE.ip_days, 30, 'disclosure: IP 30d from RETENTION');
ok(PRIVACY_DISCLOSURE.en.includes('FS AI') && PRIVACY_DISCLOSURE.en.includes('180 days')
  && PRIVACY_DISCLOSURE.en.includes('30 days'), 'disclosure EN: controller + figures filled');
ok(PRIVACY_DISCLOSURE.bn.includes('FS AI') && PRIVACY_DISCLOSURE.bn.includes('180')
  && PRIVACY_DISCLOSURE.bn.includes('বাংলাদেশ'), 'disclosure BN: controller + figures + jurisdiction');
eq(PRIVACY_DISCLOSURE.backup_encryption_claimed, false,
  'disclosure: no backup-encryption claim (not built/rehearsed live)');
ok(!/backups are encrypted/i.test(PRIVACY_DISCLOSURE.en), 'disclosure EN: no encrypted-backup sentence');
eq(LAWFUL_BASIS.length, 4, 'D-P8-2: lawful-basis table has 4 purposes');
ok(LAWFUL_BASIS.some((r) => /Legitimate interests/.test(r.basis)), 'D-P8-2: audit logs = legitimate interests');
ok(LAWFUL_BASIS.some((r) => /Consent/.test(r.basis)), 'D-P8-2: notifications = consent');
ok(PROCESSORS.some((p) => p.name.includes('Cloudflare')), 'D-P8-2: Cloudflare listed as processor');
ok(PROCESSORS.some((p) => p.name === 'Telegram'), 'D-P8-2: Telegram listed (only if connected)');

// --- Audit 51 fixes (2026-12-16): H-1 / M-1 / L-2 / L-3 regressions ---

// D1-shaped store: list caps every page at 500 (boundedLimit) and orders
// newest-first with the id tie-break (d1Store.mjs). MemoryStore alone
// diverges on both, which is exactly how H-1 hid from the harness.
class D1ShapedStore extends MemoryStore {
  async list(table, filter = {}, { limit = 50, offset = 0 } = {}) {
    const capped = Math.min(500, Math.max(1, Math.floor(Number(limit)) || 50));
    return this.rows(table)
      .filter((r) => Object.entries(filter).every(([k, v]) => r[k] === v))
      .sort((a, b) => ((b.created_at ?? 0) - (a.created_at ?? 0))
        || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
      .slice(offset, offset + capped)
      .map((r) => ({ ...r }));
  }
}

// H-1: default limit on a D1-shaped store with >500 fresh rows ahead of
// past-window rows — deletion, IP-nulling and verification must all be
// truthful (the auditor's probe returned all-zero/false before the fix).
{
  const s = new D1ShapedStore();
  const seed = async (id, action, ageDays, ip) => s.insert('audit_logs', {
    id, organization_id: 'org_1', user_id: 'usr_1', agent_id: null, actor_type: 'user',
    action, resource_type: 'x', resource_id: 'r1', details_json: '{}',
    ip_address: ip, created_at: NOW - ageDays * DAY,
  });
  for (let i = 0; i < 600; i += 1) await seed(`aud_fresh_${i}`, 'check.run', 1, null);
  await seed('aud_ip_40d', 'auth.login', 40, IP); // IP past 30d -> nulled
  await seed('aud_400d', 'auth.login', 400, IP); // past 180d -> deleted

  const out = await auditRetentionSweep({ store: s, now: NOW }); // default limit
  eq(out.pageSize, 500, 'H-1: effective page size min(limit,500) at default limit');
  eq(out.scanned, 602, 'H-1: default sweep scans past the newest 500 on D1-shaped store');
  eq(out.deleted, 1, 'H-1: 400d row behind 600 fresh rows deleted');
  eq(out.ipsNulled, 1, 'H-1: 40d auth IP behind 600 fresh rows nulled');
  eq(out.truncated, false, 'H-1: truncated honestly false (all rows scanned)');
  eq(out.verificationTruncated, false, 'H-1: verification scan not truncated');
  eq(out.remainingPastWindow, 0, 'H-1: verification truthful — none past 180d remain');
  eq(out.remainingIpPastWindow, 0, 'H-1: verification truthful — no IP past 30d remains');
  eq(await s.get('audit_logs', 'aud_400d'), null, 'H-1: 400d row gone');
  eq((await s.get('audit_logs', 'aud_ip_40d')).ip_address, null, 'H-1: 40d IP actually nulled in store');
  eq((await s.list('audit_logs', { action: 'retention.audit_swept' }, { limit: 10 })).length, 1,
    'H-1/P-11: exactly one notice row');
  const again = await auditRetentionSweep({ store: s, now: NOW });
  eq(again.deleted + again.ipsNulled, 0, 'H-1: re-run on D1-shaped store is idempotent');
  eq(again.noticeWritten, false, 'H-1: re-run writes no second notice');
}

// H-1 truncated honesty at the 100-page cap (small page size): beyond the
// cap truncated is true; ending exactly at the cap it is false (probe).
{
  const mk = async (n) => {
    const s = new D1ShapedStore();
    for (let i = 0; i < n; i += 1) {
      await s.insert('audit_logs', {
        id: `aud_t_${i}`, organization_id: null, user_id: null, agent_id: null,
        actor_type: 'system', action: 'check.run', resource_type: 'x', resource_id: 'r',
        details_json: '{}', ip_address: null, created_at: NOW - i * 1000,
      });
    }
    return s;
  };
  const over = await auditRetentionSweep({ store: await mk(250), now: NOW, limit: 2 });
  eq(over.scanned, 200, 'H-1: page cap scans 100 pages x page size');
  eq(over.truncated, true, 'H-1: truncated true when rows remain past the page cap');
  const exact = await auditRetentionSweep({ store: await mk(200), now: NOW, limit: 2 });
  eq(exact.truncated, false, 'H-1: truncated false when table ends exactly at the page cap');
}

// L-3: limit guard — non-positive / non-finite limit is rejected, not a
// silent empty sweep reporting truncated.
for (const bad of [0, -5, NaN]) {
  let threw = false;
  try { await auditRetentionSweep({ store: new D1ShapedStore(), now: NOW, limit: bad }); } catch { threw = true; }
  eq(threw, true, `L-3: auditRetentionSweep limit=${bad} rejected`);
}

// L-3: D1 list ordering carries the id tie-break (stable offset paging
// under equal timestamps; no schema change — id is the primary key).
{
  const seen = [];
  const fakeDb = {
    prepare(sql) {
      const stmt = {
        sql, params: [],
        bind(...params) { this.params = params; seen.push({ sql, params }); return this; },
        async first() { return { id: 'row_1' }; },
        async all() { return { results: [] }; },
        async run() { return { meta: { rows_written: 1 } }; },
      };
      return stmt;
    },
  };
  const d1 = new D1Store(fakeDb);
  await d1.list('audit_logs', {}, { limit: 1000, offset: 0 });
  ok(seen[seen.length - 1].sql.includes('ORDER BY created_at DESC, id DESC'),
    'L-3: D1Store.list orders created_at DESC, id DESC');
  eq(seen[seen.length - 1].params[0], 500, 'H-1: D1Store.list still caps page at 500 (the cap the sweeper mirrors)');
  await d1.listAuditLogs('org_1', {});
  ok(seen[seen.length - 1].sql.includes('ORDER BY created_at DESC, id DESC'),
    'L-3: listAuditLogs orders created_at DESC, id DESC');
}

// H-1 pattern in retentionSweep: truncated must be honest on a D1-shaped
// store at the default limit (500-cap), not compare against raw 1000.
{
  const s = new D1ShapedStore();
  for (let i = 0; i < 600; i += 1) {
    await s.insert('monitoring_results', {
      id: `res_${i}`, organization_id: 'org_1', check_id: 'chk_1', granularity: 'raw',
      measured_at: NOW - DAY, created_at: NOW - DAY,
    });
  }
  const out = await retentionSweep({ store: s, now: NOW });
  eq(out.scanned, 500, 'H-1 pattern: retentionSweep scans one D1-capped page at default limit');
  eq(out.truncated, true, 'H-1 pattern: retentionSweep truncated honestly true on D1-shaped store');
  eq(out.deleted, 0, 'H-1 pattern: fresh results not deleted');
}

// L-2: lawful-basis figures come from RETENTION, not literals.
{
  const security = LAWFUL_BASIS.find((r) => r.purpose === 'Security audit logs');
  ok(security.basis.includes(`nulled at ${RETENTION.AUDIT_IP_DAYS} days`),
    'L-2: lawful basis IP figure from RETENTION.AUDIT_IP_DAYS');
  ok(security.basis.includes(`deleted at ${RETENTION.AUDIT_LOGS_DAYS} days`),
    'L-2: lawful basis audit figure from RETENTION.AUDIT_LOGS_DAYS');
}

// M-1: disclosure wired into the existing Settings surface —
// GET /users/me/preferences returns privacy_disclosure (no new route).
{
  const route = ROUTES.find((r) => r.method === 'GET' && r.path === '/api/v1/users/me/preferences');
  ok(route && route.handler === getMyPreferences, 'M-1: Settings preferences route is the wired handler');
  const res = await getMyPreferences({ store: new MemoryStore(), user: { id: 'usr_1' } });
  eq(res.status, 200, 'M-1: preferences handler returns 200');
  ok(res.body.preferences && typeof res.body.preferences === 'object', 'M-1: preferences still returned');
  eq(res.body.privacy_disclosure, PRIVACY_DISCLOSURE, 'M-1: privacy_disclosure is the privacy.mjs disclosure');
  eq(res.body.privacy_disclosure.controller, 'FS AI', 'M-1: disclosure controller served in Settings surface');
  ok(res.body.privacy_disclosure.en.includes('180 days') && res.body.privacy_disclosure.bn.includes('180'),
    'M-1: EN+BN disclosure text served with ruled figures');
  eq(res.body.privacy_disclosure.backup_encryption_claimed, false,
    'M-1: served disclosure still makes no backup-encryption claim');
}

console.log(`\nphase8-round1: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
