/**
 * FS AI NetMonitor — router: the 99-endpoint route table + request pipeline.
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call.
 * Binding free-tier limits (design constraints, not targets):
 *   Workers 100,000 requests/day (account-wide)
 *   D1 100,000 rows written/day (account-wide); D1 500 MB per database
 *   Workers AI 10,000 Neurons/day
 * Source: P4-T06 §1 (row-by-row count 84), §3 (auth), §4 (rate limits),
 * §5 (errors), §6 (idempotency), §7 (audit).
 *
 * Route count: 84 (Phase 4) + 5 (Phase 6 Round 1) + 5 (Phase 6 Round 2)
 * + 5 AI routes (Phase 6 Round 3, D-P6-1 (a)) = 99. Endpoint arithmetic
 * is recorded honestly: D-P6-1's "84 -> 89" described the AI routes alone.
 *
 * Pipeline (in order): match route -> auth (none | user | agent) ->
 * rate-limit check (per-isolate approximation; lockout is D1-backed) ->
 * tenant membership (404 when not a member) -> role check -> CSRF check on
 * state-changing user requests -> quota admission (non-critical endpoints
 * 503 at 100%) -> handler -> audit row + metering -> response with
 * X-RateLimit-* headers and Warning: 299 when usage >= 70% (PROVISIONAL).
 */
import { newRequestId } from './errors.mjs';
import { InMemoryRateLimiter, rateLimitCheck, rateLimitHeaders } from './ratelimit.mjs';
import { authenticateUserToken, checkCsrf } from './auth.mjs';
import { authenticateAgentToken } from './agentAuth.mjs';
import { buildAuditRow, canReadAuditLogs } from './audit.mjs';
import { admitWork, defaultQuotaConfig, QUOTA_THROTTLE_RETRY_SECONDS } from './quota.mjs';
import * as H from './handlers.mjs';

