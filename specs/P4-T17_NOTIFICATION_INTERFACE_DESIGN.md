# P4-T17 — Provider-Independent Notification Interface Design

**Task:** P4-T17 · **Wave:** A2 (management, notification, AI, security designs) · **Date:** 29 November 2026
**Status:** READY — design/specification only. No provider wired in, no account created, no credential stored, no live delivery, no test send.
**Authorization:** Owner approval 28 Nov 2026, Sections A/B/D/E (A-19 APPROVE); owner instruction "START PHASE 4", 29 Nov 2026 (G-7 hold superseded for START only; no gate closed; none of the 57 mandatory decisions answered by this work).
**Source decision:** A-19 (approved 28 Nov 2026).

## 0. Status and hard boundaries

- This design introduces **no new provider, no account, and no credential**. It designs the seam so a future provider plugs in without changing the alert engine, the API surface, or the UI.
- **No live notification delivery happens in Phase 4.** No Telegram message is sent, no push is delivered, no email is sent. The `/test` endpoint's live send belongs to the build phase, not to this design.
- **Gates are NOT re-graded by this document:** G-1 MET, G-2 PARTIAL, G-3 NOT complete, G-4 PARTIAL, G-5 OPEN, G-6 continuing $0 guardrail, G-7 OPEN-for-start-only.
- **All tests in this document are PLANNED, NOT RUN.** No PASS is claimed.

## 1. Principles (Notification Provider Review §6.1)

1. **The alert engine never knows a provider exists.** It produces an `AlertEvent` (alert + evidence + severity + dedup key) and hands it to the dispatcher. The dispatcher decides *which channels* get it, based on the alert rule's `notify_channel_ids_json` and the user's preferences.
2. **In-app is not a provider.** It is a database read. It can never be "down" because a provider is down, and it can never be disabled by a provider failure. **Every alert exists in-app whether or not any off-site channel is configured.**
3. **A channel that is not configured is not attempted.** No silent fallback to a different channel, no fallback to a shared FS AI sender, no "send anyway" path. An unconfigured channel returns `NOT_CONFIGURED` and the attempt is logged, not retried.
4. **No channel may invent a message.** The message body is rendered **once** from the alert + evidence (title, target, threshold, current value, samples, source, method, time) and the same rendered body goes to every channel, truncated per channel limit (Telegram 4,096 chars; email no practical limit; push ~title + short body). No channel-specific embellishment.
5. **Credentials are never in the frontend, never in `config_json`, never in a URL the user can see.** The Telegram bot token is write-only at creation and never returned (API §7.10). The same rule applies to any future email API key: stored encrypted server-side (Worker secret / encrypted D1 field per DB §6.15), referenced by channel ID only.
6. **Every send is budgeted before it is attempted.** The dispatcher checks the provider's daily budget (own counter in `usage_metrics`, not the provider's dashboard) before calling out. Over budget ⇒ the attempt is recorded as `QUOTA_EXCEEDED`, the alert stays in-app, and the user sees "Email alerts paused for today — daily limit reached" in the Notification Center. Never a surprise charge, never a silent drop.
7. **Delivery is at-most-once per alert per channel.** Dedup key + idempotency: re-firing while an alert is open updates `last_fired_at` / `dedup_count` in-app and sends nothing new until the cooldown expires and the alert is still open. Recovery sends exactly one notification per channel.

## 2. Channel registry

