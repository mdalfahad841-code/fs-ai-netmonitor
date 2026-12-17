/**
 * FS AI NetMonitor — Worker entry point (P4-T06).
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call.
 * Binding free-tier limits (design constraints, not targets):
 *   Workers 100,000 requests/day (account-wide)
 *   D1 100,000 rows written/day (account-wide); D1 500 MB per database
 *   Workers AI 10,000 Neurons/day
 *
 * Wiring only: parses the incoming Request, builds the store from the
 * env.DB D1 binding, and dispatches through the router. No wrangler
 * command is run by this file; no D1 database is created by it; it is
 * never executed in this workspace. The binding name (DB) and the
 * environment secret for Telegram channel encryption (ENCRYPTION_KEY)
 * are the only environment dependencies.
 */
import { dispatch } from './router.mjs';
import { D1Store } from './d1Store.mjs';
import { InMemoryRateLimiter } from './ratelimit.mjs';
import { defaultQuotaConfig } from './quota.mjs';
import { runDispatcherTick } from './scheduler.mjs';
import { executeDueCloudJobs } from './cloudProbe.mjs';
import { runQuotaLadderMaintenance } from './retention.mjs';
import { createDohResolver } from './ssrf.mjs';

const limiter = new InMemoryRateLimiter();

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    let body = null;
    if (['POST', 'PUT', 'PATCH'].includes(request.method)) {
      const declared = Number(request.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > 262144) {
        return new Response(
          JSON.stringify({ error: { code: 'VALIDATION_ERROR', message: 'Request body too large.' } }),
          { status: 413, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const text = await request.text();
      if (text.length > 262144) {
        return new Response(
          JSON.stringify({ error: { code: 'VALIDATION_ERROR', message: 'Request body too large.' } }),
          { status: 413, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (text) {
        try {
          body = JSON.parse(text);
        } catch {
          return new Response(
            JSON.stringify({ error: { code: 'VALIDATION_ERROR', message: 'Request body must be valid JSON.' } }),
            { status: 400, headers: { 'Content-Type': 'application/json' } },
          );
        }
      }
    }
    const headers = {};
    request.headers.forEach((value, key) => { headers[key] = value; });
    const query = {};
    url.searchParams.forEach((value, key) => { query[key] = value; });

    const result = await dispatch(
      {
        store: new D1Store(env.DB),
        rateLimiter: limiter,
        quotaConfig: defaultQuotaConfig(),
        encryptionKeyAvailable: !!env.ENCRYPTION_KEY,
        d1Connected: !!env.DB,
        encryptionKey: env.ENCRYPTION_KEY || null,
        // Delivery transport: global fetch in production; live sends stay
        // gated until D-P6-17 batch authorisation + owner config exist.
        notificationTransport: env.NOTIFICATIONS_LIVE === '1' ? { fetch: (...a) => fetch(...a) } : null,
        vapid: env.VAPID_PUBLIC_KEY ? {
          publicKey: env.VAPID_PUBLIC_KEY,
          privateKeyJwk: env.VAPID_PRIVATE_KEY_JWK ? JSON.parse(env.VAPID_PRIVATE_KEY_JWK) : null,
          subject: env.VAPID_SUBJECT || 'mailto:owner@example.com',
        } : null,
        allowedOrigins: env.ALLOWED_ORIGINS ? env.ALLOWED_ORIGINS.split(',') : [],
        // Hostname cloud probes fail closed unless a DoH endpoint is
        // configured (hostname disclosure recorded at deployment).
        resolve: env.DOH_ENDPOINT ? createDohResolver({ endpoint: env.DOH_ENDPOINT }) : null,
      },
      {
        method: request.method,
        pathname: url.pathname,
        query,
        headers,
        body,
        ip: request.headers.get('CF-Connecting-IP') || '0.0.0.0',
      },
    );
    return new Response(
      typeof result.body === 'string' ? result.body : JSON.stringify(result.body),
      { status: result.status, headers: result.headers || { 'Content-Type': 'application/json' } },
    );
  },
  // Scheduled tick: agent dispatcher (incl. liveness sweep) + cloud
  // probe execution. Code only here; cron binding is deployment work.
  async scheduled(event, env, ctx) {
    const store = new D1Store(env.DB);
    const now = Date.now();
    await runDispatcherTick(store, { now });
    await executeDueCloudJobs({
      store,
      now,
      resolve: env.DOH_ENDPOINT ? createDohResolver({ endpoint: env.DOH_ENDPOINT }) : null,
    });
    // Phase 8 Round 3 (D-P7R2-4): aggregate-early maintenance for orgs
    // in quota pressure. Bounded + audit-logged; no-op below 85%.
    await runQuotaLadderMaintenance({ store, now });
  },
};
