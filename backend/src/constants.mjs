/**
 * FS AI NetMonitor — shared constants.
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call.
 * Binding free-tier limits (design constraints, not targets):
 *   Workers 100,000 requests/day (account-wide)
 *   D1 100,000 rows written/day (account-wide); D1 500 MB per database
 *   Workers AI 10,000 Neurons/day
 * Sources: P4-T02 (auth), P4-T04 (rate limits), P4-T05 (enums), P4-T06 (API §8),
 * P4-T07 (quota), P4-T11 (truth), P4-T21 (safe ports).
 */

// --- Binding free-tier limits (design constraints, not targets) ---
export const FREE_TIER = Object.freeze({
  WORKERS_REQUESTS_PER_DAY: 100000,
  D1_ROWS_WRITTEN_PER_DAY: 100000,
  D1_MB_PER_DATABASE: 500,
  WORKERS_AI_NEURONS_PER_DAY: 10000,
  KV_WRITES_PER_DAY: 1000, // cited by P4-T04 only to exclude KV counters
});

// --- Auth (P4-T02) ---
export const AUTH = Object.freeze({
  SESSION_ROLLING_MS: 24 * 60 * 60 * 1000, // 24 h rolling (API §3.1)
  SESSION_ABSOLUTE_MS: 30 * 24 * 60 * 60 * 1000, // 30-day absolute cap (A-11)
  PASSWORD_MIN_LENGTH: 10,
  PASSWORD_MAX_LENGTH: 1024, // bounds PBKDF2 input/CPU abuse; far above human passwords
  RESET_TOKEN_TTL_MS: 30 * 60 * 1000,
  PBKDF2_ITERATIONS: 10000, // G-S4-08 (a) [DELEGATED, register line 19]: 10,000 — the only measured ladder step passing the confirmed fit rule (file 37: median 2.748 ms, max 3.427 ms, 0/10 over; 25k FAILS it). Supersedes the 100,000 starting point / S-4-BLOCKED wording.
  PBKDF2_SALT_BYTES: 16,
  PBKDF2_HASH_BYTES: 32,
  FAILED_LOGINS_BEFORE_LOCKOUT: 3, // G-S4-08 (a) [DELEGATED, register line 19]: 3 consecutive failures
  LOCKOUT_MS: 30 * 60 * 1000, // 30 minutes (G-S4-08 (a) [DELEGATED, register line 19]; supersedes API §3.1's 15 minutes)
  RECOVERY_CODES_AT_REGISTRATION: true, // A-9 (c) + (b) admin reset; email reset deferred (OD-2)
});

// --- Agent auth (P4-T03) ---
export const AGENT_AUTH = Object.freeze({
  ENROLLMENT_TOKEN_TTL_MS: 24 * 60 * 60 * 1000, // 24 h, single-use (DB §6.10)
  SESSION_TOKEN_TTL_MS: 60 * 60 * 1000, // 1 h, rolling on heartbeat (API §11.2)
  HEARTBEAT_MIN_INTERVAL_MS: 60 * 1000, // at most 1/minute per agent (API §8)
  JOB_LEASE_MS: 60 * 1000, // API §11.3 flat figure; M-12 recommends max(60s, 2x timeout) — Phase 5
  MAX_PENDING_ENROLLMENT_TOKENS_PER_USER: 5,
  MAX_ENROLL_ATTEMPTS_PER_USER_PER_HOUR: 10,
  ROTATION_OVERLAP_MS: 5 * 60 * 1000, // 5-minute overlap (Local Agent §5.3, draft)
  ROTATION_EVERY_MS: 90 * 24 * 60 * 60 * 1000, // automatic every 90 days (draft)
  // CLARIFIED (P5-T93, 29 Nov 2026): A-7 says "24-hour lease with renewal".
  // As written in A-7 the wording is ambiguous; the clarified reading is
  // that 24 h is the ENROLLMENT-TOKEN lifetime ONLY. This constant is
  // deliberately NOT named a lease: do not treat it as a job-lease or
  // session-lease duration. No 24-hour lease of any kind exists.
  A7_24H_WORDING_AMBIGUOUS: true,
});

