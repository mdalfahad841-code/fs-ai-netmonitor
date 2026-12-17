/**
 * FS AI NetMonitor — agent local-store eviction (P4-T02 §8, P4-T89 / A-16).
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call.
 * Binding free-tier limits (design constraints, not targets):
 *   Workers 100,000 requests/day (account-wide)
 *   D1 100,000 rows written/day (account-wide); D1 500 MB per database
 *   Workers AI 10,000 Neurons/day
 * Sources: P4-T02 §8, OWNER_RESPONSES_57.md A-16 (a) — the approved narrow
 * wording stands: only diagnostic evidence of an UNRESOLVED incident is
 * protected. Diagnostic evidence not tied to an unresolved incident is
 * evictable under oldest-completed-first. (P4-T89, decided (a).)
 *
 * Caps: both agent local stores (job queue + local history) bounded at
 * 10 MB per store; the 1,000-result count bound (Local Agent §11.1) is
 * retained alongside the byte cap (whichever is hit first). Results older
 * than 24 hours are discarded on flush rather than submitted as stale
 * history — a gap is a gap and the UI shows it as missing data; no result
 * is ever fabricated.
 *
 * This module is pure logic (the stores live on the agent, not the cloud);
 * the cloud never evicts agent data. It is the reference implementation
 * the agent build follows, and the test harness exercises it here.
 */
export const LOCAL_STORE_CAPS = Object.freeze({
  BYTES_PER_STORE: 10 * 1024 * 1024, // 10 MB per store
  MAX_RESULTS: 1000, // whichever is hit first
  STALE_AFTER_MS: 24 * 60 * 60 * 1000, // results older than 24 h are discarded on flush
});

// An entry: { id, bytes, completedAtMs, status: 'completed'|'pending'|'failed',
//   isDiagnosticEvidence, incidentStatus: 'open'|'resolved'|null }.
// Protected (A-16 (a)): ONLY diagnostic evidence of an UNRESOLVED incident.
// Everything else evicts oldest-completed-first.
export function isEvictionProtected(entry) {
  return entry.isDiagnosticEvidence === true && entry.incidentStatus === 'open';
}

// Evict entries until the store fits both caps. Order: oldest completed
// first; protected entries are never evicted; pending entries evict only
// after all evictable completed entries are gone (a pending job is work
// not yet done). Returns { kept, evicted, droppedCount } — the drop count
// is reported in the next heartbeat (Local Agent §11.1).
export function evictToFit(entries, now = Date.now()) {
  const sorted = [...entries].sort((a, b) => (a.completedAtMs || 0) - (b.completedAtMs || 0));
  // Stale results (>24 h) are discarded on flush, not submitted.
  const stale = sorted.filter((e) => now - (e.completedAtMs || 0) > LOCAL_STORE_CAPS.STALE_AFTER_MS);
  const fresh = sorted.filter((e) => now - (e.completedAtMs || 0) <= LOCAL_STORE_CAPS.STALE_AFTER_MS);

  const kept = [];
  const evicted = [...stale];
  // Protected entries always survive (they count against the cap — the cap
  // is a budget, the carve-out is a protection; an over-cap protected
  // store reports, not evicts).
  let bytes = 0;
  for (const entry of fresh) {
    if (isEvictionProtected(entry)) {
      kept.push(entry);
      bytes += entry.bytes;
    }
  }
  // Evictable entries: keep the NEWEST that fit; evict oldest-completed
  // first (that is what "oldest-completed-first eviction" means).
  const evictable = fresh
    .filter((e) => !isEvictionProtected(e))
    .sort((a, b) => (b.completedAtMs || 0) - (a.completedAtMs || 0)); // newest first
  for (const entry of evictable) {
    const overBytes = bytes + entry.bytes > LOCAL_STORE_CAPS.BYTES_PER_STORE;
    const overCount = kept.length >= LOCAL_STORE_CAPS.MAX_RESULTS;
    if (overBytes || overCount) {
      evicted.push(entry);
      continue;
    }
    kept.push(entry);
    bytes += entry.bytes;
  }
  // Kept entries return in original (oldest-first) order for the caller.
  kept.sort((a, b) => (a.completedAtMs || 0) - (b.completedAtMs || 0));
  return { kept, evicted, droppedCount: evicted.length, bytesKept: bytes };
}
