/**
 * FS AI NetMonitor — idempotency (G-2, P4-T01 / API §12).
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call.
 * Binding free-tier limits (design constraints, not targets):
 *   Workers 100,000 requests/day (account-wide)
 *   D1 100,000 rows written/day (account-wide); D1 500 MB per database
 *   Workers AI 10,000 Neurons/day
 *
 * Two branches, exhaustive for an existing key (G2-03/G2-04):
 *   same key + same payload    -> 200 + `Idempotency-Replayed: true`, original response, no second row
 *   same key + different payload -> 409 CONFLICT + existing row/job reference, no second row
 * Keys are scoped per organization AND per resource type (G2-06); a key in
 * another org is a new key, never a replay and never a 409 against that org.
 * Post-update replay returns the ORIGINAL created row (G2-08).
 *
 * OPEN, not settled here:
 * - M-02 (duplicate agent-result 200 vs 409) — FIXED 9 Dec 2026 (Round 3
 *   follow-up, owner-authorized 20:17, option (a)): agentSubmitResults
 *   (handlers.mjs) now calls decideIdempotencyBranch on the agent-result
 *   path — same payload -> 200 + replayed; different payload -> 409 with
 *   the existing row reference. The PRE-FIX code returned 200 for ANY
 *   duplicate (no payload comparison); Round 3 measured it (same key +
 *   different payload -> 200) and the close was NOT granted until this
 *   fix. T-G2-03 (same payload -> 200) + test_m02_conflict_payload
 *   (different payload -> 409) prove both branches; the both-branch suite
 *   T-G2-01–T-G2-06 passes. M-02 PICK, 9 Dec 2026 (Option A —
 *   verify-and-close, DELEGATED under the owner's 16:47 "Best ta koro —
 *   sob-gula"; register line 21): full-text verification + T-G2-03 /
 *   both-branch suite were Round 3 work; the remaining code gap is closed
 *   by this fix. G-2 closes on the fold-in of this fix, not before.
 * - OP-04: replay behaviour after the created row is deleted is unspecified
 *   by §12. This code treats it as a new key (no row to replay); the
 *   behaviour is recorded here, not asserted as the §12 rule.
 * - OP-05: no per-endpoint enumeration exists of which header values
 *   "conflict with their semantics" for the 422 rule on non-key endpoints.
 *   This code ignores the header on reads, deletes, and acknowledges: no
 *   delete or acknowledge path in handlers.mjs reads the Idempotency-Key
 *   header, so no 422-on-delete path exists (the only 422 in handlers.mjs
 *   is the truth-contract violation in agentSubmitResults). The
 *   enumeration is a build-phase detail, not invented here.
 */

// Canonicalise a request payload for comparison (G2-03d): field order and
// insignificant whitespace do not count as different; any difference in a
// request field value counts as different. Implemented as a stable stringify
// (sorted keys, recursive) + SHA-256 hash. The hash is what is stored
// (payload_hash column, migration 0002 — OP-03 storage location).
export function canonicalisePayload(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalisePayload).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalisePayload(value[k])}`).join(',')}}`;
}

export async function payloadHash(payload) {
  const canonical = canonicalisePayload(payload ?? {});
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function canonicalPayloadString(payload) {
  return canonicalisePayload(payload ?? {});
}

// Key-accepting endpoints (G2-01). Manual alert creation is named in §12
// but has no endpoint in API §7 (OP-01) — it is listed here as unroutable
// and no route is created for it.
export const IDEMPOTENT_CREATES = Object.freeze({
  targets: { table: 'monitoring_targets', auditAction: 'target.create' },
  checks: { table: 'monitoring_checks', auditAction: 'check.create' },
  'alert-rules': { table: 'alert_rules', auditAction: 'alert_rule.create' },
  agentJobs: { table: 'agent_jobs', auditAction: 'agent.job_create' },
  agentResults: { table: 'monitoring_results', auditAction: 'agent.result_accepted' },
});

// Decide the idempotency branch for a creation request.
// `existing` is the stored record for (orgId, resourceType, key) or null:
//   { row, payloadHash, response }.
// Returns:
//   { branch: 'new' }                                   — no existing record
//   { branch: 'replay', row, response }                 — same payload (G2-03)
//   { branch: 'conflict', row }                         — different payload (G2-04)
export function decideIdempotencyBranch({ existing, requestPayloadHash }) {
  if (!existing) return { branch: 'new' };
  if (existing.payloadHash === requestPayloadHash) {
    return { branch: 'replay', row: existing.row, response: existing.response };
  }
  return { branch: 'conflict', row: existing.row };
}

// The replay response: the ORIGINAL response body (G2-03b), status 200, and
// the Idempotency-Replayed header. It MUST NOT appear on first creations,
// on 409s, or on any other response (G2-10).
export function replayResponse(originalResponse) {
  return {
    status: 200,
    headers: { 'Idempotency-Replayed': 'true' },
    body: originalResponse,
  };
}

// The conflict response: 409 CONFLICT carrying the existing row/job
// reference so the caller can recover the original result (G2-04c).
export function conflictResponse(existingRow, resourceType, requestId) {
  return {
    status: 409,
    body: {
      error: {
        code: 'CONFLICT',
        message: 'A resource with this Idempotency-Key already exists with a different payload.',
        details: {
          resource_type: resourceType,
          existing_id: existingRow ? existingRow.id : null,
        },
        request_id: requestId,
      },
    },
  };
}
