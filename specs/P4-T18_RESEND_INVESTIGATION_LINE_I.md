# P4-T18 — Resend Investigation, Line (i) ONLY

- **Task ID:** P4-T18
- **Source decision:** A-18 line (i) (owner approval 28 Nov 2026; "START PHASE 4" 29 Nov 2026)
- **Scope:** Investigation ONLY — compatibility check, DNS-requirements review, SPF/DKIM/DMARC configuration instructions, Worker-compatibility assessment (documentation-level), free-tier limits check.
- **Date of investigation:** 29 Nov 2026 (checked 28 Nov 2026 ~23:10–23:15 UTC; 29 Nov 2026 ~05:10–05:15 +06 Dhaka)
- **Cost of this work:** $0. No account created, no card used, no purchase, no trial, no DNS change, no email sent, no production file touched, no measurement spike run.
- **Status:** DONE (line (i) documentation only). Line (ii) is NOT done — see §8.

## Verdicts (one line each)

1. **Free tier — CONFIRMED, unchanged since the 27 Nov 2026 review:** $0/mo, free-forever, **3,000 emails/month, 100 emails/day (UTC calendar day), 3 verified domains, 3 inboxes, 30-day data retention, 1 webhook endpoint**. No overage is possible on Free: pay-as-you-go is opt-in and paid-plans-only; over the limit, sends stop with `429 daily_quota_exceeded` / `monthly_quota_exceeded` and Resend does not queue or retry. The 100/day cap — not the 3,000/month cap — is the binding constraint.
2. **Worker compatibility — COMPATIBLE at documentation level:** Resend is a plain HTTPS REST API (`POST https://api.resend.com/emails`); Cloudflare's own Workers tutorial sends email from a Worker with the Resend SDK, and the same call works as a bare `fetch()` with no dependency. The live proof (CPU time inside the 10 ms budget, SDK-vs-`fetch` behaviour) is a measurement and belongs to line (ii) — it is NOT claimed here.
3. **DNS requirements — REVIEWED:** a sending domain needs DKIM + SPF (return-path) records copied exactly from the Resend dashboard Records tab; DMARC is added after verification and is NOT required to verify or send. Without a verified domain, sending is restricted to `onboarding@resend.dev` → the account owner's own email only (any other recipient: 403).
4. **Provider selection — NOT DECIDED:** Resend remains the **leading candidate, NOT selected**. Selection (OA-2) needs a separate later approval after all five C-12 steps pass. If any line (ii) step fails, fall through to Brevo, then Mailgun, in that order.

---

## 1. Free tier — exact current limits

Read directly from Resend's own pricing page and quotas documentation on 28 Nov 2026 23:10 UTC.

| Item | Free plan (current) | Source |
|---|---|---|
| Price | $0 / month, free-forever plan (FAQ: "No [free trial], but we provide a free-forever plan") | pricing |
| Transactional emails | **3,000 / month, 100 / day** | pricing; quotas |
| Daily quota window | UTC calendar day (00:00–24:00 UTC), resets midnight UTC — NOT a rolling 24 h window | quotas |
| What counts | Sent AND received emails count; each `To`/`Cc`/`Bcc` recipient counts as one email; inbound emails count; test sends to `delivered@resend.dev` etc. also count | quotas; pricing FAQ |
| Verified domains | **3** | pricing; quotas |
| Inboxes | **3** | pricing; quotas |
| Marketing emails | Unlimited emails to up to **1,000 contacts / month** (separate from the transactional quota) | quotas |
| Data retention | **30 days**, all plans | pricing; quotas |
| Webhook endpoints | **1** | pricing |
| Automation runs | 10,000 / month included | pricing |
| AI credits | 5 / month | pricing |
| Support | Ticket support | pricing |
| Open/click tracking | Included on Free (per-domain setting) | pricing FAQ |
| Rate limit (API) | **10 requests / second per team**, all plans, no burst allowance; 11th request in a window → `429`; IETF rate-limit headers returned | quotas; rate-limit |
| Batch API | Up to **100 emails in one request**; one batch request counts as one request against the rate limit | quotas; pricing FAQ |
| Bounce-rate ceiling | Must stay under **4%**; above it, sending may be temporarily paused | quotas |
| Spam-rate ceiling | Must stay under **0.08%**; above it, sending may be temporarily paused | quotas |
| Uptime SLA | None on Free (99.99% SLA is Enterprise-only) | pricing |

### What happens at the limit (hard stop vs overage)

- **Hard stop, no billing path on Free.** The pricing FAQ: "If you don't enable pay-as-you-go and exceed your plan limits, you will be notified and given the option to upgrade to a higher plan." The quotas page: "Overages are off until a team admin turns on **Transactional pay-as-you-go** on the Usage page. While they are off, sending stops at your monthly quota until the next billing cycle." Pay-as-you-go (overage $0.90 / 1,000 emails, billed in 1,000-email buckets) is available to **paid subscriptions only** — the pricing page states this explicitly under "Pay-as-you-go". A Free account therefore **cannot be billed**: there is no automatic charge, no card-on-file overage, no silent upgrade.
- **API behaviour at the quota:** `429` with `daily_quota_exceeded` or `monthly_quota_exceeded`. "Resend doesn't queue or retry that email. You can send it again after the quota resets or after you upgrade your plan." (quotas page). The application must therefore treat a quota `429` as "defer, do not retry blindly" — the provider-independent interface's `quota_exceeded` receipt and the A-19 quota guard (platform daily budget = provider cap minus 10% margin → **90/day for Resend**) exist for exactly this.
- **Rate-limit behaviour:** `429` with `retry-after` / IETF `ratelimit-*` headers. The batch API is the documented escape hatch for bursts (100 emails per request).

