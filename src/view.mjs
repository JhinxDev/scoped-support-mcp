// What the dashboard, the REST API and `audit --json` read.
export function auditView(app, { limit = 200 } = {}) {
  const { entries, skipped } = app.store.readAudit();
  const own = entries.filter(entry => entry.tenant === app.config.tenant);
  const stats = { calls: 0, allowed: 0, blocked: 0, errors: 0, redactions: 0 };
  for (const entry of own) {
    stats.redactions += Object.values(entry.redactions ?? {}).reduce((sum, count) => sum + count, 0);
    if (entry.actor !== 'assistant') continue;
    stats.calls++;
    if (entry.outcome === 'allowed') stats.allowed++;
    else if (entry.outcome === 'blocked') stats.blocked++;
    else stats.errors++;
  }
  return { stats, unreadableLines: skipped, entries: own.slice(-limit).reverse() };
}

export function stateView(app) {
  const { stats, entries, unreadableLines } = auditView(app);
  const proposals = app.proposals.list();
  return {
    tenant: { id: app.config.tenant, name: app.config.tenantName },
    writes: app.config.writes,
    synthetic: !app.config.apiUrl,
    rateLimit: app.config.rateLimit,
    stats: { ...stats, pending: proposals.filter(item => item.status === 'pending').length },
    unreadableLines,
    proposals: proposals.slice(0, 50),
    audit: entries,
  };
}
