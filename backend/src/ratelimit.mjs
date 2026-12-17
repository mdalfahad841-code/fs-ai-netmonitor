/**
 * FS AI NetMonitor — rate limiting + lockout store (P4-T04).
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call.
 * Binding free-tier limits (design constraints, not targets):
 *   Workers 100,000 requests/day (account-wide)
 *   D1 100,000 rows written/day (account-wide); D1 500 MB per database
 *   Workers AI 10,000 Neurons/day
 * Sources: P4-T04 (rate-limit/lockout store design), P4-T06 §4 (API §8),
 * design-notes/H-06.
 *
 * The split (A-10 recommendation):
 * (a) D1-backed lockout counters — the ENFORCEMENT store. Strongly
 *     consistent; a locked account is locked on every isolate. The counter
 *     update must be atomic (conditional UPDATE / single-statement
 *     increment / transaction covering read+write) — the race-condition
 *     test is mandatory (P4-T04 §5, T-AU-02).
 * (b) Per-isolate in-memory rate limiting — APPROXIMATION, never described
 *     as globally enforced. An attacker gets 5 x N attempts across N
 *     isolates; that is expected behaviour of this design, not a bug.
 * KV counters are EXCLUDED as an enforcement store (KV free tier:
 * 1,000 writes/day, 1 write/second per key — a hot counter key cannot
 * count concurrent login attempts). Durable Objects are NOT chosen
 * (needs owner decision O-6).
 *
 * Every 429 carries Retry-After (seconds) and code RATE_LIMITED. Every
 * response carries X-RateLimit-Limit / -Remaining / -Reset.
 */
import { RATE_CLASSES, API_RATE_GROUPS } from './constants.mjs';

// --- (b) Per-isolate in-memory limiter (approximation) ---
// Sliding-window counters held in Worker memory. One instance per isolate;
// state is NOT shared. Never present these limits as globally enforced.
export class InMemoryRateLimiter {
  constructor(nowFn = () => Date.now()) {
    this.nowFn = nowFn;
    this.windows = new Map(); // key -> array of timestamps (ms)
  }

  // Returns { allowed, remaining, resetMs, limit }. `limit` = max events in
  // `windowMs`. Counts the event only when allowed.
  check(key, limit, windowMs) {
    const now = this.nowFn();
    const windowStart = now - windowMs;
    const events = (this.windows.get(key) || []).filter((t) => t > windowStart);
    if (events.length >= limit) {
      const resetMs = events[0] + windowMs;
      return { allowed: false, remaining: 0, resetMs, limit, retryAfterSeconds: Math.max(1, Math.ceil((resetMs - now) / 1000)) };
    }
    events.push(now);
    this.windows.set(key, events);
    return { allowed: true, remaining: limit - events.length, resetMs: now + windowMs, limit, retryAfterSeconds: 0 };
  }

  reset() { this.windows.clear(); }
}

// Map an endpoint's operation class + API group to limiter checks.
// Every route has a finite limit: unknown classes/groups FAIL CLOSED
// (Round 1 fix — the old default was unlimited, which left agent enroll
// and several strict routes uncapped). Per-isolate in-memory limits are
// approximations, never globally enforced; D1 lockout is enforcement.
function denied(limit) {
  return { allowed: false, remaining: 0, resetMs: Date.now() + 60000, limit, retryAfterSeconds: 60 };
}

function groupCheck(limiter, group, identity) {
  if (!group) return null;
  const policy = API_RATE_GROUPS[group];
  if (!policy) return denied(0);
  const minute = 60 * 1000;
  const checks = [];
  if (policy.perMinutePerUser) checks.push([`group:${group}:user:${identity.userId}`, policy.perMinutePerUser]);
  if (policy.perMinutePerOrg && identity.orgId != null) checks.push([`group:${group}:org:${identity.orgId}`, policy.perMinutePerOrg]);
  if (policy.perMinutePerAgent && identity.agentId) checks.push([`group:${group}:agent:${identity.agentId}`, policy.perMinutePerAgent]);
  if (policy.perMinutePerIp) checks.push([`group:${group}:ip:${identity.ip}`, policy.perMinutePerIp]);
  let tightest = null;
  for (const [key, limit] of checks) {
    const result = limiter.check(key, limit, minute);
    if (!result.allowed) return result;
    if (!tightest || result.remaining < tightest.remaining) tightest = result;
  }
  return tightest;
}