### Free tier without a card

- **UNVERIFIED from official docs.** The pricing page text read on 28 Nov 2026 does **not** state "no credit card required" anywhere; its payment FAQ only says "We accept all major credit cards" (in the context of paid plans). Multiple secondary sources state no card is needed to sign up for Free, and the 27 Nov 2026 pre-Phase 4 review recorded "no card" as confirmed from the pricing page — that reading is **not reproducible from the pricing-page text I read today**, so the claim is downgraded here to SECONDARY, not official. **Line (ii) step 1 must record whether a card is requested at signup; if a card is requested to unlock real sending, that fails the $0-first rule and the candidate is rejected** (per review §5.1 step 1).
- No free trial exists; the Free plan is the entry point (not a time-limited trial).

### Paid step (for context only — not a recommendation)

Pro $20/mo for 50,000/mo, no daily limit, 10 domains, 5 webhook endpoints; Scale $90/mo for 100,000/mo; overage $0.90/1,000 on paid plans only. There is **no plan between Free and Pro** (pricing FAQ). No purchase is authorised; this is listed only so the cost cliff is visible.

### Contacts / audiences

Transactional sending (`/emails` API) has **no contacts concept** — it sends to any email address and each recipient counts against the transactional quota. Contacts/audiences apply only to marketing (Broadcasts): Free allows unlimited marketing emails to up to 1,000 contacts/month. NetMonitor needs transactional email only (verification + alerts); the marketing allowance is irrelevant to the design.

---

## 2. Worker compatibility — documentation-level assessment

### Verdict: COMPATIBLE (documentation level). Live proof deferred to line (ii).

**Evidence FOR compatibility (official):**

1. **Cloudflare's own Workers tutorial, "Send Emails With Resend"** (developers.cloudflare.com, updated 2026-06-09) teaches exactly this integration: create a Worker, add a domain to Resend, `npm i resend`, `import { Resend } from "resend"`, `resend.emails.send(...)` inside the Worker's `fetch` handler, and store the key with `npx wrangler secret put RESEND_API_KEY`. Cloudflare documents the SDK path as working in Workers. No Node.js compatibility flag or shim is mentioned in the tutorial.
2. **Resend's API is plain HTTPS REST.** The send-email reference documents `POST https://api.resend.com/emails` with `Authorization: Bearer re_…`, `Content-Type: application/json`, and a JSON body (`from`, `to[]`, `subject`, `html`/`text`). Any runtime with `fetch()` can call it — no Node.js APIs are required. Resend's own docs give a `curl` equivalent, which is the same call a Worker makes with `fetch()`.
3. **Multiple independent implementations** use bare `fetch()` from Workers against `api.resend.com/emails` (secondary sources, e.g. a Workers + Resend transactional-email guide and a production migration write-up). These corroborate, but do not replace, the official tutorial.
4. **Key handling fits the Workers model:** the API key is a Bearer token held as a Worker secret (`env.RESEND_API_KEY`), never in code or the frontend — exactly the pattern the A-19 interface requires (credentials encrypted server-side, never in `config_json`).

**Two integration paths (both documentation-supported):**

| Path | What it is | Documentation status |
|---|---|---|
| A. Official SDK (`npm i resend`) | `new Resend(env.RESEND_API_KEY)` → `resend.emails.send({...})` | **Officially documented by Cloudflare** for Workers (tutorial above). Note: the `react` email-body option is Node.js-SDK-only and is NOT needed — NetMonitor sends `html`/`text`. |
| B. Direct `fetch()` (no dependency) | `fetch("https://api.resend.com/emails", {method: "POST", headers: {Authorization: "Bearer …", "Content-Type": "application/json"}, body: JSON.stringify({...})})` | **Documented by Resend's REST API reference** (endpoint, headers, body). Zero dependencies, smallest bundle, no runtime-compat question at all. |

**One conflicting secondary claim — flagged, not resolved:**

- A secondary migration write-up claims "The Resend SDK pulls in Node.js-specific dependencies that don't run in the Workers runtime" and recommends direct `fetch()`. This **conflicts** with Cloudflare's official tutorial, which uses the SDK in a Worker. The claim is UNVERIFIED (no version, no error, no bundle analysis cited). It does not change the verdict — path B (`fetch`) works regardless — but **line (ii) must test both paths**: (a) `npm i resend` import in a Worker, (b) direct `fetch()`, and record which one is adopted and why. Do not adopt the SDK on the tutorial alone, and do not reject it on the blog claim alone.

**API details relevant to the Worker design (from the send-email reference, updated 2026-11-27):**

- `from` is required, format `Name <email@domain>` (friendly name + angle brackets).
- `to` is required, string or array, **max 50 recipients per request**; each recipient counts separately against the quota.
- `subject` required; `html` and/or `text` body (if `text` is omitted, HTML is used to generate plain text).
- Attachments max **40 MB per email** after Base64 encoding — irrelevant for NetMonitor (no attachments planned).
- **Idempotency-Key header:** unique per request, expires after **24 hours**, max 256 characters; same key + same payload returns the original response without resending; same key + different payload returns `409`. This is the mechanism the A-19 interface's retry rule (max 3 retries) must use to avoid duplicate alert emails.
- Response on success: `200` with `{ "id": "<email-id>" }` — the `id` is what `DeliveryReceipt.provider_message_id` stores.
- Error codes: `400` invalid parameters, `401` missing API key, `403` invalid API key / unverified domain, `404` not found, `429` rate limit or quota exceeded, `5xx` server error. A `403 validation_error` "The domain is not verified" means the `from` domain is not verified; a `403` "You can only send testing emails to your own email address" means the sandbox restriction applies (see §3.4).

