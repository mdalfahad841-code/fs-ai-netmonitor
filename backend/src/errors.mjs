/**
 * FS AI NetMonitor — error normalisation (API §9).
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call.
 * Binding free-tier limits (design constraints, not targets):
 *   Workers 100,000 requests/day (account-wide)
 *   D1 100,000 rows written/day (account-wide); D1 500 MB per database
 *   Workers AI 10,000 Neurons/day
 * Source: P4-T06 §5 (API §9). Every error uses the same shape, same fields,
 * same order. `details` never contains passwords, tokens, secrets, or SQL.
 * A measurement failure is NOT an API error — it is a 200 with a truth
 * contract whose execution_state is FAILED/TIMEOUT/etc. (see truth.mjs).
 */

let requestCounter = 0;

export function newRequestId() {
  requestCounter += 1;
  return `req_${Date.now().toString(36)}_${String(requestCounter).padStart(4, '0')}`;
}

export function apiError(status, code, message, details = null, requestId = null) {
  const err = {
    error: {
      code,
      message,
      ...(details !== null && details !== undefined ? { details } : {}),
      request_id: requestId || newRequestId(),
    },
  };
  return { status, body: err };
}

export const Errors = {
  validation: (message, details, requestId) =>
    apiError(400, 'VALIDATION_ERROR', message, details, requestId),
  // 422 is the same code as 400 per API §9 (semantically invalid).
  semantic: (message, details, requestId) =>
    apiError(422, 'VALIDATION_ERROR', message, details, requestId),
  unauthenticated: (message = 'Authentication required.', requestId) =>
    apiError(401, 'UNAUTHENTICATED', message, null, requestId),
  forbidden: (message = 'You do not have permission to perform this action.', requestId) =>
    apiError(403, 'FORBIDDEN', message, null, requestId),
  // Deliberately indistinguishable from "does not exist" for cross-tenant access.
  notFound: (message = 'The requested resource was not found.', requestId) =>
    apiError(404, 'NOT_FOUND', message, null, requestId),
  conflict: (message, details, requestId) =>
    apiError(409, 'CONFLICT', message, details, requestId),
  rateLimited: (retryAfterSeconds, requestId) => ({
    status: 429,
    headers: { 'Retry-After': String(retryAfterSeconds) },
    body: {
      error: {
        code: 'RATE_LIMITED',
        message: 'Rate limit exceeded. Please try again later.',
        request_id: requestId || newRequestId(),
      },
    },
  }),
  upstream: (message, requestId) =>
    apiError(502, 'UPSTREAM_ERROR', message, null, requestId),
  quotaExceeded: (retryAfterSeconds, requestId) => ({
    status: 503,
    headers: { 'Retry-After': String(retryAfterSeconds) },
    body: {
      error: {
        code: 'QUOTA_EXCEEDED',
        message: 'Free-tier quota exhausted. Non-critical work is paused until reset.',
        request_id: requestId || newRequestId(),
      },
    },
  }),
  unavailable: (message = 'Service temporarily unavailable.', requestId) =>
    apiError(503, 'SERVICE_UNAVAILABLE', message, null, requestId),
  internal: (requestId) =>
    // Never leaks a stack trace or SQL; request_id is the only correlation handle.
    apiError(500, 'INTERNAL_ERROR', 'An unexpected error occurred.', null, requestId),
};

export function jsonResponse(status, body, extraHeaders = {}) {
  return { status, headers: { 'Content-Type': 'application/json', ...extraHeaders }, body };
}
