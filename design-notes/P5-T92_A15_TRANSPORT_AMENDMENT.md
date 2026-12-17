# P5-T92 — A-15 Transport Position: Build-Time Amendment Note

**Date:** 29 November 2026 (Phase 5 READY-list execution, Worker W4)
**Task:** P5-T92 (carry-over C-092) — A-15 transport tension
**Status:** AMENDMENT RECORDED. No code changed by this note. No transport swapped.
**Scope:** Documentation only. $0 absolute. No deploy, no account, no token, no live send.

## 1. Implemented position (verified by reading the code, 29 Nov 2026)

- **Transport: `Authorization: Bearer <token>`** — `backend/src/auth.mjs` lines 36–41
  (header comment) and lines 112–127 (`authenticateUserToken(store, bearerToken)`:
  SHA-256 of the presented token matched against `users.session_token_hash`;
  missing/expired token → 401, generic message). This is the transport API §3.1
  specifies.
- **CSRF: custom-header check on state-changing requests** — `backend/src/auth.mjs`
  lines 130–137 (`checkCsrf`: requires `X-Requested-With: FS-AI-NetMonitor` and,
  for browser callers, an `Origin` matching the deployment origin; P4-T02 §6,
  A-15 conditions (ii)/(iii)); enforced in `backend/src/router.mjs` lines 233–239
  for `POST`/`PUT`/`PATCH`/`DELETE` on user requests (except login/register).
- **Session handling:** opaque session token, one active session per user, stored
  only as its SHA-256 hash; rolling 24 h expiry inside a 30-day absolute lifetime
  (A-11/M-15). Unchanged by this amendment.

## 2. The amendment (build-time, not a silent swap)

- **A-15 recommends httpOnly cookie + `SameSite=Lax` + custom-header CSRF**
  (Consolidated V2 A-15; P4-T02 §6). The implemented Bearer transport differs
  from that recommendation on the storage/transport half only.
- **Cookie transport is a build-time amendment to the implemented Bearer
  position:** at build time, one transport is picked — Bearer (as implemented)
  or httpOnly cookie per A-15 — and API §3.1 is amended to match the pick
  (`auth.mjs` header comment lines 39–41 already records this as the intended
  path: "the cookie transport is a build-time amendment (one transport to be
  picked at build; API §3.1 amended to match)").
- This note does **not** pick the transport, does **not** change `auth.mjs` or
  any code, and does **not** amend API §3.1. The pick happens at build time.

## 3. What is unchanged in outcome

- **Session handling unchanged in outcome:** whichever transport is picked,
  the session is the same opaque token with the same one-active-session rule,
  the same rolling 24 h / 30-day absolute lifetimes, and the same revocation
  behaviour (logout / password change invalidate; lockout is 423 per API §3.1).
- **CSRF behaviour unchanged in outcome:** the custom-header check
  (`X-Requested-With: FS-AI-NetMonitor` + Origin validation) applies under
  either transport — `auth.mjs` line 133 states this explicitly ("The header
  check applies under either transport (Bearer or cookie)"). A cookie transport
  does not weaken CSRF; it is the transport the CSRF check was designed
  alongside.
- **A-15 audit-added conditions (i)–(iii) still apply:** (i) Secure cookies in
  production (binding if the cookie transport is picked); (ii) origin validation
  for sensitive operations (implemented); (iii) test login, logout, session
  renewal, and state-changing requests (see §4).

## 4. Auth-test expectation implied by this amendment (run at build time, NOT here)

At build time, once the transport is picked, the auth tests must assert the
same outcomes under the picked transport:

1. Login issues exactly one active session; a new login invalidates the previous
   session; logout invalidates the session.
2. Session renewal (refresh) rotates the token and its 24 h expiry but cannot
   extend past the 30-day absolute boundary; at the boundary a full login is
   required.
3. State-changing requests without the custom CSRF header are rejected (403);
   with the header and a valid Origin they proceed.
4. If the cookie transport is picked: the session cookie is httpOnly,
   `SameSite=Lax`, and Secure in production (A-15 condition (i)); the same
   session/CSRF outcomes as (1)–(3) hold unchanged.

No test was run for this note — the expectation is recorded here for the build-time
test run, per the Phase 5 implementation plan Step 13.

## 5. Sources read for this note

- `backend/src/auth.mjs` (header lines 14–41; `authenticateUserToken` lines
  112–127; `checkCsrf` lines 130–137).
- `backend/src/router.mjs` lines 233–239 (CSRF enforcement on state-changing
  user requests).
- `specs/P4-T02_AUTH_DESIGN_BUNDLE.md` §6 (A-15 / L-14) — A-15 recommendation
  and audit-added conditions (i)–(iii).

— End of P5-T92 amendment note —