export const ROUTES = [
  // 1. Auth (6) — public; strict rate class.
  { method: 'POST', path: '/api/v1/auth/register', auth: 'none', rate: 'strict', handler: H.register },
  { method: 'POST', path: '/api/v1/auth/login', auth: 'none', rate: 'strict', handler: H.login },
  { method: 'POST', path: '/api/v1/auth/logout', auth: 'user', rate: 'strict', handler: H.logout },
  { method: 'POST', path: '/api/v1/auth/refresh', auth: 'user', rate: 'strict', handler: H.refresh },
  { method: 'GET', path: '/api/v1/auth/me', auth: 'user', rate: 'standard', handler: H.me },
  { method: 'POST', path: '/api/v1/auth/change-password', auth: 'user', rate: 'strict', handler: H.changePassword },
  { method: 'POST', path: '/api/v1/auth/recovery-reset', auth: 'none', rate: 'strict', handler: H.recoveryReset },
  // 2. Users (4).
  { method: 'GET', path: '/api/v1/users/me/preferences', auth: 'user', rate: 'standard', handler: H.getMyPreferences },
  { method: 'PUT', path: '/api/v1/users/me/preferences', auth: 'user', rate: 'standard', handler: H.putMyPreferences },
  { method: 'GET', path: '/api/v1/users/me/organizations', auth: 'user', rate: 'standard', handler: H.getMyOrganizations },
  { method: 'DELETE', path: '/api/v1/users/me', auth: 'user', rate: 'strict', handler: H.deleteMe },
  // 3. Organizations and members (9).
  { method: 'POST', path: '/api/v1/organizations', auth: 'user', rate: 'standard', handler: H.createOrganization },
  { method: 'GET', path: '/api/v1/organizations/{orgId}', auth: 'user', rate: 'standard', handler: H.getOrganization },
  { method: 'PATCH', path: '/api/v1/organizations/{orgId}', auth: 'user', role: 'admin', rate: 'standard', handler: H.patchOrganization },
  { method: 'DELETE', path: '/api/v1/organizations/{orgId}', auth: 'user', role: 'owner', rate: 'strict', handler: H.deleteOrganization },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/members', auth: 'user', rate: 'standard', handler: H.listMembers },
  { method: 'POST', path: '/api/v1/organizations/{orgId}/members', auth: 'user', role: 'admin', rate: 'standard', handler: H.addMember },
  { method: 'PATCH', path: '/api/v1/organizations/{orgId}/members/{userId}', auth: 'user', role: 'admin', rate: 'standard', handler: H.patchMember },
  { method: 'POST', path: '/api/v1/organizations/{orgId}/transfer-ownership', auth: 'user', role: 'owner', rate: 'strict', handler: H.transferOwnership },
  { method: 'DELETE', path: '/api/v1/organizations/{orgId}/members/{userId}', auth: 'user', role: 'admin', rate: 'standard', handler: H.removeMember },
  // 4. Projects (5).
  { method: 'POST', path: '/api/v1/organizations/{orgId}/projects', auth: 'user', rate: 'standard', handler: H.projectsCrud.create },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/projects', auth: 'user', rate: 'standard', handler: H.projectsCrud.list },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/projects/{projectId}', auth: 'user', rate: 'standard', handler: (ctx) => H.projectsCrud.get({ ...ctx, params: { ...ctx.params, id: ctx.params.projectId } }) },
  { method: 'PATCH', path: '/api/v1/organizations/{orgId}/projects/{projectId}', auth: 'user', rate: 'standard', handler: (ctx) => H.projectsCrud.patch({ ...ctx, params: { ...ctx.params, id: ctx.params.projectId } }) },
  { method: 'DELETE', path: '/api/v1/organizations/{orgId}/projects/{projectId}', auth: 'user', rate: 'standard', handler: (ctx) => H.projectsCrud.remove({ ...ctx, params: { ...ctx.params, id: ctx.params.projectId } }) },
  // 5. Targets (6).
  { method: 'POST', path: '/api/v1/organizations/{orgId}/targets', auth: 'user', rate: 'standard', idempotent: true, handler: H.targetsCrud.create },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/targets', auth: 'user', rate: 'standard', handler: H.targetsCrud.list },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/targets/{targetId}', auth: 'user', rate: 'standard', handler: (ctx) => H.targetsCrud.get({ ...ctx, params: { ...ctx.params, id: ctx.params.targetId } }) },
  { method: 'PATCH', path: '/api/v1/organizations/{orgId}/targets/{targetId}', auth: 'user', rate: 'standard', handler: (ctx) => H.targetsCrud.patch({ ...ctx, params: { ...ctx.params, id: ctx.params.targetId } }) },
  { method: 'DELETE', path: '/api/v1/organizations/{orgId}/targets/{targetId}', auth: 'user', rate: 'standard', handler: (ctx) => H.targetsCrud.remove({ ...ctx, params: { ...ctx.params, id: ctx.params.targetId } }) },
  { method: 'POST', path: '/api/v1/organizations/{orgId}/targets/{targetId}/probe', auth: 'user', rate: 'probe', handler: H.probeTarget },
  // 6. Devices (5) — filtered view over monitoring_targets (target_kind='device').
  { method: 'GET', path: '/api/v1/organizations/{orgId}/devices', auth: 'user', rate: 'standard', handler: H.listDevices },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/devices/{deviceId}', auth: 'user', rate: 'standard', handler: H.getDevice },
  { method: 'PATCH', path: '/api/v1/organizations/{orgId}/devices/{deviceId}', auth: 'user', rate: 'standard', handler: H.patchDevice },
  { method: 'POST', path: '/api/v1/organizations/{orgId}/devices/{deviceId}/refresh', auth: 'user', rate: 'probe', idempotent: true, handler: H.refreshDevice },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/devices/{deviceId}/metrics', auth: 'user', rate: 'standard', handler: H.getDeviceMetrics },
  // 7. Checks (6).
  { method: 'POST', path: '/api/v1/organizations/{orgId}/checks', auth: 'user', rate: 'standard', idempotent: true, handler: H.checksCrud.create },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/checks', auth: 'user', rate: 'standard', handler: H.checksCrud.list },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/checks/{checkId}', auth: 'user', rate: 'standard', handler: (ctx) => H.checksCrud.get({ ...ctx, params: { ...ctx.params, id: ctx.params.checkId } }) },
  { method: 'PATCH', path: '/api/v1/organizations/{orgId}/checks/{checkId}', auth: 'user', rate: 'standard', handler: (ctx) => H.checksCrud.patch({ ...ctx, params: { ...ctx.params, id: ctx.params.checkId } }) },
  { method: 'DELETE', path: '/api/v1/organizations/{orgId}/checks/{checkId}', auth: 'user', rate: 'standard', handler: (ctx) => H.checksCrud.remove({ ...ctx, params: { ...ctx.params, id: ctx.params.checkId } }) },
  { method: 'POST', path: '/api/v1/organizations/{orgId}/checks/{checkId}/run', auth: 'user', rate: 'probe', idempotent: true, handler: H.runCheck },
  // 8. Measurements (5).
  { method: 'GET', path: '/api/v1/organizations/{orgId}/measurements', auth: 'user', rate: 'standard', handler: H.listMeasurements },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/measurements/{resultId}', auth: 'user', rate: 'standard', handler: (ctx) => H.getMeasurement({ ...ctx, params: { ...ctx.params, resultId: ctx.params.resultId } }) },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/measurements/summary', auth: 'user', rate: 'standard', handler: H.measurementsSummary },
  { method: 'POST', path: '/api/v1/measurements/quick-run', auth: 'none', rate: 'quick', handler: H.quickRunHandler },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/measurements/export', auth: 'user', rate: 'export', handler: H.exportMeasurements },
  // 9. Incidents (4).
  { method: 'GET', path: '/api/v1/organizations/{orgId}/incidents', auth: 'user', rate: 'standard', handler: H.incidentsCrud.list },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/incidents/{incidentId}', auth: 'user', rate: 'standard', handler: H.incidentsCrud.get },
  { method: 'POST', path: '/api/v1/organizations/{orgId}/incidents/{incidentId}/acknowledge', auth: 'user', rate: 'standard', handler: H.incidentsCrud.acknowledge },
  { method: 'POST', path: '/api/v1/organizations/{orgId}/incidents/{incidentId}/resolve', auth: 'user', rate: 'standard', handler: H.incidentsCrud.resolve },
  // 10. Alerts, rules, channels (14).
  { method: 'GET', path: '/api/v1/organizations/{orgId}/alerts', auth: 'user', rate: 'standard', handler: H.alertsCrud.list },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/alerts/{alertId}', auth: 'user', rate: 'standard', handler: H.alertsCrud.get },
  { method: 'POST', path: '/api/v1/organizations/{orgId}/alerts/{alertId}/acknowledge', auth: 'user', rate: 'standard', handler: H.alertsCrud.acknowledge },
  { method: 'POST', path: '/api/v1/organizations/{orgId}/alerts/{alertId}/resolve', auth: 'user', rate: 'standard', handler: H.alertsCrud.resolve },
  { method: 'POST', path: '/api/v1/organizations/{orgId}/alerts/{alertId}/read', auth: 'user', rate: 'standard', handler: H.alertsCrud.read },
  { method: 'POST', path: '/api/v1/organizations/{orgId}/alert-rules', auth: 'user', rate: 'standard', idempotent: true, handler: H.alertRulesCrud.create },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/alert-rules', auth: 'user', rate: 'standard', handler: H.alertRulesCrud.list },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/alert-rules/{ruleId}', auth: 'user', rate: 'standard', handler: (ctx) => H.alertRulesCrud.get({ ...ctx, params: { ...ctx.params, id: ctx.params.ruleId } }) },
  { method: 'PATCH', path: '/api/v1/organizations/{orgId}/alert-rules/{ruleId}', auth: 'user', rate: 'standard', handler: (ctx) => H.alertRulesCrud.patch({ ...ctx, params: { ...ctx.params, id: ctx.params.ruleId } }) },
  { method: 'DELETE', path: '/api/v1/organizations/{orgId}/alert-rules/{ruleId}', auth: 'user', rate: 'standard', handler: (ctx) => H.alertRulesCrud.remove({ ...ctx, params: { ...ctx.params, id: ctx.params.ruleId } }) },
  { method: 'POST', path: '/api/v1/organizations/{orgId}/notification-channels', auth: 'user', rate: 'standard', handler: H.channelsCrud.create },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/notification-channels', auth: 'user', rate: 'standard', handler: H.channelsCrud.list },
  { method: 'PATCH', path: '/api/v1/organizations/{orgId}/notification-channels/{channelId}', auth: 'user', rate: 'standard', handler: (ctx) => H.channelsCrud.patch({ ...ctx, params: { ...ctx.params, id: ctx.params.channelId } }) },
  { method: 'DELETE', path: '/api/v1/organizations/{orgId}/notification-channels/{channelId}', auth: 'user', rate: 'standard', handler: (ctx) => H.channelsCrud.remove({ ...ctx, params: { ...ctx.params, id: ctx.params.channelId } }) },
  { method: 'POST', path: '/api/v1/organizations/{orgId}/notification-channels/{channelId}/test', auth: 'user', rate: 'standard', handler: H.testChannel },
  // Phase 6 Round 2: push subscriptions (B-N5 Android-scoped) + router lookup.
  { method: 'GET', path: '/api/v1/organizations/{orgId}/push-config', auth: 'user', rate: 'standard', handler: H.getPushConfig },
  { method: 'POST', path: '/api/v1/organizations/{orgId}/push-subscriptions', auth: 'user', rate: 'standard', handler: H.createPushSubscription },
  { method: 'DELETE', path: '/api/v1/organizations/{orgId}/push-subscriptions/{channelId}', auth: 'user', rate: 'standard', handler: H.deletePushSubscription },
  { method: 'GET', path: '/api/v1/router-lookup', auth: 'user', rate: 'standard', handler: H.routerLookupHandler },
  // 11. Reports (5) — generated on demand; no reports table.
  { method: 'GET', path: '/api/v1/organizations/{orgId}/reports/availability', auth: 'user', rate: 'standard', handler: H.reportAvailability },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/reports/performance', auth: 'user', rate: 'standard', handler: H.reportPerformance },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/reports/incidents', auth: 'user', rate: 'standard', handler: H.reportIncidents },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/reports/isp', auth: 'user', rate: 'standard', handler: H.reportIsp },
  { method: 'POST', path: '/api/v1/organizations/{orgId}/reports/export', auth: 'user', rate: 'export', handler: H.reportExport },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/reports/share-image', auth: 'user', rate: 'standard', handler: H.reportShareImage },
  // 12. Agents — user-facing (4).
  { method: 'POST', path: '/api/v1/organizations/{orgId}/agents', auth: 'user', role: 'admin', rate: 'standard', handler: H.createAgent },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/agents', auth: 'user', rate: 'standard', handler: H.listAgents },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/agents/{agentId}', auth: 'user', rate: 'standard', handler: H.getAgent },
  { method: 'DELETE', path: '/api/v1/organizations/{orgId}/agents/{agentId}', auth: 'user', role: 'admin', rate: 'standard', handler: H.deleteAgent },
  { method: 'PATCH', path: '/api/v1/organizations/{orgId}/agents/{agentId}/scopes', auth: 'user', role: 'admin', rate: 'standard', handler: H.patchAgentScopes },
  // 13. Agents — agent protocol (6). Agent session tokens only.
  { method: 'POST', path: '/api/v1/agents/enroll', auth: 'none', rate: 'agent-enroll', handler: H.agentEnroll },
  { method: 'POST', path: '/api/v1/agents/session', auth: 'none', rate: 'agent-session', handler: H.agentSession },
  { method: 'POST', path: '/api/v1/agents/rotate', auth: 'none', rate: 'agent-rotate', handler: H.agentRotate },
  { method: 'POST', path: '/api/v1/agents/heartbeat', auth: 'agent', rate: 'agent-heartbeat', handler: H.agentHeartbeat },
  { method: 'GET', path: '/api/v1/agents/jobs', auth: 'agent', rate: 'agent-poll', handler: H.agentListJobs },
  { method: 'POST', path: '/api/v1/agents/jobs/{jobId}/claim', auth: 'agent', rate: 'agent-claim', handler: H.agentClaimJob },
  { method: 'POST', path: '/api/v1/agents/results', auth: 'agent', rate: 'agent-results', handler: H.agentSubmitResults },
  { method: 'POST', path: '/api/v1/agents/jobs/{jobId}/fail', auth: 'agent', rate: 'agent-fail', handler: H.agentFailJob },
  // 14. Usage and system (4).
  { method: 'GET', path: '/api/v1/organizations/{orgId}/usage', auth: 'user', rate: 'standard', handler: H.getUsage },
  { method: 'GET', path: '/api/v1/organizations/{orgId}/usage/history', auth: 'user', rate: 'standard', handler: H.getUsageHistory },
  { method: 'GET', path: '/api/v1/system/health', auth: 'none', rate: 'health', handler: H.systemHealth },
  { method: 'GET', path: '/api/v1/system/version', auth: 'none', rate: 'health', handler: H.systemVersion },
  // 15. AI (5) — Engine A facts + Engine B rephrase (D-P6-1 (a)).
  { method: 'POST', path: '/api/v1/ai/explain', auth: 'user', rate: 'ai', handler: H.aiExplain },
  { method: 'POST', path: '/api/v1/ai/ask', auth: 'user', rate: 'ai', handler: H.aiAsk },
  { method: 'GET', path: '/api/v1/ai/explanations/{explanationId}', auth: 'user', rate: 'standard', handler: H.aiGetExplanation },
  { method: 'GET', path: '/api/v1/ai/quota', auth: 'user', rate: 'standard', handler: H.aiQuota },
  { method: 'DELETE', path: '/api/v1/ai/explanations/{explanationId}', auth: 'user', rate: 'standard', handler: H.aiDeleteExplanation },
  // 16. Audit-log read (1) — admin+ only (T-ISO-04).
  { method: 'GET', path: '/api/v1/organizations/{orgId}/audit-logs', auth: 'user', rate: 'standard', handler: H.listAuditLogs },
];