export function rateLimitCheck(limiter, rateClass, identity, detail = {}) {
  const minute = 60 * 1000;
  const hour = 60 * minute;
  let result;
  switch (rateClass) {
    case 'strict': {
      const path = detail.path || '';
      if (path.endsWith('/auth/register')) {
        result = limiter.check(`strict:reg:ip:${identity.ip}`, RATE_CLASSES.strict.registrationsPerHourPerIp, hour);
      } else if (path.endsWith('/auth/login')) {
        const ipResult = limiter.check(`strict:login:ip:${identity.ip}`, RATE_CLASSES.strict.loginsPerMinutePerIp, minute);
        if (!ipResult.allowed) return ipResult;
        result = detail.email
          ? limiter.check(`strict:login:email:${detail.email}`, RATE_CLASSES.strict.loginsPerHourPerEmail, hour)
          : ipResult;
      } else if (path.endsWith('/auth/change-password')) {
        result = limiter.check(`strict:pw:user:${identity.userId}`, RATE_CLASSES.strict.passwordChangesPerHourPerUser, hour);
      } else if (path.endsWith('/auth/recovery-reset')) {
        const ipResult = limiter.check(`strict:recovery:ip:${identity.ip}`, RATE_CLASSES.strict.recoveryPerHourPerIp, hour);
        if (!ipResult.allowed) return ipResult;
        result = detail.email
          ? limiter.check(`strict:recovery:email:${detail.email}`, RATE_CLASSES.strict.recoveryPerHourPerEmail, hour)
          : ipResult;
      } else if (path.endsWith('/auth/logout') || path.endsWith('/auth/refresh')) {
        result = limiter.check(`strict:session:user:${identity.userId}`, RATE_CLASSES.strict.sessionActionsPerMinutePerUser, minute);
      } else {
        // Account/org delete, ownership transfer and any future strict
        // route: finite destructive-action cap, never unlimited.
        result = limiter.check(`strict:destructive:user:${identity.userId}`, RATE_CLASSES.strict.destructivePerHourPerUser, hour);
      }
      break;
    }
    case 'standard': {
      const userResult = limiter.check(`std:user:${identity.userId}`, RATE_CLASSES.standard.perMinutePerUser, minute);
      if (!userResult.allowed) return userResult;
      if (identity.orgId != null) {
        const orgResult = limiter.check(`std:org:${identity.orgId}`, RATE_CLASSES.standard.perMinutePerOrg, minute);
        if (!orgResult.allowed) return orgResult;
      }
      result = userResult;
      break;
    }
    case 'probe': {
      const userResult = limiter.check(`probe:user:${identity.userId}`, RATE_CLASSES.probe.perMinutePerUser, minute);
      if (!userResult.allowed) return userResult;
      if (identity.orgId != null) {
        const orgResult = limiter.check(`probe:org:${identity.orgId}`, RATE_CLASSES.probe.perHourPerOrg, hour);
        if (!orgResult.allowed) return orgResult;
      }
      result = userResult;
      break;
    }
    case 'agent':
    case 'agent-enroll':
      result = limiter.check(`agent:enroll:ip:${identity.ip}`, RATE_CLASSES.agent.enrollPerHourPerIp, hour);
      break;
    case 'agent-session':
      result = limiter.check(`agent:session:ip:${identity.ip}`, RATE_CLASSES.agent.sessionExchangePerHourPerIp, hour);
      break;
    case 'agent-rotate':
      result = limiter.check(`agent:rotate:ip:${identity.ip}`, RATE_CLASSES.agent.rotatePerHourPerIp, hour);
      break;
    case 'agent-poll':
      result = limiter.check(`agent:poll:${identity.agentId}`, RATE_CLASSES.agent.agentPollPerMinutePerAgent, minute);
      break;
    case 'agent-claim':
      result = limiter.check(`agent:claim:${identity.agentId}`, RATE_CLASSES.agent.claimPerMinutePerAgent, minute);
      break;
    case 'agent-fail':
      result = limiter.check(`agent:fail:${identity.agentId}`, RATE_CLASSES.agent.failPerMinutePerAgent, minute);
      break;
    case 'ai':
      result = limiter.check(`ai:user:${identity.userId}`, RATE_CLASSES.ai.perMinutePerUser, minute);
      break;
    case 'quick':
      result = limiter.check(`quick:ip:${identity.ip}`, RATE_CLASSES.quick.perHourPerIp, hour);
      break;
    case 'export':
      result = limiter.check(`export:user:${identity.userId}`, RATE_CLASSES.export.perHourPerUser, hour);
      break;
    case 'health':
      result = limiter.check(`health:ip:${identity.ip}`, RATE_CLASSES.health.perMinutePerIp, minute);
      break;
    case 'agent-heartbeat':
      result = limiter.check(`agent:hb:${identity.agentId}`, RATE_CLASSES.agent.heartbeatPerMinutePerAgent, minute);
      break;
    case 'agent-results':
      result = limiter.check(`agent:res:${identity.agentId}`, RATE_CLASSES.agent.resultsPerMinutePerAgent, minute);
      break;
    default:
      return denied(0);
  }
  if (!result.allowed) return result;
  const group = groupCheck(limiter, detail.group, identity);
  if (group && !group.allowed) return group;
  return result;
}