**CPU budget note (no measurement claimed):** Cloudflare's Workers limits page (updated 2026-11-25) confirms Free = 100,000 requests/day and **10 ms CPU time per request**, and that **waiting on network requests (such as `fetch()` calls) does NOT count toward CPU time**. A Resend send is therefore mostly network wait, not CPU — but the actual CPU consumed by JSON serialisation, header handling and response parsing in the NetMonitor Worker is **UNMEASURED**. The line (ii) spike (A-18 line (ii), P4-T92) must measure it; this report claims no CPU number.

---

## 3. DNS requirements review

### 3.1 What Resend requires for a sending domain

From Resend's "Add and verify a domain" documentation (updated 2026-11-20) and the Cloudflare tutorial:

1. **You must own the domain** (or subdomain). Resend: "Before you can send or receive emails with Resend, you must have a verified domain associated with your account." If no domain is owned, one must be purchased from a registrar first — **no purchase is authorised by line (i)**.
2. **Add the domain in Resend** (Dashboard → Domains → Add Domain; or via API / CLI / MCP server). Enter the domain or subdomain, **choose a region** (closest to the majority of recipients). Regions documented: `us-east-1`, `eu-west-1`, `sa-east-1`, `ap-northeast-1`. The region is baked into the MX host value.
3. **Publish the records Resend generates** (Dashboard → Records tab). The exact values are **generated per domain** — copy-paste them; never copy sample values from documentation. Resend: "These records must match exactly what Resend generated."
4. **Verification status** progresses `not_started → pending → verified`. Usually verifies within **15 minutes** of adding the records; DNS propagation can take up to **72 hours**. If not verified after 72 hours, use the dashboard's **Restart verification** button. Resend provides a `dns.email` tool to check public visibility of the records.
5. **DMARC is a separate step AFTER verification** — it is not part of verification and not required to send.

### 3.2 The record set (shapes, not values — values come from the dashboard)

| # | Type | Host (name) | Value (shape — copy the real value from the Records tab) | Purpose |
|---|---|---|---|---|
| 1 | TXT | `resend._domainkey` (under the sending domain; e.g. `resend._domainkey.notifications.example.com` for a subdomain) | `p=<long public key generated by Resend>` (1024-bit DKIM key; no `v=DKIM1` prefix; single `p=…` string) | **DKIM** — signs every outbound email so receivers can verify it came from this domain. Signs with `d=<sending domain>`, so DKIM aligns strictly for DMARC. |
| 2 | TXT | `send` (the return-path subdomain, e.g. `send.example.com`; customisable under Advanced options) | `v=spf1 include:amazonses.com ~all` | **SPF** — authorises Amazon SES infrastructure (which Resend sends through) to send mail for the return-path subdomain. |
| 3 | MX | `send` (same return-path subdomain) | `feedback-smtp.<region>.amazonses.com`, priority **10** | **Return path / bounces** — routes bounce and complaint feedback back to Resend so it surfaces as events instead of vanishing. |
| 4 | TXT | `_dmarc` (under the sending domain) | `v=DMARC1; p=none;` (optionally `rua=mailto:<address>` for aggregate reports) — **added by the owner, not generated by Resend** | **DMARC** — tells receivers what to do when SPF/DKIM alignment fails; `p=none` is monitor-only (blocks nothing). See §3.3. |

**Variant to expect:** Resend's docs note that **domains created after August 2026 may show CNAME records instead** of the TXT/MX pair for the return path (e.g. CNAMEs for `send.<domain>` and a sibling such as `rsend.<domain>`). Older domains may instead show three SES Easy-DKIM CNAMEs (`<random>._domainkey` → `<random>.dkim.amazonses.com`). The Records tab is authoritative: **copy whatever it shows**. If a CNAME is shown, do **not** proxy it (Cloudflare orange cloud OFF) or verification will fail.

**Other rules from the docs:**

- Send from a **subdomain** (e.g. `notifications.example.com`) rather than the root domain, to protect the root domain's sender reputation. Each subdomain is added and verified **individually**; if only a subdomain is verified, mail must be sent from an address **at that subdomain**, not the root (a mismatch returns a `403` domain-mismatch error).
- **One DMARC record per domain maximum.** Check for an existing `_dmarc` record before adding one (some registrars create one automatically).
- **Do not put SPF content in the DKIM record** and do not add a Resend `include:` to the root domain's SPF — the SPF record lives on the `send` subdomain only; a root-domain include buys nothing and burns one of the 10 SPF DNS lookups.
- DKIM keys are **1024-bit**; Resend states it does not support 2048-bit keys.

### 3.3 DMARC — required for trust, not for verification

- Resend: DMARC is step 8, **after** the domain is verified. "After your domain is verified, implement DMARC to build additional trust in your domain and protect against email spoofing."
- A missing DMARC record **does not block verification and does not block sending**. But it is a deliverability signal: Gmail/Yahoo bulk-sender rules require SPF + DKIM + DMARC with alignment for bulk senders, and Resend's Deliverability Insights flags a domain without a valid DMARC record.
- **Start at `p=none`** (monitor-only). Tighten to `p=quarantine` / `p=reject` only after reports confirm every legitimate sender aligns. Never start at `quarantine`/`reject` — it can refuse legitimate mail.
- DMARC passes when **either** SPF **or** DKIM passes with alignment. With Resend's setup, DKIM aligns strictly (`d=` = sending domain) and SPF aligns in relaxed mode (return path `send.<domain>` shares the organisational domain).

### 3.4 What happens if the records are missing or wrong