// Per-API-group rate buckets (Phase 6 Round 1): every route belongs to
// exactly one group; the group bucket applies in addition to the
// operation class (ratelimit.mjs API_RATE_GROUPS).
export function routeGroup(route) {
  const path = route.path;
  if (path.startsWith('/api/v1/ai/')) return 'ai';
  if (path.startsWith('/api/v1/auth/')) return 'auth';
  if (path.startsWith('/api/v1/agents/')) return 'agents-protocol';
  if (path.includes('/alert-rules') || path.includes('/notification-channels') || path.includes('/alerts') || path.includes('/push-')) return 'alerts';
  if (path.includes('/devices')) return 'devices';
  if (path.includes('/measurements')) return 'measurements';
  if (path.includes('/reports')) return 'reports';
  if (path.includes('/audit-logs')) return 'audit';
  if (path.includes('/usage') || path.startsWith('/api/v1/system/')) return 'usage-system';
  if (path.includes('/agents')) return 'agents-user';
  if (path.includes('/incidents')) return 'incidents';
  if (path.includes('/checks')) return 'checks';
  if (path.includes('/targets')) return 'targets';
  if (path.includes('/projects')) return 'projects';
  if (path.includes('/organizations')) return 'organizations';
  return 'users';
}
for (const route of ROUTES) route.group = routeGroup(route);