// --- Rate-limit classes (P4-T06 §4 / API §8) ---
// Per-isolate in-memory limits are APPROXIMATIONS, never globally enforced
// (P4-T04 §3.2 binding wording rule). Only D1-backed lockout is enforcement.
export const RATE_CLASSES = Object.freeze({
  strict: Object.freeze({ registrationsPerHourPerIp: 5, loginsPerMinutePerIp: 10, loginsPerHourPerEmail: 10, passwordChangesPerHourPerUser: 5, sessionActionsPerMinutePerUser: 30, destructivePerHourPerUser: 5, recoveryPerHourPerIp: 5, recoveryPerHourPerEmail: 5 }),
  standard: Object.freeze({ perMinutePerUser: 120, perMinutePerOrg: 600 }),
  probe: Object.freeze({ perMinutePerUser: 10, perHourPerOrg: 60 }),
  quick: Object.freeze({ perHourPerIp: 30 }),
  export: Object.freeze({ perHourPerUser: 5 }),
  agent: Object.freeze({ heartbeatPerMinutePerAgent: 1, jobPollSecondsPerAgent: 10, resultsPerMinutePerAgent: 10, agentPollPerMinutePerAgent: 6, enrollPerHourPerIp: 10, sessionExchangePerHourPerIp: 10, rotatePerHourPerIp: 5, claimPerMinutePerAgent: 30, failPerMinutePerAgent: 30 }), // T-Q-06 Option A [DELEGATED]: agent job-poll cap 6/min/agent
  health: Object.freeze({ perMinutePerIp: 60 }),
  ai: Object.freeze({ perMinutePerUser: 1 }), // A-23: max 1 Engine B-capable request/min/user (per-isolate approximation)
});

// --- Safe ports (P4-T21 / API §10.5 as corrected) ---
// Cloud allowlist: 80, 443, 53, 110, 143, 993, 995, 8080, 8443 (pending S-1;
// until S-1 passes, TCP checks are agent-only). Removed: 22, 3306, 5432.
// Platform-prohibited: 25. Disabled pending a test plan (P4-T90, BLOCKED): 465, 587.
export const CLOUD_PORT_ALLOWLIST = Object.freeze([80, 443, 53, 110, 143, 993, 995, 8080, 8443]);
// HTTP(S) port subset, enforced in validateTargetAddress (T-HD-02 Option A
// [DELEGATED, C-SSRF-11]): HTTP(S) targets may use only 80/443/8080/8443.
// The non-HTTP ports 53/110/143/993/995 stay in CLOUD_PORT_ALLOWLIST for
// their own check types; they are not HTTP(S) ports.
export const HTTP_PORT_ALLOWLIST = Object.freeze([80, 443, 8080, 8443]);
export const CLOUD_PORT_REJECTED = Object.freeze({
  22: 'REMOVED — SSH, agent-only (A-21 / H-07)',
  25: 'REMOVED — platform-prohibited, Cloudflare forbids outbound Worker TCP on port 25 (B-DOC6)',
  3306: 'REMOVED — MySQL, agent-only (A-21 / H-07)',
  5432: 'REMOVED — PostgreSQL, agent-only (A-21 / H-07)',
  465: 'DISABLED pending a test plan (P4-T90, BLOCKED — OWNER DECISION REQUIRED)',
  587: 'DISABLED pending a test plan (P4-T90, BLOCKED — OWNER DECISION REQUIRED)',
});