| Channel type | Status | Provider | Config stored | Credential |
|---|---|---|---|---|
| `in_app` | **Active (no provider).** Always available, signed-in users only. | None — D1 read. | Enabled/disabled per user (default on). | None. |
| `browser_push` | **Designed, implementation pending spike.** | None — Web Push/VAPID standard; vendor push services deliver. | Push subscription (endpoint + `p256dh` + `auth` keys) per device, stored server-side. | VAPID private key (server secret, one per product, never per user). |
| `telegram` | **Active (user-authorised)** in the design; build is Phase 6. | Telegram Bot API (user's own bot). | `chat_id` in `config_json`. | Bot token, write-only at creation, encrypted at rest, never returned. |
| `email` | **RESERVED — not creatable.** The API must reject `channel_type: "email"` with `422` + "Email notifications are not available yet" until a provider passes verification and the owner approves it. The adapter interface is defined (§3) but no adapter is implemented. | TBD (candidate: Resend — leading candidate, NOT selected; P4-T18 investigation line (i) only). | Future: `from_address` (verified domain), `to_address` (user's account email). | Future: provider API key, Worker secret, sending-scope only. |
| `sms` | **RESERVED — not creatable.** Same `422` rejection. No adapter interface is defined for SMS in this phase; defining it is part of the future paid-SMS decision. **No free SMS sender exists** (Provider Review §3). | None. | None. | None. |

This matches API §7.10's channel list (`in_app` | `browser_push` | `telegram`) exactly — **no endpoint change is needed for this design**. Adding `email` later is a schema + API change that needs its own owner approval.

### 2.1 What "active" means per channel (and what it does not)

- `in_app` active means: alerts are rows in `alerts`/`incidents` and the Notification Center reads them. No provider, no delivery attempt, no receipt.
- `telegram` "active" in the registry means: the channel type is adopted in the design (DB §6.15, API §7.10) and its credential handling is specified (§5). The **build** is Phase 6 (P4-T129) after the official-docs free-status check (C-14). No Telegram message is sent in Phase 4.
- `browser_push` "designed-pending-spike" means: the interface and config shape are specified here, but the channel cannot be built or promised until spike S-7 passes (P4-T119, BLOCKED — MEASUREMENT REQUIRED). If S-7 fails, the fallback is in-app + Telegram and nothing is promised.

## 3. The adapter interface (pseudo-spec, not code)

One interface; every off-site channel implements it; in-app does not (it is a read, not a send).

```
interface NotificationChannelAdapter {
  channel_type: "browser_push" | "telegram" | "email";   // "sms" only if a future decision adds it
  // Capabilities the dispatcher reads before attempting a send:
  max_body_chars: number;            // telegram 4096; email effectively unlimited; push ~ short
  requires_user_opt_in: boolean;     // always true for every off-site channel
  cost_per_message: "free" | "paid"; // "paid" adapters are rejected by the dispatcher unless a paid-budget flag exists (none exists now)
  daily_budget: number | null;       // provider daily cap, enforced locally before sending (Resend 100, Brevo 300, telegram/push null)
  // Lifecycle:
  verify(config) -> { ok, verified_at | error };   // the /test endpoint: sends a test message, sets verified_at on success
  send(event: AlertEvent, rendered: RenderedMessage) -> DeliveryReceipt;
  // No adapter may read alerts, list users, or touch any table except its own delivery log.
}

interface DeliveryReceipt {
  channel_id: string;
  alert_id: string;
  status: "delivered" | "failed" | "rate_limited" | "quota_exceeded" | "not_configured";
  provider_message_id: string | null;   // e.g. Telegram message_id, Resend email id — for tracing only
  error_code: string | null;            // provider error verbatim (e.g. Telegram 429 + retry_after; Resend 403 validation_error)
  attempted_at: number;                 // epoch ms
  next_retry_at: number | null;         // only for rate_limited, from the provider's retry_after; max 3 retries
}
```

### 3.1 Dispatcher rules (binding)

- An alert is eligible for off-site delivery **only if**: the incident/threshold breach is confirmed (2-failure rule), the alert passed dedup + cooldown, the channel is `enabled` **and** `verified_at` is set (test message succeeded), and the user has not muted the rule/channel.
- Sends are attempted in channel order: `browser_push`, then `telegram`, then `email` (when it exists). Order is about latency, not priority — a failure on one channel never blocks the next, and never falls back to a different channel than the user configured.
- A `rate_limited` receipt is retried **at most 3 times**, respecting the provider's `retry_after`; after 3 failures the receipt is `failed` and the alert stays in-app with a visible "delivery failed" note. **No retry storm, ever.**
- A `quota_exceeded` receipt is **not retried the same day**. The dispatcher stops attempting that channel for all users until the next UTC-midnight reset and shows the quota state in Settings + a dashboard banner (same pattern as the quota fallback ladder).
- The dispatcher never sends a message whose only content is a provider error, and never sends the same alert twice to the same channel (idempotency on `alert_id + channel_id + dedup_key`).

## 4. What is stored vs what is sent

| Data | Stored? | Where | Sent to a provider? |
|---|---|---|---|
| Alert + evidence (title, target, threshold, current value, samples, source, method, timestamps) | Yes | `alerts` (`evidence_json`), `incidents` | Yes — the rendered message body is derived from this and sent to the configured channel only. No other user data is included. |
| Rendered message body | Yes, as the alert's `message` field | `alerts.message` | Yes — verbatim to the channel. |
| Delivery receipt (status, provider message id, error, timestamps, retry count) | Yes | Delivery log — **storage question open, see §4.1**: either a `notification_deliveries` table (19th table, needs owner approval) or rows in `audit_logs` (already exists). Minimum viable: `audit_logs` with action `notification.delivery` — no new table until the volume justifies it. | No — receipts are internal. Only the provider's own message id is stored. |
| User's email address (account email) | Yes | `users.email` (already exists) | Only to the email provider, only when the user enabled the email channel, only the user's own address. Never to another user's channel, never in bulk. |
| User's phone number | **No — not collected.** No phone-number field exists in the schema, and none is added in this design. | — | Never. |
| Telegram `chat_id` | Yes | `notification_channels.config_json` | Yes — to Telegram, as the destination of the user's own alerts. |
| Telegram bot token / email API key / VAPID private key | Yes, encrypted | Server-side secret store / encrypted field (per API §7.10: token write-only, never in `config_json`, never returned) | Only to the provider it belongs to, only over HTTPS, only from the Worker. Never in the frontend, never in a URL the user sees. |
| Push subscription (endpoint + keys) | Yes | Server-side (table TBD in the push spike — likely `notification_channels.config_json` per device, or a subscriptions table) | The endpoint URL is the browser vendor's push service; the encrypted payload goes there. The user's alert content is encrypted end-to-end to the browser (RFC 8291); the push service sees only the endpoint, not the content. |
| Consent / opt-in record | Yes | Channel row (`enabled`, `verified_at`, `created_at`) + `audit_logs` (`notification_channel.create` / `.test`) | No. |
| Unsubscribe record (email, future) | Future | When email exists: a per-user unsubscribe flag + the `List-Unsubscribe` header on every alert email (Resend's ToS requires an unsubscribe path for `/emails` sends). | The unsubscribe link itself is the only per-recipient URL. |
| Provider dashboard data (opens, clicks) | **No.** NetMonitor does not enable open/click tracking on alert emails (privacy + no need). If a provider enables it by default, it must be switched off at configuration. | — | — |

**Retention:** delivery receipts follow the same retention as `audit_logs`; alert rows follow the incident/alert retention already specified. No provider data is retained beyond what tracing needs.

### 4.1 Delivery-receipt storage — open point (not decided here)

The Provider Review (§6.4) does **not** decide between a `notification_deliveries` table (19th table — needs owner approval like `ai_explanations`) and `audit_logs` rows. This design records the options and the minimum viable path (`audit_logs`, action `notification.delivery`) but **creates no table and writes no migration**. Deciding the table is a future owner decision; it is not smuggled in through this design.

## 5. Credentials and channel rows (DB §6.15; API §7.10)

`notification_channels` columns: `id` (`nch_…`), `organization_id`, `channel_type` (`in_app` | `browser_push` | `telegram` — email/SMS are **not** in this enum), `name`, `config_json` (NOT NULL DEFAULT `'{}'` — `browser_push`: `{"endpoint":…, "p256dh":…, "auth":…}`; `telegram`: `{"chat_id":…}`; `in_app`: `{}`), `bot_token_ciphertext` (Telegram only — AES-256-GCM under a key held in a Worker environment secret, never in D1, never in the frontend; null for other channel types; **if the encryption key is unavailable, Telegram channels cannot be created — the API returns `503`, it does not store the token in plaintext**), `enabled`, `verified_at` (set when a test notification succeeds; **unverified channels never receive real alerts**), `created_by_user_id`, `created_at`, `updated_at`.

Channel endpoints (API §7.10): create (admin+; Telegram token supplied once in write-only `bot_token`, never stored in `config_json`, never returned; `503` if encryption unavailable), list (admin+; never returns tokens or push secrets), PATCH name/enabled (admin+), DELETE (admin+; credentials **hard-deleted immediately**; audit row records the deletion), `/test` (admin+; sends a test notification, sets `verified_at` on success; `502` on delivery failure with the reason in `error.message`).

Security §8.6: the bot token / chat ID is stored hashed or in a secrets store — never in plaintext in an ordinary D1 field and never in the frontend. Alert text sent to Telegram contains the target name, status, and timestamp — the minimum needed to act. No SNMP credentials, agent tokens, or PCAP content. The user can disconnect the channel at any time; disconnection revokes the linkage server-side and is audited. **Email/SMS are not added until a reliable free option is verified — a notification channel that has not been verified must not be offered, even if a library for it exists.**

## 6. Quota guard for a future email adapter (design, not implementation)

- The dispatcher holds a **platform-wide daily email budget** equal to the provider's free daily cap (Resend 100, Brevo 300) **minus a safety margin (proposed 10%: budget 90 for Resend, 270 for Brevo — owner decision at adoption time)**.
- Sends are counted in `usage_metrics` (existing table) as they are attempted, not as the provider reports them.
- Allocation is first-come, first-served across users with a **per-user daily cap (proposed: no user receives more than 10 alert emails/day — owner decision at adoption time)** so one user's outage storm cannot consume the whole platform budget.
- When the platform budget is exhausted: email attempts stop, receipts are `quota_exceeded`, the Notification Center shows "Email alerts paused for today — daily limit reached. Alerts are still shown here." and normal service resumes at the next UTC-midnight reset automatically. **No paid overage is ever enabled.**
- This guard is what makes a 100/day free tier survivable. Without it, Resend's cap is a liability; with it, it is a manageable constraint.
- **Both numbers in this section are PROPOSED, not approved.** Neither the 10% margin nor the 10/day per-user cap is an owner decision. Do not present either as a limit the platform guarantees.

## 7. Notification behaviour WITHOUT email or SMS (the behaviour that ships)

### 7.1 What the user sees

**Notification Center (header bell + dedicated view):** content is derived from live state only (active incidents, fired alerts, agent-offline events, quota warnings, expiry warnings). Nothing is invented; an empty state says "No notifications". Unread state is a red **dot**, not a count. "Mark all read" clears the dots; a dot returns only when a **new** event arrives. Each item links to its evidence (incident timeline, alert with `evidence_json`, target, quota page). Severity shown is the alert/incident severity.

**Settings → Notifications** — three channel rows plus two honest "not available" rows, with this exact copy:

- **In-app — On.** "Alerts always appear in the Notification Center. No setup needed."
- **Browser push — Off / Not set up / On.** Before the spike passes: "Browser push is not set up yet." After: opt-in toggle + "Test push" button. Permission is requested only when the user taps the toggle, never on page load.
- **Telegram — Off / Not set up / On.** Setup copy: "Create a bot with @BotFather, start it, paste your bot token and chat ID. Your token is stored encrypted and never shown again." Plus a "Send test message" button (the API `/test` endpoint; sets `verified_at` on success).
- **Email — Not available yet.** Exact copy: "Email notifications are not available yet — in-app, browser push, and Telegram are available. Email will be added when a reliable free sender is verified." No email field, no "coming soon" date, no provider name.
- **SMS — Not available.** Exact copy: "SMS notifications are not available. Alerts are delivered in-app, by browser push, and by Telegram." No phone-number field.

Per-rule controls: each alert rule shows its channels, cooldown, and a mute toggle. Muting a rule stops delivery for that rule only; the underlying incident/alert data is still recorded and still visible in-app. A "Notification history" view lists past alerts with their delivery state per channel (delivered / failed / not configured).

### 7.2 What happens when an alert fires (no email/SMS)

1. The monitoring engine confirms the breach (2 consecutive failures) and creates/updates the incident + alert (dedup + cooldown applied).
2. The alert row is written to `alerts` (in-app state). **At this point the user is already "notified"** — the bell gains a red dot and the item appears in the Notification Center.
3. The dispatcher attempts off-site channels the user configured and verified, in order browser push → Telegram. Each attempt produces a delivery receipt (§3).
4. If **no** off-site channel is configured, nothing else happens and nothing is shown as an error. The alert is fully served by in-app. A one-time, dismissible hint may say "Tip: connect Telegram or turn on browser push to get alerts when this tab is closed." — dismissible, never reappearing after dismissal.
5. If an off-site channel is configured but delivery fails (Telegram 429, push subscription expired/gone — HTTP 410), the receipt is recorded, the in-app item gains a small "Telegram delivery failed — tap to retry" affordance, and the failure is visible in Settings → Notifications for that channel (provider error in plain language). The channel is **not** silently disabled; it is marked "needs attention" and the user re-tests it.
6. **Recovery notification:** when the target recovers, one recovery item appears in-app and one message goes to each configured channel ("[Recovered] example.com is back up — down 14 minutes"). Exactly one per incident per channel.

### 7.3 Quick Tools (no account) and session/offline behaviour

- Quick Tools: no alerts, no notification channels, no Notification Center history. Alert configuration is not presented to a signed-out user as if available ("Create a free account to get alerts").
- In-app notifications are **cloud state** (signed-in users): they survive reload, browser close, and device change, because they are rows in `alerts`/`incidents`, not browser storage.
- Browser push is the only channel that reaches a user with the tab closed; Telegram reaches them anywhere Telegram runs. If neither is configured, alerts wait in-app until the user next opens the dashboard — this limitation is stated honestly in Settings, not hidden.
- Browser offline events are browser events, not alerts: going offline does not create an incident or a notification.

### 7.4 Deliberately NOT in this behaviour

- No digest/summary email (no email exists). No "daily summary" notification is invented.
- No sound/vibration settings beyond what the browser/OS provides for push notifications.
- No notification to anyone except the user(s) of the organisation that owns the alert (tenant-scoped; no cross-tenant delivery, ever).
- No marketing, product-news, or upsell notification of any kind. The Notification Center carries alerts and quota/expiry warnings only.

## 8. FK-34 / FK-40 scope risk — recorded wherever alert-rule work is touched

This design touches alert-rule scope directly: the dispatcher reads `alert_rules.notify_channel_ids_json` and the rule's `target_id` / `check_id` to decide what gets delivered where.

- **Bare SET NULL would widen alert-rule scope:** DB §6.13 — null `target_id` means the rule "applies to all targets of the organization"; null `check_id` means the rule "applies to all checks of the matching type on the target(s)". A bare `ON DELETE SET NULL` on either column would silently widen a rule the user configured narrowly — firing alerts **and notifications** the user never configured, to channels the user never chose for that scope.
- **No rule in this design assumes SET NULL.** Safe options on record (P4-T84, BLOCKED — OWNER DECISION REQUIRED, D-RULE-1): (a) RESTRICT [recommended] vs (b) SET NULL + auto-disable the rule (with audit row and re-enable path) vs (c) CASCADE. Bare SET NULL must not be adopted. FK-34 (`alert_rules.target_id`) and FK-40 (`alert_rules.check_id`) are BLOCKED owner decisions (P4-T66/P4-T67); until answered, the default is NO ACTION / RESTRICT-equivalent and no migration may declare any action.
- Consequence for this interface: until FK-34/FK-40 + D-RULE-1 are answered, a target/check delete that is blocked by RESTRICT leaves its alert rules intact (rules are not silently widened and their channel selections are not silently re-scoped). The dispatcher never re-scopes a rule on its own.

## 9. Resource / cost impact — $0

Documentation/design work only. No paid service, no card, no subscription, no production resource consumed. Design work consumes 0 Neurons (no model call). Binding free-tier limits (design constraints, not targets): **Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day.** Notification delivery, when built, is bounded by the quota guard (§6) and by `usage_metrics` counting — a Telegram/push send is a Worker request against the 100,000/day account-wide budget, and a delivery receipt is a D1 row write against the 100,000/day budget. No paid overage ever (pause-not-pay). No phone numbers are stored, so no SMS cost surface exists at all.

## 10. Test requirements — PLANNED, NOT RUN

Interface contract tests (part of the 50 planned tests, auth/quota families, P4-T13); **no live delivery tested**; no PASS claimed:

- Registry: `channel_type: "email"` and `"sms"` creation → `422` with the "not available yet" message; `in_app`/`browser_push`/`telegram` creation follows API §7.10.
- Adapter contract: every off-site channel implements `verify`/`send` and returns a `DeliveryReceipt` with the five statuses; `cost_per_message: "paid"` adapters are rejected by the dispatcher (none exists now).
- Dispatcher: eligibility gate (2-failure confirmation, dedup + cooldown, `enabled` + `verified_at`, not muted); channel order browser_push → telegram → email; failure on one channel never blocks the next; no fallback to an unconfigured channel; at-most-once per alert per channel (`alert_id + channel_id + dedup_key`).
- Retries: `rate_limited` retried at most 3 times respecting `retry_after`, then `failed` with a visible in-app note; `quota_exceeded` not retried the same day; channel stops for all users until UTC-midnight reset.
- Credentials: token never returned by any endpoint; never in `config_json`; `503` when encryption is unavailable (no plaintext storage); channel delete hard-deletes credentials immediately with an audit row.
- Tenant isolation: no cross-tenant delivery, ever (T-ISO family); a channel row of org B is never readable or usable from org A.
- Quota guard: platform budget = provider cap minus 10% margin (proposed figures only — test asserts the *mechanism*, not the unapproved numbers); per-user cap proposed 10/day (test asserts the mechanism with a configurable value).
- UI copy: the exact "Email — Not available yet" and "SMS — Not available" strings of §7.1; no email field, no phone-number field, no provider name, no "coming soon" date.

## 11. Open points

| # | Point | Blocking ID / status |
|---|---|---|
| OP-1 | Browser push build — needs S-7 (which free Web Push/VAPID mechanism delivers end-to-end from the Worker, no paid relay). No push promise until S-7 passes. | BLOCKED — MEASUREMENT REQUIRED (P4-T119, S-7; build deferred P4-T130, Phase 6). |
| OP-2 | Telegram build — after the official-docs free-status check (C-14). | DEFERRED to Phase 6 (P4-T129). |
| OP-3 | Email provider selection — Resend is the leading candidate, NOT selected; investigation line (i) only (P4-T18). Account + DNS + live test sends need A-18 line (ii). | BLOCKED — OWNER DECISION REQUIRED (P4-T92). |
| OP-4 | Quota-guard numbers: 10% margin and per-user 10/day are PROPOSED, not approved. | Owner decision at adoption time (A-19 / Provider Review §6.5). |
| OP-5 | Delivery-receipt storage: `notification_deliveries` 19th table vs `audit_logs` rows. Minimum viable is `audit_logs`; the table needs owner approval. | Future owner decision; not decided here. |
| OP-6 | FK-34 / FK-40 + D-RULE-1 (alert-rule scope on parent delete). | BLOCKED — OWNER DECISION REQUIRED (P4-T66/P4-T67/P4-T84). |
| OP-7 | SMS: no free sender exists; no adapter interface defined. | STOPPED / deferred (P4-T149 is a paid-resource stop; Provider Review §3.5). |

## 12. Traceability

| Design clause | Source |
|---|---|
| §1 principles 1–7 | Provider Review §6.1; A-19 |
| §2 channel registry (statuses, 422 for email/sms) | Provider Review §6.2; A-19; API §7.10; DB §6.15 |
| §2.1 telegram build Phase 6 after C-14; browser push pending S-7 | Register P4-T17; P4-T129; P4-T119 |
| §3 adapter interface + DeliveryReceipt + max 3 retries | Provider Review §6.3; A-19 |
| §3.1 dispatcher rules (eligibility, order, retry, quota stop) | Provider Review §6.3 |
| §4 stored-vs-sent table; no phone numbers; open/click off | Provider Review §6.4 |
| §4.1 receipt storage open (19th table vs audit_logs) | Provider Review §6.4 |
| §5 credential handling; 503 if encryption unavailable; hard-delete on channel delete | DB §6.15; API §7.10; Security §8.6 |
| §6 quota guard (cap minus 10%, per-user 10/day proposed) | Provider Review §6.5; A-19 |
| §7 behaviour without email/SMS; exact UI copy | Provider Review §7.1–§7.5 |
| §8 FK-34/FK-40 scope risk; bare SET NULL forbidden | Register §7, P4-T66/P4-T67/P4-T84; DB §6.13 |
| §9 $0 + free-tier limits | Register P4-T17; Impl. Plan §A.5 |
| §10 test families | Test Plan (P4-T13); Provider Review §6–§7 |

*— End of P4-T17 design —*