export const ROUTE_COUNT = ROUTES.length; // 99 = 94 + 5 Phase 6 Round 3 AI routes

// Path matching: '/api/v1/organizations/{orgId}/targets/{targetId}' etc.
// Static segments must match exactly; '{param}' captures one segment.
// NOTE: '/measurements/summary' must match before '/measurements/{resultId}':
// the matcher prefers the route with more static segments.
export function matchRoute(method, pathname) {
  const candidates = ROUTES.filter((r) => r.method === method);
  const scored = [];
  for (const route of candidates) {
    const parts = route.path.split('/').filter(Boolean);
    const actual = pathname.split('/').filter(Boolean);
    if (parts.length !== actual.length) continue;
    const params = {};
    let staticCount = 0;
    let ok = true;
    for (let i = 0; i < parts.length; i++) {
      if (parts[i].startsWith('{')) {
        params[parts[i].slice(1, -1)] = decodeURIComponent(actual[i]);
      } else if (parts[i] === actual[i]) {
        staticCount += 1;
      } else {
        ok = false;
        break;
      }
    }
    if (ok) scored.push({ route, params, staticCount });
  }
  scored.sort((a, b) => b.staticCount - a.staticCount);
  return scored[0] || null;
}

const ROLE_RANK = { member: 1, admin: 2, owner: 3 };