// --- Retention windows (P4-T08 / A-2) ---
export const RETENTION = Object.freeze({
  RESULTS_RAW_DAYS: 7, // approved initial window; 14-day upgrade is P4-T112 (needs S-10 + owner approval)
  RESULTS_HOURLY_DAYS: 90,
  RESULTS_DAILY_DAYS: 365,
  INCIDENTS_RESOLVED_DAYS: 365, // open incidents NEVER deleted
  ALERTS_RESOLVED_DAYS: 180,
  AGENT_JOBS_COMPLETED_DAYS: 30, // D-JOB-1 pinning now applies (P4-T86, decided (a))
  AGENT_TOKENS_EXPIRED_DAYS: 30,
  ALERT_RULES_SOFT_DELETED_DAYS: 90,
  AGENTS_REVOKED_DAYS: 90,
  MEMBERSHIPS_REVOKED_DAYS: 90,
  USAGE_HOURLY_DAYS: 30,
  USAGE_DAILY_DAYS: 400, // longest retention — D-ORG-1 (a) retention wins turns on this
  ORG_SOFT_DELETED_DAYS: 90, // purge window; D-ORG-1 (a): hard delete waits for longest retention
  USER_ANONYMISE_GRACE_DAYS: 30,
  INCIDENT_PIN_AFTER_RESOLUTION_DAYS: 7, // pinned rows/jobs deleted 7 days after resolution
  // Audit retention: OWNER-RULED 2026-12-16 (Phase 8 D-P8-3, owner tap
  // 08:36 Dhaka): audit logs kept 180 days, then swept (P-11 sweeper in
  // retention.mjs). The inherited Phase 3 text (365 days) is superseded.
  AUDIT_LOGS_DAYS: 180,
  // IP retention: OWNER-RULED 2026-12-16 (D-P8-4, owner tap 08:37 Dhaka):
  // ip_address is null at collection except auth/security actions; those
  // IPs are nulled at 30 days by the same sweeper.
  AUDIT_IP_DAYS: 30,
});

// --- Quota (P4-T07) — ALL FIGURES PROVISIONAL; final numbers BLOCKED on S-11 (P4-T111) ---
// Limits are configuration data, never hard-coded constants in enforcement
// paths: the values below are the INITIAL CONFIGURATION VALUES only.
export const QUOTA_PROVISIONAL = Object.freeze({
  PER_USER_WRITE_UNITS_PER_DAY: 20000, // H-03 derived fair share: 80,000 org units / 4-member planning org
  ORG_TARGETS_HARD_CAP: 20, // (PROVISIONAL)
  ORG_WRITE_UNITS_PER_DAY: 80000, // H-03 derived: 80% of 100,000 D1 rows/day, 20% reserve; 20 cloud targets @5m steady-state = 57,600
  WARN_AT_FRACTION: 0.7, // ladder warn (T-Q-01 asserts Warning header at >=70% per P4-T07 test table)
  THROTTLE_AT_FRACTION: 0.85,
  HEADER_WARN_AT_FRACTION: 0.7, // API §8: Warning: 299 at >=70% (T-Q-01 Option A [DELEGATED])
  PAUSE_AT_FRACTION: 1.0,
  RESET_HOUR_UTC: 0, // UTC midnight; product-reset timezone is OD-13 (OPEN, M-13)
});

// --- Roles (A-25: owner/member only as designed; P4-T15) ---
export const ROLES = Object.freeze(['owner', 'admin', 'member']);


// --- Phase 6 Round 1 recorded hardening numbers (Security OD-1) ---
// Rationale: a status probe needs headers/status, not a page body. 10 s is
// the TOTAL deadline across DNS checks, redirects and body discard (not per
// hop), so a redirect chain cannot multiply the wait. Five redirects covers
// ordinary http->https/canonicalisation chains while bounding work. 64 KiB
// is ample to prove a response is streaming and detect truncation; bytes are
// counted and discarded, never stored or returned. TCP keeps the S-1 5 s
// closed-port shape. HTTP(S) ports are the check-appropriate subset only.
export const SSRF_LIMITS = Object.freeze({
  HTTP_TOTAL_TIMEOUT_MS: 10000,
  TCP_TIMEOUT_MS: 5000,
  MAX_REDIRECTS: 5,
  RESPONSE_BODY_CAP_BYTES: 65536,
  DNS_TIMEOUT_MS: 3000,
});