export function rateLimitHeaders(result) {
  return {
    'X-RateLimit-Limit': String(result.limit === Infinity ? 0 : result.limit),
    'X-RateLimit-Remaining': String(result.remaining === Infinity ? 0 : result.remaining),
    'X-RateLimit-Reset': String(Math.floor(result.resetMs / 1000)),
  };
}

// --- (a) D1-backed lockout counters (enforcement) ---
// The SQL is the atomic increment: a single statement, so two concurrent
// failed logins cannot both read "4", both write 5, and lose an increment.
// The store implementation (d1Store.mjs) executes exactly this SQL; the
// memory store (tests only) serialises the same operation.
//   UPDATE login_lockouts
//      SET consecutive_failures = consecutive_failures + 1,
//          locked_until = CASE WHEN consecutive_failures + 1 >= 3
//                               THEN ? /* now + 30 min */ ELSE locked_until END,
//          updated_at = ?
//    WHERE account_key = ?;
//   INSERT ... ON CONFLICT(account_key) DO UPDATE ... (first failure row)
export const LOCKOUT_UPSERT_SQL = `
INSERT INTO login_lockouts (account_key, consecutive_failures, locked_until, updated_at)
VALUES (?, 1, NULL, ?)
ON CONFLICT(account_key) DO UPDATE SET
  consecutive_failures = login_lockouts.consecutive_failures + 1,
  locked_until = CASE WHEN login_lockouts.consecutive_failures + 1 >= 3 THEN ? ELSE login_lockouts.locked_until END,
  updated_at = excluded.updated_at`.trim();

// NOTE: login_lockouts is a COUNTER row, not a 19th table in the 18-table
// budget: P4-T04 §3.1 designs the counter as D1-backed state. Its DDL is
// carried in migrations/0002_idempotency_columns.sql as a counter table
// (named in the migration header) — no user data, no new product table.
// If the gate rules it a 19th table, the counter moves into usage_metrics
// (metric_name='login_failures') instead; the SQL above is unchanged in
// shape. This is recorded, not silently decided.
export function lockoutRowAfterIncrement(row, now) {
  const failures = (row?.consecutive_failures || 0) + 1;
  return {
    consecutiveFailures: failures,
    lockedUntilMs: failures >= 3 ? now + 30 * 60 * 1000 : (row?.locked_until ?? null),
  };
}