// Build the per-request context and run the pipeline. `deps`:
// { store, rateLimiter, quotaConfig, encryptionKeyAvailable, allowedOrigins }.
// Returns { status, headers, body }.
export async function dispatch(deps, request) {
  const result = await dispatchInner(deps, request);
  // Snippet-apply 2026-12-19 (cache safety): API responses are
  // authenticated/personal or measurements unless a handler explicitly
  // marks static reference data cacheable (system/version, 5 min).
  // Default everything else to no-store so no shared/browser cache can
  // serve a stale measurement as fresh or leak a personal answer.
  const headers = { ...(result.headers || {}) };
  if (!Object.keys(headers).some((k) => k.toLowerCase() === 'cache-control')) {
    headers['Cache-Control'] = 'no-store';
  }
  return { ...result, headers };
}

async function dispatchInner(deps, request) {
  const requestId = newRequestId();
  const { method, pathname, query = {}, headers = {}, body = null, ip = '0.0.0.0' } = request;
  const now = Date.now();
  const lowerHeaders = {};
  for (const [k, v] of Object.entries(headers)) lowerHeaders[k.toLowerCase()] = v;

  const matched = matchRoute(method, pathname);
  if (!matched) return { status: 404, headers: {}, body: { error: { code: 'NOT_FOUND', message: 'The requested resource was not found.', request_id: requestId } } };
  const { route, params } = matched;

  // 1. Auth (rate limiting runs after auth so per-user / per-agent buckets
  // use the real caller identity; the strict-class caps in rateLimitCheck
  // and the D1-backed login lockout in the login handler are the
  // enforcement controls for login floods).
  let user = null;
  let agent = null;
  if (route.auth === 'user') {
    const token = (lowerHeaders.authorization || '').replace(/^Bearer\s+/i, '');
    user = await authenticateUserToken(deps.store, token);
    if (!user) return { status: 401, headers: {}, body: { error: { code: 'UNAUTHENTICATED', message: 'Authentication required.', request_id: requestId } } };
  } else if (route.auth === 'agent') {
    const token = (lowerHeaders.authorization || '').replace(/^Bearer\s+/i, '');
    const auth = await authenticateAgentToken(deps.store, { sessionToken: token, deviceFingerprintHash: lowerHeaders['x-agent-device'] });
    if (!auth.ok) {
      return { status: auth.status, headers: {}, body: { error: { code: auth.status === 403 ? 'FORBIDDEN' : 'UNAUTHENTICATED', message: auth.reason, request_id: requestId } } };
    }
    agent = auth.agent;
  }

  // 2. Rate limit (per-isolate approximation — never globally enforced).
  const limiter = deps.rateLimiter || new InMemoryRateLimiter();
  // T-Q-06 Option A [DELEGATED]: orgId is the path org for user routes,
  // the authenticated agent's org for agent routes, null when neither —
  // the org cap is then skipped in rateLimitCheck.
  const rateIdentity = { userId: user ? user.id : 'anonymous', agentId: agent ? agent.id : null, ip, orgId: params.orgId || (agent ? agent.organization_id : null) };
  // Strict-class sub-limits differ by endpoint (API §4): the login cap
  // needs the attempted email; register/login/change-password are the only
  // strict routes with a specified cap.
  const rateDetail = {
    path: route.path,
    group: route.group,
    email: body && typeof body === 'object' && !Array.isArray(body) && typeof body.email === 'string' ? body.email.trim().toLowerCase() : null,
  };
  const rateResult = rateLimitCheck(limiter, route.rate, rateIdentity, rateDetail);
  if (!rateResult.allowed) {
    return { status: 429, headers: { ...rateLimitHeaders(rateResult), 'Retry-After': String(rateResult.retryAfterSeconds) }, body: { error: { code: 'RATE_LIMITED', message: 'Rate limit exceeded. Please try again later.', request_id: requestId } } };
  }

  // 2b. Mutating bodies must be plain JSON objects (checklist point 1).
  if (['POST', 'PUT', 'PATCH'].includes(method) && body !== null && body !== undefined
    && (typeof body !== 'object' || Array.isArray(body))) {
    return { status: 422, headers: rateLimitHeaders(rateResult), body: { error: { code: 'VALIDATION_ERROR', message: 'request body must be a JSON object.', request_id: requestId } } };
  }

  // 3. Tenant membership (404 when not a member — never 403).
  let org = null;
  let membership = null;
  if (params.orgId) {
    org = await deps.store.get('organizations', params.orgId);
    if (!org || org.deleted_at) {
      return { status: 404, headers: rateLimitHeaders(rateResult), body: { error: { code: 'NOT_FOUND', message: 'The requested resource was not found.', request_id: requestId } } };
    }
    if (user) {
      membership = await deps.store.getMembership(params.orgId, user.id);
      if (!membership) {
        return { status: 404, headers: rateLimitHeaders(rateResult), body: { error: { code: 'NOT_FOUND', message: 'The requested resource was not found.', request_id: requestId } } };
      }
      // 4. Role check.
      if (route.role && ROLE_RANK[membership.role] < ROLE_RANK[route.role]) {
        return { status: 403, headers: rateLimitHeaders(rateResult), body: { error: { code: 'FORBIDDEN', message: 'You do not have permission to perform this action.', request_id: requestId } } };
      }
    }
    if (route.path.endsWith('/audit-logs') && !canReadAuditLogs(membership)) {
      return { status: 404, headers: rateLimitHeaders(rateResult), body: { error: { code: 'NOT_FOUND', message: 'The requested resource was not found.', request_id: requestId } } };
    }
  }

  // 5. CSRF check on state-changing user requests (P4-T02 §6).
  if (user && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && !pathname.startsWith('/api/v1/auth/login') && !pathname.startsWith('/api/v1/auth/register')) {
    const csrf = checkCsrf({ headers: lowerHeaders, allowedOrigins: deps.allowedOrigins || [] });
    if (!csrf.ok) {
      return { status: 403, headers: rateLimitHeaders(rateResult), body: { error: { code: 'FORBIDDEN', message: `CSRF check failed: ${csrf.reason}.`, request_id: requestId } } };
    }
  }

  // 6. Quota admission for non-critical endpoints (API §8): at 100%,
  // probe/quick/run/new check/target creation return 503 QUOTA_EXCEEDED;
  // reads, alerts and incident acknowledgements keep working.
  // Phase 8 Round 3 (D-P7R2-4 throttle consumer): at >=85% NEW
  // non-critical work is delayed (429 QUOTA_THROTTLED, Retry-After one
  // base cadence) instead of being admitted silently. Existing scheduled
  // monitoring is untouched (ticks stretch, they do not stop). The one
  // exception is POST .../run: the handler may prefer-local route a
  // compatible cloud check to the agent, so the decision is passed in
  // ctx.quota and runCheck delays only when routing cannot take it.
  const quotaConfig = deps.quotaConfig || defaultQuotaConfig();
  const nonCritical = ['probe', 'quick', 'export'].includes(route.rate) || pathname.endsWith('/run') || (method === 'POST' && (pathname.endsWith('/targets') || pathname.endsWith('/checks')));
  let warnHeader = false;
  let quotaDecision = null;
  if (org && nonCritical) {
    const periodStart = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
    const usageRow = await deps.store.getUsage({ organizationId: org.id, metricName: 'rows_written', periodStart, granularity: 'daily' });
    const decision = admitWork(
      { used: usageRow?.value || 0, limit: quotaConfig.orgWriteUnitsPerDay },
      { isCritical: false, config: quotaConfig, now },
    );
    quotaDecision = decision;
    warnHeader = decision.warnHeader;
    if (!decision.admit) {
      return {
        status: 503,
        headers: { ...rateLimitHeaders(rateResult), 'Retry-After': String(decision.retryAfterSeconds) },
        body: { error: { code: 'QUOTA_EXCEEDED', message: 'Free-tier quota exhausted. Non-critical work is paused until reset.', request_id: requestId } },
      };
    }
    if (decision.throttled && !pathname.endsWith('/run')) {
      return {
        status: 429,
        headers: { ...rateLimitHeaders(rateResult), 'Retry-After': String(QUOTA_THROTTLE_RETRY_SECONDS), ...(warnHeader ? { Warning: '299 - "Quota usage at or above 70% of the H-03 free-tier budget."' } : {}) },
        body: { error: { code: 'QUOTA_THROTTLED', message: 'New checks are delayed — monitoring of your existing targets continues normally.', details: { ladder_step: 1, retry_after_seconds: QUOTA_THROTTLE_RETRY_SECONDS }, request_id: requestId } },
      };
    }
  }

  // 7. Handler.
  const periodStart = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  const ctx = {
    store: deps.store,
    user,
    agent,
    org,
    membership,
    params,
    query,
    body,
    headers: lowerHeaders,
    requestId,
    ip,
    now,
    quotaConfig,
    quota: quotaDecision,
    encryptionKeyAvailable: !!deps.encryptionKeyAvailable,
    d1Connected: deps.d1Connected === true,
    // Phase 6 Round 2 delivery deps: injected transport + owner/deployment
    // config only. Absent = honest unavailable receipts, nothing sent.
    encryptionKey: deps.encryptionKey ?? null,
    notificationTransport: deps.notificationTransport ?? null,
    vapid: deps.vapid ?? null,
    // Round 2: injected probe transport { fetch, connect } for the
    // on-demand probe paths (handlers.mjs). Absent in production.
    probeTransport: deps.probeTransport ?? null,
    // Phase 6 Round 3: injected Engine B adapter only. Absent = Engine A
    // fallback. No live Workers AI call is wired in Round 3.
    aiModelAdapter: deps.aiModelAdapter ?? null,
    resolve: deps.resolve ?? null,
    s1Passed: deps.s1Passed === true,
    audit: async (action, resourceType, resourceId, details = {}, overrides = {}) => {
      const row = buildAuditRow({
        // Agent routes have no orgId param, so `org` is null there; the
        // authenticated agent's organization owns the row instead (P5-T83)
        // — otherwise agent-route rows carry organization_id null and are
        // invisible via GET /audit-logs, which filters on organization_id.
        organizationId: overrides.organizationId !== undefined ? overrides.organizationId : (org ? org.id : (agent ? agent.organization_id : null)),
        userId: overrides.userId !== undefined ? overrides.userId : (user ? user.id : null),
        agentId: overrides.agentId !== undefined ? overrides.agentId : (agent ? agent.id : null),
        actorType: overrides.actorType || (agent ? 'agent' : user ? 'user' : 'system'),
        action,
        resourceType,
        resourceId,
        details,
        ipAddress: overrides.ipAddress !== undefined ? overrides.ipAddress : ip,
        createdAt: overrides.createdAt ?? now,
      });
      await deps.store.insertAudit(row);
      return row;
    },
    meter: async (metric, delta, opts = {}) => {
      await deps.store.upsertUsage({
        organizationId: org ? org.id : null,
        metricName: metric,
        periodStart,
        granularity: 'daily',
        delta,
        platformWide: !!opts.platformWide,
      });
    },
  };

  let result;
  try {
    result = await route.handler(ctx);
  } catch (err) {
    // Never leaks a stack trace or SQL.
    return { status: 500, headers: rateLimitHeaders(rateResult), body: { error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.', request_id: requestId } } };
  }

  // 8. Metering: every request counts api_requests +1 (P4-T12 §3).
  try {
    await deps.store.upsertUsage({
      organizationId: org ? org.id : 'platform',
      metricName: 'api_requests',
      periodStart,
      granularity: 'daily',
      delta: 1,
      platformWide: !org,
    });
  } catch { /* metering must never fail the response */ }

  const outHeaders = { ...(result.headers || {}), ...rateLimitHeaders(rateResult) };
  if (warnHeader) outHeaders.Warning = '299 - "Quota usage at or above 70% of the H-03 free-tier budget."';
  return { status: result.status, headers: outHeaders, body: result.body };
}
