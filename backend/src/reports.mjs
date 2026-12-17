/**
 * FS AI NetMonitor — reports + exports (Phase 6 Round 2, deliverable 6.7).
 * On-demand only (D-P6-7 (a)): no saved/scheduled definitions, no 19th
 * table. CSV/JSON + share-image only (D-P6-8 (a)): no PDF renderer is
 * selected, built, or promised. ISP report card per bundle.
 * Truth rules: every figure is computed from stored rows of the caller's
 * organization only, labelled aggregated, with sample counts and the
 * period stated. Nothing is invented; empty periods say so.
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function inPeriod(row, from, to) {
  const t = row.measured_at ?? row.created_at ?? row.first_fired_at ?? 0;
  if (from !== null && t < from) return false;
  if (to !== null && t > to) return false;
  return true;
}
export function filterPeriod(rows, { from = null, to = null } = {}) {
  return rows.filter((r) => inPeriod(r, from, to));
}
function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.floor(p * sorted.length));
  return sorted[idx];
}

export function availabilityReport(rows, period = {}) {
  const scoped = filterPeriod(rows, period);
  const up = scoped.filter((r) => r.execution_state === 'SUCCESS' || r.execution_state === 'PARTIAL').length;
  const failed = scoped.filter((r) => r.execution_state === 'FAILED' || r.execution_state === 'TIMEOUT').length;
  return {
    kind: 'availability', aggregated: true,
    period: { from: period.from ?? null, to: period.to ?? null },
    samples: scoped.length,
    up_samples: up, failed_samples: failed,
    uptime_pct: scoped.length ? Math.round((up / scoped.length) * 10000) / 100 : null,
    note: scoped.length
      ? 'Computed from stored probe results in the period; aggregated, never a single measured sample. PARTIAL results count as up.'
      : 'No stored results in this period — no figure is invented.',
  };
}

export function performanceReport(rows, period = {}) {
  const scoped = filterPeriod(rows, period);
  const latencies = scoped.map((r) => r.latency_ms)
    .filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  return {
    kind: 'performance', aggregated: true,
    period: { from: period.from ?? null, to: period.to ?? null },
    samples: scoped.length,
    latency_samples: latencies.length,
    median_latency_ms: percentile(latencies, 0.5),
    p95_latency_ms: percentile(latencies, 0.95),
    min_latency_ms: latencies.length ? latencies[0] : null,
    max_latency_ms: latencies.length ? latencies[latencies.length - 1] : null,
    note: latencies.length
      ? 'Latency statistics over stored results in the period (aggregated).'
      : 'No latency samples in this period — no figure is invented.',
  };
}

export function incidentsReport(rows, period = {}) {
  const scoped = filterPeriod(rows, period);
  return {
    kind: 'incidents', aggregated: true,
    period: { from: period.from ?? null, to: period.to ?? null },
    count: scoped.length,
    open: scoped.filter((r) => r.status !== 'resolved').length,
    resolved: scoped.filter((r) => r.status === 'resolved').length,
    by_severity: scoped.reduce((acc, r) => {
      const k = r.severity || 'unknown'; acc[k] = (acc[k] || 0) + 1; return acc;
    }, {}),
  };
}

// ISP report card: the evidence a user shows their ISP — availability,
// failure count, latency stats, incident count, all from stored rows.
export function ispReportCard({ results = [], incidents = [], orgName = null, period = {} } = {}) {
  const avail = availabilityReport(results, period);
  const perf = performanceReport(results, period);
  const inc = incidentsReport(incidents, period);
  return {
    kind: 'isp_report_card', aggregated: true,
    organization: orgName,
    period: avail.period,
    samples: avail.samples,
    uptime_pct: avail.uptime_pct,
    failed_samples: avail.failed_samples,
    median_latency_ms: perf.median_latency_ms,
    p95_latency_ms: perf.p95_latency_ms,
    incidents: inc.count,
    open_incidents: inc.open,
    verdict: avail.samples === 0
      ? 'No stored measurements in this period — nothing to report to the ISP yet.'
      : `Measured ${avail.samples} stored probe results in the period: ${avail.uptime_pct}% up, ${avail.failed_samples} failed, median latency ${perf.median_latency_ms ?? 'n/a'} ms.`,
    note: 'Every figure is computed from this organization\'s stored rows only. PARTIAL results count as up.',
  };
}

// --- CSV export (RFC 4180 quoting + spreadsheet formula-injection guard) ---
export function csvCell(value) {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^\s*[=+\-@]/.test(s) || /^[\t\r]/.test(s)) s = `'${s}`; // neutralise formula injection (incl. leading-space)
  if (/[",\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}
export function resultsToCsv(rows) {
  const header = ['id', 'check_id', 'target_id', 'execution_state', 'method', 'latency_ms', 'measured_at'];
  const lines = [header.join(',')];
  for (const r of rows) lines.push(header.map((h) => csvCell(r[h])).join(','));
  return lines.join('\r\n') + '\r\n';
}
export function reportToCsv(report) {
  const lines = ['field,value'];
  for (const [k, v] of Object.entries(report)) {
    if (v !== null && typeof v === 'object') continue;
    lines.push(`${csvCell(k)},${csvCell(v)}`);
  }
  return lines.join('\r\n') + '\r\n';
}

// --- Share-image: an SVG card (image/svg+xml). No PDF, no rasteriser
// dependency; all interpolated text is HTML-escaped (XSS probe surface).
export function shareImageSvg(card) {
  const rows = [
    ['Uptime', card.uptime_pct === null || card.uptime_pct === undefined ? 'no data' : `${card.uptime_pct}%`],
    ['Samples', String(card.samples ?? 0)],
    ['Failed probes', String(card.failed_samples ?? 0)],
    ['Median latency', card.median_latency_ms == null ? 'no data' : `${card.median_latency_ms} ms`],
    ['p95 latency', card.p95_latency_ms == null ? 'no data' : `${card.p95_latency_ms} ms`],
    ['Incidents', String(card.incidents ?? 0)],
  ];
  const rowSvg = rows.map(([k, v], i) => `
  <text x="48" y="${190 + i * 52}" font-family="sans-serif" font-size="26" fill="#9fb3c8">${escapeHtml(k)}</text>
  <text x="1152" y="${190 + i * 52}" font-family="sans-serif" font-size="30" font-weight="bold" fill="#ffffff" text-anchor="end">${escapeHtml(v)}</text>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#0b1526"/>
  <rect width="1200" height="10" fill="#1C5FD6"/>
  <text x="48" y="86" font-family="sans-serif" font-size="44" font-weight="bold" fill="#ffffff">FS AI NetMonitor</text>
  <text x="48" y="130" font-family="sans-serif" font-size="26" fill="#9fb3c8">${escapeHtml(card.organization || 'Network report')} — measured, aggregated from stored results</text>${rowSvg}
  <text x="48" y="592" font-family="sans-serif" font-size="20" fill="#5f748c">One Platform. Complete Network Intelligence. Figures computed from stored measurements only.</text>
</svg>`;
}