| Situation | Consequence (documented) |
|---|---|
| Domain not verified at all | **Cannot send to real recipients.** Only the sandbox path works: `from: onboarding@resend.dev`, recipient must be the Resend account owner's own email. Any other recipient → **403** "You can only send testing emails to your own email address" (Resend knowledge base, official). `from` on an unverified domain → **403** `validation_error` "The domain is not verified". |
| DKIM record missing / wrong (extra quotes/spaces, truncated value) | Domain stays `pending` / verification fails; mail cannot be sent from that domain. If mail were sent without a valid DKIM signature, receivers cannot authenticate it → spam folder or rejection. |
| SPF / MX on `send` subdomain missing or on the wrong host (e.g. placed on the apex instead of `send`) | Verification fails; return path has no SPF → SPF authentication fails → DMARC can fail if DKIM also fails → spam/rejection. Bounces and complaints are lost (no feedback loop) without the MX record. |
| CNAME records proxied (Cloudflare orange cloud ON) | Verification cannot complete (Resend docs explicitly warn against proxying CNAME records). |
| DMARC missing | Verification and sending still work. Deliverability penalty only: missing-DMARC is a filtering signal for Gmail/Yahoo/Microsoft, and Resend flags it in Deliverability Insights. |
| Bounce rate > 4% or spam rate > 0.08% (account-level, all plans) | Sending may be **temporarily paused** until the rate is reduced. Practical consequence: never send to stale/fake addresses; use Resend's test addresses (`delivered@resend.dev`, `bounced@resend.dev`, `complained@resend.dev`) for tests, never made-up addresses. |
| Wrong `from` domain after verification | `403` domain-mismatch error; check the Logs dashboard page and make `from` match a verified domain. |

### 3.5 Sandbox / test addresses (for line (ii) — NOT usable in line (i))

- `onboarding@resend.dev` as `from`, own account email as `to`: the only send possible before domain verification.
- `delivered@resend.dev` (simulates delivery), `bounced@resend.dev` (bounce), `complained@resend.dev` (spam complaint) — Resend's documented test recipients. Test sends to these addresses **count against the daily/monthly quota**.
- No live test send of any kind was performed in line (i).

---

## 4. SPF / DKIM / DMARC configuration instructions (documentation only)

> **These instructions are DOCUMENTATION ONLY. Nothing in this section has been applied anywhere. No DNS record has been created, changed, or deleted. No Resend account exists. Executing these steps requires line (ii) approval (P4-T92) and the owner's explicit "verify".**

### Prerequisites (line (ii) only)

