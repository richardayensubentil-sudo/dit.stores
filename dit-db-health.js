/**
 * dit-db-health.js
 * Admin-only Database Health Panel for DIT Stores dashboard.
 *
 * Renders 6 health cards (one per database module) inside any element with
 * id="ditDbHealthPanel".  Auto-refreshes every 5 seconds from the server-side Neon health endpoint (no browser cache).
 *
 * Requires:
 *   - DIT_AUTH.authHeaders() from dit-auth.js
 *   - Admin session active
 */
(function () {
  'use strict';

  const ENDPOINT    = '/api/admin/db-health';
  const PANEL_ID    = 'ditDbHealthPanel';
  const REFRESH_MS  = 5000; // Near-live polling without excessive Neon query load.

  const MODULE_ICONS = {
    inventory: '📦', clothing: '👕', paystores: '🖨️',
    jobcards: '🔧', personnel: '👤', shared: '🔑',
  };

  function fmt(n) {
    if (n === undefined || n === null) return '—';
    return Number(n).toLocaleString();
  }

  function detailRows(d) {
    if (!d) return '';
    // Keep diagnostics readable: long source identifiers belong in a tooltip,
    // not in the value column where they force the health card out of shape.
    const labels = {
      storageKeys: 'Storage Keys', dbSize: 'Database Size', records: 'Clothing Records (legacy UI store)',
      issues: 'Issues', receipts: 'Receipts', normalizedApiRecords: 'Clothing Records (API database)',
      registries: 'Registries', transactions: 'Transactions', total: 'Total', open: 'Open',
      personnel: 'Personnel', pendingNotifications: 'Pending Notifications', users: 'Users',
      activeSessions: 'Active Sessions', messages: 'Messages', dataValid: 'Legacy Data Valid'
    };
    const order = ['storageKeys','records','issues','receipts','normalizedApiRecords','registries','transactions','total','open','personnel','pendingNotifications','users','activeSessions','messages','dataValid','dbSize'];
    const rows = order.filter(k => Object.prototype.hasOwnProperty.call(d, k));
    return rows.map(k => {
      const v = d[k];
      const value = v === null || v === undefined ? 'Unavailable' : (typeof v === 'boolean' ? (v ? 'Yes' : 'No') : (typeof v === 'number' ? fmt(v) : String(v)));
      return `<tr><td class="dit-hc-detail-key">${labels[k] || k}</td><td class="dit-hc-detail-val" title="${String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',"'":'&#39;'}[c]))}">${value.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',"'":'&#39;'}[c]))}</td></tr>`;
    }).join('');
  }

  function cardHtml(db) {
    const ok       = db.status === 'healthy';
    const icon     = MODULE_ICONS[db.module] || '🗄️';
    const cls      = ok ? 'dit-hc-healthy' : 'dit-hc-error';
    const badge    = ok ? '● Healthy' : '● Error';
    const lat      = db.latencyMs != null ? db.latencyMs + ' ms' : '—';

    return `
      <div class="dit-hc ${cls}" data-module="${db.module}">
        <div class="dit-hc-header">
          <span class="dit-hc-icon">${icon}</span>
          <span class="dit-hc-label">${db.label || db.module}</span>
          <span class="dit-hc-badge">${badge}</span>
        </div>
        <div class="dit-hc-db">${db.database || '—'}</div>
        ${db.error ? `<div class="dit-hc-error-msg">${db.error}</div>` : ''}
        <div class="dit-hc-latency">Latency: ${lat}</div>
        ${db.details ? `<table class="dit-hc-details">${detailRows(db.details)}</table>` : ''}
      </div>`;
  }

  function injectStyles() {
    if (document.getElementById('ditDbHealthStyles')) return;
    const s = document.createElement('style');
    s.id = 'ditDbHealthStyles';
    s.textContent = `
.dit-health-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:12px;margin:16px 0;align-items:stretch}
.dit-hc{background:var(--surface,#fff);border:1px solid var(--border,#e0e0e0);border-radius:8px;padding:14px;font-size:.83rem;min-width:0;overflow:hidden;box-sizing:border-box}
.dit-hc-healthy{border-left:4px solid #22c55e}
.dit-hc-error{border-left:4px solid #ef4444}
.dit-hc-header{display:flex;align-items:center;gap:7px;margin-bottom:6px}
.dit-hc-icon{font-size:1.1rem}
.dit-hc-label{font-weight:700;flex:1;color:var(--fg,#111)}
.dit-hc-badge{font-size:.75rem;font-weight:600;padding:2px 7px;border-radius:12px;background:var(--surface-2,#f4f4f4)}
.dit-hc-healthy .dit-hc-badge{color:#16a34a;background:#dcfce7}
.dit-hc-error .dit-hc-badge{color:#dc2626;background:#fee2e2}
.dit-hc-db{font-size:.74rem;color:var(--fg-muted,#666);word-break:break-all;margin-bottom:5px}
.dit-hc-error-msg{color:#dc2626;font-size:.78rem;margin:4px 0;padding:5px 8px;background:#fee2e2;border-radius:4px}
.dit-hc-latency{color:var(--fg-muted,#888);font-size:.75rem;margin-bottom:6px}
.dit-hc-details{width:100%;max-width:100%;table-layout:fixed;border-collapse:collapse;margin-top:4px}
.dit-hc-details td{max-width:0;overflow-wrap:anywhere}
.dit-hc-detail-key{width:58%;white-space:normal!important}
.dit-hc-detail-val{width:42%;white-space:normal;overflow-wrap:anywhere}
.dit-hc-details td{padding:2px 4px;border-top:1px solid var(--border,#f0f0f0)}
.dit-hc-detail-key{color:var(--fg-muted,#666);white-space:nowrap}
.dit-hc-detail-val{text-align:right;font-weight:600;color:var(--fg,#111)}
.dit-hc-refresh-info{font-size:.75rem;color:var(--fg-muted,#aaa);text-align:right;margin-top:6px}
.dit-hc-err-banner{padding:10px 14px;border:1px solid #ef4444;border-radius:6px;color:#dc2626;font-size:.85rem;background:#fff5f5}
    `;
    document.head.appendChild(s);
  }

  async function fetchHealth() {
    if (!window.DIT_AUTH || typeof window.DIT_AUTH.whoami !== 'function') {
      throw new Error('Authentication service is unavailable. Please reload and sign in again.');
    }
    // Do not trust the cached loggedInUser profile: confirm the session with the server first.
    const user = await window.DIT_AUTH.whoami();
    if (!user) throw new Error('Your session has expired. Please sign in again.');
    if (!/^(admin|administrator)$/i.test(String(user.role || ''))) {
      throw new Error('Administrator access is required to view database health.');
    }
    const headers = window.DIT_AUTH.authHeaders();
    if (!headers['x-dit-session']) throw new Error('No active administrator session. Please sign in again.');
    const r = await fetch(ENDPOINT, { headers, cache: 'no-store' });
    if (r.status === 401) throw new Error('Your administrator session is no longer valid. Please sign in again.');
    if (r.status === 403) throw new Error('Your account does not have administrator access.');
    if (!r.ok) throw new Error('Database health service returned HTTP ' + r.status);
    return r.json();
  }

  function render(panel, data) {
    const summary = `${data.healthy}/${data.totalDatabases} databases healthy`;
    panel.innerHTML = `
      <div class="dit-health-grid">
        ${(data.databases || []).map(cardHtml).join('')}
      </div>
      <div class="dit-hc-refresh-info">
        Last checked: ${new Date(data.checkedAt).toLocaleTimeString()} — ${summary}
        &nbsp;<button onclick="window.ditRefreshDbHealth()" style="font-size:.73rem;padding:2px 7px;border:1px solid var(--border,#ddd);border-radius:4px;cursor:pointer;background:transparent">↺ Refresh</button>
      </div>`;
  }

  let refreshInFlight = false;
  async function refresh() {
    if (refreshInFlight || document.hidden) return;
    refreshInFlight = true;
    const panel = document.getElementById(PANEL_ID);
    if (!panel) { refreshInFlight = false; return; }
    try {
      const data = await fetchHealth();
      injectStyles();
      render(panel, data);
    } catch (e) {
      const message = String(e && e.message || 'Unknown error');
      const safe = message.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
      panel.innerHTML = `<div class="dit-hc-err-banner">Could not load database health: ${safe}</div>`;
    } finally { refreshInFlight = false; }
  }

  window.ditRefreshDbHealth = refresh;

  // Auto-start when the panel element exists
  document.addEventListener('DOMContentLoaded', () => {
    if (!document.getElementById(PANEL_ID)) return;
    injectStyles();
    refresh();
    setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  });
})();