// --- Phase 6 Round 1 alert parameters (D-P6-15 [DELEGATED]) ---
export const ALERT_POLICY = Object.freeze({
  DEFAULT_COOLDOWN_SECONDS: 900, // 15 minutes; per-rule override retained
  FAILURE_THRESHOLD: 2,
  RECOVERY_THRESHOLD: 2,
  FLAPPING_TRANSITIONS: 3,
  FLAPPING_WINDOW_MS: 60 * 60 * 1000,
  DELIVERY_MAX_RETRIES: 3, // recorded here; external delivery is Round 2
});

// --- H-03 target/cadence policy (D-P6-9 (a) [DELEGATED]) ---
// Measured steady-state costs: cloud check 10 rows, agent check 21 rows.
// 20 cloud check-equivalents at 5 min = 20*288*10 = 57,600 rows/day.
// 13 agent check-equivalents at 5 min = 13*288*21 = 78,624 rows/day.
// A check-equivalent is 300/interval_seconds, so the documented overflow
// shape is cadence-first: 40 cloud checks @10m, 60 @15m, 120 @30m, etc.,
// without raising the 5-minute planning figure.
export const H03_POLICY = Object.freeze({
  CLOUD_CHECK_EQUIVALENTS: 20,
  AGENT_CHECK_EQUIVALENTS: 13,
  BASE_INTERVAL_SECONDS: 300,
  CLOUD_STEADY_ROWS_PER_CHECK: 10,
  AGENT_STEADY_ROWS_PER_CHECK: 21,
  ORG_WRITE_UNITS_PER_DAY: 80000,
  PLANNING_MEMBERS_PER_ORG: 4,
  WARN_AT_FRACTION: 0.7,
  THROTTLE_AT_FRACTION: 0.85,
  PAUSE_AT_FRACTION: 1.0,
});

// Exact per-API-group buckets (Security OD-2). Operation classes above can
// be stricter (login/probe/export/agent); the effective limit is the lower
// of the operation class and its API group. Auth/agent-protocol are IP/agent
// keyed because no user identity exists yet; org groups are user+org keyed.
export const API_RATE_GROUPS = Object.freeze({
  auth: Object.freeze({ perMinutePerIp: 30 }),
  users: Object.freeze({ perMinutePerUser: 120, perMinutePerOrg: 600 }),
  organizations: Object.freeze({ perMinutePerUser: 120, perMinutePerOrg: 600 }),
  projects: Object.freeze({ perMinutePerUser: 120, perMinutePerOrg: 600 }),
  targets: Object.freeze({ perMinutePerUser: 120, perMinutePerOrg: 600 }),
  devices: Object.freeze({ perMinutePerUser: 120, perMinutePerOrg: 600 }),
  checks: Object.freeze({ perMinutePerUser: 120, perMinutePerOrg: 600 }),
  measurements: Object.freeze({ perMinutePerUser: 120, perMinutePerOrg: 600, perMinutePerIp: 60 }),
  incidents: Object.freeze({ perMinutePerUser: 120, perMinutePerOrg: 600 }),
  alerts: Object.freeze({ perMinutePerUser: 120, perMinutePerOrg: 600 }),
  reports: Object.freeze({ perMinutePerUser: 60, perMinutePerOrg: 300 }),
  'agents-user': Object.freeze({ perMinutePerUser: 120, perMinutePerOrg: 600 }),
  'agents-protocol': Object.freeze({ perMinutePerAgent: 120, perMinutePerIp: 120 }),
  'usage-system': Object.freeze({ perMinutePerUser: 120, perMinutePerOrg: 600, perMinutePerIp: 120 }),
  audit: Object.freeze({ perMinutePerUser: 60, perMinutePerOrg: 300 }),
  ai: Object.freeze({ perMinutePerUser: 60, perMinutePerOrg: 300 }),
});