1. Owner approval for line (ii) (account creation + DNS change + live test sends).
2. A Resend account (created in line (ii) step 1; record whether signup was immediate or needed approval, and whether a card was requested).
3. A sending subdomain chosen by the owner (recommendation from the pre-Phase 4 review, unchanged: a dedicated subdomain such as `notifications.<fs-ai-domain>` — keeps the main domain's reputation separate; the exact subdomain is an owner decision at line (ii) time, not decided here).
4. Access to the DNS host for the FS AI domain (Cloudflare DNS, per the Cloudflare tutorial's assumption — confirm at line (ii) time).

### Step-by-step (to be executed only under line (ii))

**Step 1 — Add the domain in Resend.**
Dashboard → Domains → Add Domain → enter the sending subdomain → choose the region closest to the majority of recipients (note: the region is baked into the MX host and cannot be changed later without deleting and re-adding the domain — choose deliberately) → optionally set a custom Return-Path subdomain under Advanced options → Add.

**Step 2 — Copy the records.**
Open the domain's **Records** tab. Copy each record **exactly** as shown (copy-paste; do not retype). Expect: one DKIM TXT (`resend._domainkey`), one SPF TXT + one MX on the `send` subdomain — or CNAME equivalents for domains created after August 2026. Record which shape was shown.

**Step 3 — Publish the records at the DNS host.**
At the DNS provider, add each record with the exact type, name, and value from Step 2. If a CNAME is shown, make sure Cloudflare proxying is **OFF** (grey cloud, not orange) for that record. Do not add anything else: no root-domain SPF include, no SPF text inside the DKIM record, no second `_dmarc` record if one already exists.

**Step 4 — Wait and verify.**
In Resend, click **Verify DNS Records**. Expect `Verified` typically within 15 minutes; allow up to 72 hours for DNS propagation. Use Resend's `dns.email` tool to check public visibility. If still unverified after 72 hours, use **Restart verification**. Record the time-to-verified and whether the FS AI domain's existing DNS (Pages, Search Console verification, Pinterest claim meta) was affected — it should not be, because all new records are on new names (`resend._domainkey`, `send`, `_dmarc`).

**Step 5 — Add the DMARC record (after verification).**
Add one TXT record: host `_dmarc`, value `v=DMARC1; p=none; rua=mailto:<an inbox the owner reads>`. (The `rua` address receives aggregate reports; pick a real monitored inbox at line (ii) time.) First check no `_dmarc` record already exists — if one does, do not add a second; review its policy instead.

**Step 6 — Create the API key.**
Dashboard → API Keys → Create API Key → name it for the app/environment (e.g. `netmonitor-production`) → Permission **Sending access** → restrict it to the verified sending domain (domain dropdown) → Add. **Copy the key immediately — Resend shows it only once (`re_…`).** Store it as a Worker secret (`npx wrangler secret put RESEND_API_KEY`); never in source code, never in the frontend, never in `config_json`. Keep exactly one Full-access key (if any) off the deployment path, for dashboard-style work only.

**Step 7 — Send the first test email (line (ii) only).**
From the Worker (or `curl`), `POST https://api.resend.com/emails` with `from: "FS AI NetMonitor <noreply@<verified subdomain>>"`, `to: [<owner's test inbox>]`, a subject, and `text` + `html` bodies. Confirm: `200` + email `id`; delivery to the inbox (not spam); headers show `dkim=pass`, `spf=pass`, `dmarc=pass`. Also test the sandbox test addresses (`delivered@resend.dev`, `bounced@resend.dev`) and the quota `429` path. Record all results; they are the C-12 steps 3–5 evidence.

**Step 8 — Tighten DMARC later (separate decision, not line (ii)).**
Only after reports confirm all legitimate senders align: `p=quarantine`, then `p=reject`. Not part of verification; do not do it during line (ii).

### API-key security rules (design constraints, from Resend docs)

- Two permission levels exist: **Full access** (create/delete/get/update any resource) and **Sending access** (send emails only, optionally restricted to one domain). Production keys must be Sending-access, single-domain.
- Keys never expire; Resend's guidance is to rotate every 90 days and delete a leaked key immediately; the dashboard flags keys unused for 30 days.
- Webhooks (if ever used) are delivered via Svix with HMAC-SHA256 signature verification (`svix-id` / `svix-timestamp` / `svix-signature` headers). Not needed for sending; noted for the future webhook design.

### Consent / unsubscribe (design constraint, from Resend pricing FAQ)

Recipients of `/emails` sends must have consented and must be able to unsubscribe: every `/emails` send needs a visible unsubscribe link plus `List-Unsubscribe` and `List-Unsubscribe-Post` headers. This applies to alert emails as much as to verification emails — the A-19 design already carries a per-user unsubscribe flag (§6.4 of the review); it is restated here because it is a Resend ToS requirement, not a preference.

---

## 5. Free-tier limits check — reconciliation against the binding limits

Binding limits (from the Phase 4 register, P4-T18 entry — design constraints, not targets): **Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); Workers AI 10,000 Neurons/day.** This investigation consumed **0** of each (documentation only; no Worker ran, no D1 row written, no model called).

### Cost of a Resend-based verification-email flow, per email

| Resource | Cost per verification email | Basis |
|---|---|---|
| Worker invocations | **1** (one `fetch()` to `api.resend.com` inside the registration handler or a queued send; or **1 per up-to-100 emails** if the batch API is used) | One outbound `fetch()` per send; batch API sends up to 100 emails in one request. |
| Worker CPU time | Unknown, **must be measured in line (ii)**; network wait does not count toward the 10 ms CPU budget (Cloudflare limits page). Expected small (JSON + headers only) — expectation, not a claim. | Cloudflare Workers limits page. |
| D1 rows written | **1** `DeliveryReceipt` row per email sent (per A-19 interface design) + the normal registration rows (unchanged by email). | A-19 interface design. |
| Resend quota | **1** email per recipient (each `To`/`Cc`/`Bcc` counts separately). | Resend quotas page. |
| Resend API rate limit | **1** request per email (or 1 per up-to-100 batch) against the 10 req/s per-team pool. | Resend quotas page. |

### Headroom at the binding limits

- **At the maximum Resend Free throughput (100 emails/day):** Worker invocations ≈ 100/day = **0.1%** of the 100,000/day Workers budget. D1 writes ≈ 100/day = **0.1%** of the 100,000/day D1 budget. Even with a per-email invocation and a receipt row, email sending is three orders of magnitude inside both binding limits. The Resend 100/day cap binds **long before** any Cloudflare limit does.
- **At realistic launch volume:** A-18 option (a) launches **without** email verification, so verification-email volume at launch is **zero**. Alert emails are Phase 6 (A-19 reserves `email` with a `422` until approved). The only near-term email volume would be line (ii) test sends (a handful, counted against the 100/day cap).
- **Burst scenario (the review's warning, still valid):** one bad day (regional outage firing DOWN + recovery alerts for many users) can exhaust 100/day. The A-19 quota guard (platform budget = cap minus 10% → **90/day**, per-user cap proposed 10/day, in-app first with email deferred, quota-exhausted state shown in-app, never a charge) is the mitigation; it must be implemented before any alert email is enabled. Nothing in this investigation changes that.
- **Rate-limit headroom:** 10 req/s per team is far above any NetMonitor need (≤100 sends/day ≈ 0.0012 req/s average; even a 100-email burst via the batch API is 1 request). No rate-limit risk at any plausible volume.
- **Workers AI:** email sending uses **0 Neurons**. No interaction with the 10,000 Neurons/day budget or the 8,000-Neuron operating budget.

### Conclusion of the limits check

A Resend-based verification-email flow is **affordable inside every binding limit with ~1,000× headroom** at maximum Free-tier throughput. The binding constraint is Resend's own 100/day cap, which is a **product** constraint (quota management, queueing, in-app-first fallback), not a Cloudflare constraint. No Cloudflare limit forces a paid upgrade for email at any volume the Free tier permits.

---

## 6. Differences from the 27 Nov 2026 pre-Phase 4 review

The investigation re-read `NETMONITOR_NOTIFICATION_PROVIDER_REVIEW.md` (§2.1, §5.1) and checked each claim against current official docs. No material contradiction was found; the differences are additions, precisions, and one downgrade:

| # | Review claim (27 Nov 2026) | Current finding (29 Nov 2026) | Disposition |
|---|---|---|---|
| D-1 | Free: 3,000/mo, 100/day, 3 domains, $0, no card | Limits **confirmed exactly** on the pricing page + quotas page (updated 2026-11-11). **"No card" is NOT stated on the pricing-page text read today** — it rests on secondary sources only. | Limits CONFIRMED. Card claim **downgraded to SECONDARY**; line (ii) step 1 must record whether a card is requested. |
| D-2 | Free has "no overage: sends stop, no billing" | **Confirmed** (pricing FAQ + quotas page: pay-as-you-go is opt-in, paid-plans-only). Added precision: quota `429` codes are `daily_quota_exceeded` / `monthly_quota_exceeded`; Resend does not queue or retry. | CONFIRMED, precision added. |
| D-3 | API rate limit "per-team, identical on every plan" (no number stated) | Number now documented: **10 req/s per team**, no burst allowance, IETF headers. (An older secondary source cited 2 req/s — outdated; the official docs say 10.) | CONFIRMED, number supplied. |
| D-4 | DKIM TXT at `resend._domainkey`, or CNAME pair — "exact record type varies by account/region" | **Confirmed.** Current docs add: domains created after Aug 2026 may show CNAMEs instead of TXT/MX for the return path; older domains may show three SES Easy-DKIM CNAMEs. Records tab is authoritative in all cases. | CONFIRMED, variant noted. |
| D-5 | SPF on `send.<domain>`, MX + TXT `v=spf1 include:amazonses.com ~all`; DMARC recommended, start `p=none` | **Confirmed** (shapes match; region list `us-east-1` / `eu-west-1` / `sa-east-1` / `ap-northeast-1` confirmed; DMARC is a post-verification step, not required to verify or send). | CONFIRMED. |
| D-6 | Without a verified domain, send only from `onboarding@resend.dev` to own account email | **Confirmed by an official Resend knowledge-base page** (403 error page) — this was secondary-only in the review; it is now official. | UPGRADED to official. |
| D-7 | API key `re_…` shown once; "Sending access" vs "Full access" | **Confirmed** (official changelog/docs). Added: sending access can be restricted to a single domain; keys never expire; rotate every 90 days. | CONFIRMED, detail added. |
| D-8 | HTTP API `POST https://api.resend.com/emails`, batch up to 100 in one request | **Confirmed** (API reference updated 2026-11-27; quotas page). Added: max 50 recipients per single send; idempotency key 24 h / 256 chars; attachments 40 MB. | CONFIRMED, detail added. |
| D-9 | Workers-compat claim SECONDARY, "needs a live Worker spike" | **Strengthened, not closed:** Cloudflare's own Workers tutorial (updated 2026-06-09) uses the Resend SDK in a Worker — official evidence the integration is supported. But a conflicting secondary claim (SDK has Node-only deps) exists, and **no CPU measurement exists**. Documentation verdict: COMPATIBLE. Live proof still needs the line (ii) spike. | STRENGTHENED; spike still required. |
| D-10 | Free includes 3 inboxes, 30-day retention, 1 webhook endpoint | **Confirmed**, plus pricing page now also lists **10,000 automation runs** and **5 AI credits** on Free (newer features, not in the review). | CONFIRMED, additions noted. |
| D-11 | (Not in review) Bounce/spam ceilings | **New:** bounce rate must stay under 4%, spam rate under 0.08%; breach can pause sending. Relevant to alert-email design (never send to stale/fake addresses). | NEW, recorded. |
| D-12 | (Not in review) Marketing allowance | **New:** Free marketing = unlimited emails to up to 1,000 contacts/month. Irrelevant to NetMonitor (transactional only) but recorded for completeness. | NEW, recorded. |
| D-13 | Account-approval gate UNKNOWN; Bangladesh signup UNKNOWN | **Still UNKNOWN.** No official statement found. One secondary source asserts "no production approval" / full production access from signup — that is secondary, not official. Both questions stay open for line (ii) step 1. | UNCHANGED — still unknown. |
| D-14 | Gmail/Yahoo deliverability UNKNOWN | **Still UNKNOWN.** Cannot be read from docs; needs live test sends with header checks (line (ii) step 3). | UNCHANGED — still unknown. |

---

## 7. C-12 five-step mapping — what line (i) covers and what it does not

The original C-12 scope (verification as a single authorisation) was split by A-18 into line (i) investigation and line (ii) execution. Mapping of the five verification steps (review §5.1):

| C-12 step | Line (i) — this task | Line (ii) — P4-T92, BLOCKED, not approved |
|---|---|---|
| 1. Account creation (owner-authorised) | NOT DONE. Documented only: signup is via resend.com; whether approval/card is requested is UNVERIFIED (see D-1, D-13). | Create the account; record immediacy, approval gate, card request. |
| 2. Domain verification via DNS | NOT DONE. DNS requirements reviewed (§3); configuration instructions written as documentation only (§4). No record touched. | Add domain, publish records, record time-to-verified + effect on existing DNS. |
| 3. Live test sends (Gmail/Yahoo + header checks) | NOT DONE. Sandbox rules and test addresses documented (§3.5). No email sent. | Send live tests; check DKIM/SPF/DMARC headers; check inbox vs spam. |
| 4. Worker-compatibility spike (10 ms CPU) | Documentation-level assessment DONE (§2): compatible on the evidence of Cloudflare's tutorial + REST API. **No code run, no CPU measured.** | Run the spike: SDK path + `fetch()` path, measure CPU per send, confirm secret handling. |
| 5. Quota-behaviour confirmation + deliverability check | Documentation-level check DONE (§1, §5): quota `429` behaviour, hard-stop (no billing), rate limit, batch API — all confirmed from official docs. Deliverability itself is UNMEASURED. | Confirm quota behaviour live (if safe); measure deliverability to real inboxes. |

**Provider selection (OA-2)** is a separate later approval after all five C-12 steps pass. Nothing in this report selects Resend.

---

## 8. What is NOT done and NOT decided

Explicitly, so no later reader mistakes this investigation for verification:

- **NOT DONE:** no Resend account created; no signup attempted; no credential entered, created, or stored; no domain added; no DNS record created, changed, or deleted (no zone touched, including Cloudflare DNS); no email sent (live, test, or sandbox); no API key created; no Worker code written, run, or deployed; no measurement spike run; no production file, route, API, database, auth flow, or Cloudflare configuration touched; no purchase made; no trial started; no paid billing enabled.
- **NOT DECIDED:** Resend is **not selected** as the production provider (leading candidate only); the sending subdomain is not chosen; the sending region is not chosen; the DMARC `rua` address is not chosen; no provider fallback order change (Brevo, then Mailgun, stands); no email-verification-at-login change (A-18 option (a) — launch without email verification — stands; verification mail stays queued until a sender is verified).
- **NOT CLAIMED:** no CPU-time number for a Worker send; no deliverability figure; no account-approval answer; no card-requirement answer from official docs; no "PASS" grade for any C-12 step. The only verdicts are the documentation-level ones in §1–§5, each cited to an official doc below.
- **BLOCKED — OWNER DECISION REQUIRED:** A-18 line (ii) (account + DNS + live test sends + Worker spike + quota-behaviour confirmation), tracked as **P4-T92**. It needs a separate explicit owner approval ("verify"). Until then, `email` stays RESERVED in the A-19 channel registry and the API rejects `channel_type: "email"` with `422`.

---

## 9. Sources table — claim → official doc URL → date checked

All pages read 28 Nov 2026 ~23:10–23:15 UTC (29 Nov 2026 ~05:10–05:15 +06). "Official" means published by Resend or Cloudflare. Secondary sources are labelled as such and are never the sole basis for a verdict.

| # | Claim used in this report | Source (official unless noted) | Date checked |
|---|---|---|---|
| S-1 | Free $0/mo; 3,000/mo; 100/day; 3 domains; 3 inboxes; ticket support; 10,000 automation runs; 30-day retention; 5 AI credits; Pro $20/50,000, no daily limit; Scale $90/100,000; overage $0.90/1,000 (paid only); no plan between Free and Pro; no free trial, free-forever plan; pay-as-you-go available to paid subscriptions only; inbound emails count toward quota; `/emails` sends need consent + unsubscribe link + `List-Unsubscribe` headers; upgrading does not raise the API rate limit; batch API up to 100 emails per request | https://resend.com/pricing | 2026-11-28 23:10 UTC |
| S-2 | Free quotas: 100/day + 3,000/month (sent + received; each To/Cc/Bcc counts); UTC calendar day, resets midnight UTC; 3 domains; 3 inboxes; marketing unlimited to 1,000 contacts/month; rate limit 10 req/s per team, no burst, `429` on the 11th request; batch = 1 request; quota `429` codes `daily_quota_exceeded` / `monthly_quota_exceeded`, no queue/retry; overages off until admin enables pay-as-you-go; bounce < 4%, spam < 0.08%, breach may pause sending; 30-day retention all plans | https://resend.com/docs/knowledge-base/account-quotas-and-limits (updated 2026-11-11) | 2026-11-28 23:10 UTC |
| S-3 | Add/verify a domain: must own the domain; subdomain recommended; each subdomain verified individually; add via Dashboard/API/CLI/MCP; choose a region; Records tab holds DKIM + SPF (`TXT` and `MX` or `CNAME`); copy exactly; do not proxy CNAMEs; verify typically ≤ 15 min, up to 72 h propagation; Restart verification after 72 h; `dns.email` tool; DMARC is step 8, after verification | https://resend.com/docs/add-a-domain — read via Resend's staging preview of the same docs page (updated 2026-11-20); production docs host is resend.com (the staging URL is the only verbatim copy available to this investigation — treat the content as Resend docs, path unconfirmed on production) | 2026-11-28 23:10 UTC |
| S-4 | Send-email API: `POST https://api.resend.com/emails`; `from` required (`Name <email>`); `to` required, max 50; `subject` required; `html`/`text`; `react` Node-SDK-only; attachments max 40 MB; idempotency key unique per request, 24 h expiry, 256 chars max; success `{ "id": … }` | https://resend.com/docs/api-reference/emails/send-email — read via a Vercel mirror of Resend's docs (updated 2026-11-27); content matches Resend's API reference | 2026-11-28 23:11 UTC |
| S-5 | Cloudflare Workers tutorial: Worker + Resend SDK (`npm i resend`), domain DNS (DKIM/SPF/DMARC) copy-paste, API key as secret via `npx wrangler secret put RESEND_API_KEY`, `.dev.vars` for local dev | https://developers.cloudflare.com/workers/tutorials/send-emails-with-resend/ (updated 2026-06-09) | 2026-11-28 23:10 UTC |
| S-6 | Workers Free: 100,000 requests/day; 10 ms CPU per request; waiting on `fetch()`/KV/DB does not count toward CPU time | https://developers.cloudflare.com/workers/platform/limits/ (updated 2026-11-25) and https://developers.cloudflare.com/workers/platform/pricing/ (search-result excerpts, official Cloudflare docs) | 2026-11-28 23:11 UTC |
| S-7 | API key permissions: Full access vs Sending access (optionally restricted to one domain); key shown only once | https://resend.com/changelog/new-api-key-permissions (official Resend changelog; corroborated by Resend docs via secondary guides) | 2026-11-28 23:10 UTC |
| S-8 | Sandbox restriction: `onboarding@resend.dev` sends only to the account owner's own email; other recipients → 403 "You can only send testing emails to your own email address"; verify a domain to send to others | https://resend.com/docs/knowledge-base/403-error-resend-dev-domain (official Resend knowledge base; read via search excerpt) | 2026-11-28 23:10 UTC |
| S-9 | DNS record shapes: DKIM TXT `resend._domainkey` (`p=<key>`, 1024-bit); SPF TXT `send` = `v=spf1 include:amazonses.com ~all`; MX `send` = `feedback-smtp.<region>.amazonses.com` priority 10; regions `us-east-1` / `eu-west-1` / `sa-east-1` / `ap-northeast-1`; domains after Aug 2026 may show CNAMEs instead; DMARC `v=DMARC1; p=none;` at `_dmarc`, start monitor-only | SECONDARY — https://lookproof.dev/guides/resend ; https://www.getfluxly.com/blog/resend-domain-verification-dns ; https://www.qualisend.com/tools/spf/resend ; https://iblockspam.com/dkim/resend (all consistent with Resend's docs; exact values are per-domain generated and must be copied from the dashboard, never from any guide) | 2026-11-28 23:10 UTC |
| S-10 | Direct `fetch()` from a Worker works with no SDK; Resend SDK vs `fetch()` conflict noted (one secondary source claims Node-only deps in the SDK) | SECONDARY — https://flaviocopes.pages.dev/resend-transactional-email-workers/ ; https://jakwoun.me/blog/why-my-rate-limiter-was-broken-on-vercel (conflicting claim, unverified) | 2026-11-28 23:10 UTC |
| S-11 | "No credit card required" for Free signup | SECONDARY ONLY — https://monitorplatform.com/blog/free-email-resend-setup ; https://costbench.com/software/email-api/resend/free-plan/ ; https://iconpolls.com/blogs/resend-review-2026-email-api-sign-up-login-free-plan-pricing-user-experience-and-faqs — **not** stated on the official pricing page text read for S-1 | 2026-11-28 23:11 UTC |
| S-12 | Test addresses `delivered@resend.dev` / `bounced@resend.dev` / `complained@resend.dev`; no production approval / full production access from signup | SECONDARY — https://resend.com/docs/hackathon (official Resend page, test addresses); https://tomodahinata.com/en/blog/resend-transactional-email-production-guide ; https://startupperks.co/programs/resend-free-plan (approval claim, secondary) | 2026-11-28 23:10 UTC |
| S-13 | Register entry for P4-T18 (READY status, scope, $0, binding limits) | `~/workspace/research_notes/fs-ai-netmonitor-phase4-20261129/PHASE4_EXECUTION_REGISTER.md` (§1, P4-T18) | 2026-11-29 |
| S-14 | Pre-Phase 4 Resend review (§2.1, §5.1) — baseline this investigation builds on | `~/workspace/research_notes/fs-ai-netmonitor-prephase4-20261127/NETMONITOR_NOTIFICATION_PROVIDER_REVIEW.md` | 2026-11-29 |
| S-15 | A-18 line (i)/(ii) split; B-N6 option (a); fall through Brevo → Mailgun | `~/workspace/research_notes/fs-ai-netmonitor-owner-approval-20261128/FS_AI_NETMONITOR_OWNER_APPROVAL_2026-11-28.md` (§A-18); `~/workspace/research_notes/fs-ai-netmonitor-final-decision-sheet-20261128/NETMONITOR_FINAL_DECISION_SHEET_CONSOLIDATED_V2.md` (§A-18) | 2026-11-29 |

### Unverified items (marked UNVERIFIED — not asserted)

- **U-1.** Whether Resend signup for a Free account requires a credit card (official docs silent; secondary says no). → Line (ii) step 1.
- **U-2.** Whether a new Resend account needs manual approval / review, and whether signup from Bangladesh is approval-free. → Line (ii) step 1.
- **U-3.** Real Gmail/Yahoo deliverability (inbox vs spam) of Resend-sent mail for the FS AI domain. → Line (ii) step 3.
- **U-4.** Worker CPU time per Resend send (SDK path and `fetch()` path) inside the 10 ms budget. → Line (ii) step 4 (spike).
- **U-5.** Whether the `resend` npm SDK imports cleanly in the NetMonitor Worker (conflicting secondary claim vs Cloudflare's official tutorial). → Line (ii) step 4 (test both paths).
- **U-6.** The exact DNS record values for the FS AI sending domain (per-domain generated; only visible in the dashboard after the domain is added). → Line (ii) step 2.
- **U-7.** Whether the FS AI domain's existing DNS is affected by adding Resend records. Expected: no effect (new record names only) — expectation, not a finding. → Line (ii) step 2.

---

## 10. Handoff to line (ii) (P4-T92, BLOCKED)

When the owner gives the separate explicit "verify" approval, line (ii) executes C-12 steps 1–5 in order and records:

1. **Account:** signup immediacy, approval gate, card requested? (resolves U-1, U-2).
2. **Domain:** records shown (TXT/MX vs CNAME shape), time-to-verified, effect on existing DNS (resolves U-6, U-7).
3. **Test sends:** Gmail/Yahoo delivery, `dkim=pass` / `spf=pass` / `dmarc=pass` headers, inbox vs spam (resolves U-3).
4. **Worker spike:** SDK path + `fetch()` path, measured CPU ms per send against the 10 ms budget (resolves U-4, U-5).
5. **Quota behaviour:** live confirmation of the `429` quota path and the quota guard (90/day).

Only after all five pass does provider selection (OA-2) come back for a separate owner decision. If any step fails, fall through to Brevo, then Mailgun.

---

*End of P4-T18 line (i) investigation. $0 spent. No account, no DNS change, no email sent, no provider selected.*
