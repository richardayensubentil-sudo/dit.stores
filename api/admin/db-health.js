// api/admin/db-health.js
// Admin-only endpoint: returns connection/schema health for all 6 databases.
// Passwords are NEVER included in any response.
//
// GET /api/admin/db-health
'use strict';

const { getSql, DB_URLS } = require('../../lib/db/connections');
const { requireAdmin }    = require('../../lib/db/session');

function sendJson(res, status, body) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-dit-session, Authorization');
  res.status(status).send(JSON.stringify(body));
}

/** Strip password from a connection string so it is safe to display. */
function sanitizeUrl(url) {
  if (!url) return 'not configured';
  return url.replace(/:([^@]+)@/, ':***@');
}

const MODULE_LABELS = {
  inventory: 'Inventory Management',
  clothing:  'Clothing Management',
  paystores: 'Pay Stores',
  jobcards:  'Job Cards',
  personnel: 'Personnel Management',
  shared:    'Shared / Auth / Messaging',
};

async function checkModule(module) {
  const start = Date.now();
  try {
    // Health checks are read-only: never create or alter schemas from a dashboard GET.
    // Clothing currently persists through the shared legacy storage API,
    // which is backed by the inventory Neon database.
    const backingModule = module === 'clothing' ? 'inventory' : module;
    const sql = getSql(backingModule);
    await sql`SELECT 1`;
    let details = {};

    switch (module) {
      case 'inventory': {
        const r = await sql`SELECT COUNT(*) AS n FROM app_storage`;
        const s = await sql`SELECT pg_size_pretty(pg_database_size(current_database())) AS db_size`;
        details = { storageKeys: Number(r[0].n), dbSize: s[0].db_size };
        break;
      }
      case 'clothing': {
        // IMPORTANT: clothing.html currently reads/writes through neon-storage.js
        // (/api/storage), whose backing database is INVENTORY_DATABASE_URL and
        // whose authoritative records live in app_storage under these keys.
        // Do NOT count clothing_records here: the legacy module UI does not use
        // that table, which caused the dashboard to show stale/unrelated totals.
        const storageSql = getSql('inventory');
        const keys = await storageSql`
          SELECT storage_key, storage_value
          FROM app_storage
          WHERE storage_key IN (
            'military_clothing_db_v6',
            'military_clothing_issues_v1',
            'military_clothing_receipts_v1'
          )
        `;
        const values = Object.create(null);
        for (const row of keys) values[row.storage_key] = row.storage_value;
        function parseStored(key, fallback) {
          const raw = values[key];
          if (raw == null || raw === '') return fallback;
          try { return JSON.parse(raw); } catch (_) { return null; }
        }
        const clothingState = parseStored('military_clothing_db_v6', {});
        const issueState = parseStored('military_clothing_issues_v1', []);
        const receiptState = parseStored('military_clothing_receipts_v1', []);
        const validRecords = clothingState && Array.isArray(clothingState.records);
        const validIssues = Array.isArray(issueState);
        const validReceipts = Array.isArray(receiptState);
        details = {
          records: validRecords ? clothingState.records.length : 0,
          issues: validIssues ? issueState.length : 0,
          receipts: validReceipts ? receiptState.length : 0,
          source: 'Neon app_storage (same source used by Clothing Management)',
          sourceDatabase: 'INVENTORY_DATABASE_URL',
          dataValid: validRecords && validIssues && validReceipts,
        };
        const size = await storageSql`SELECT pg_size_pretty(pg_database_size(current_database())) AS db_size`;
        details.dbSize = size[0].db_size;
        break;
      }
      case 'paystores': {
        const [r, t, s] = await Promise.all([
          sql`SELECT COUNT(*) AS n FROM pay_registries`,
          sql`SELECT COUNT(*) AS n FROM pay_transactions`,
          sql`SELECT pg_size_pretty(pg_database_size(current_database())) AS db_size`,
        ]);
        details = { registries: Number(r[0].n), transactions: Number(t[0].n), dbSize: s[0].db_size };
        break;
      }
      case 'jobcards': {
        const [r, o, s] = await Promise.all([
          sql`SELECT COUNT(*) AS n FROM job_cards`,
          sql`SELECT COUNT(*) AS n FROM job_cards WHERE status NOT IN ('Completed','Collected')`,
          sql`SELECT pg_size_pretty(pg_database_size(current_database())) AS db_size`,
        ]);
        details = { total: Number(r[0].n), open: Number(o[0].n), dbSize: s[0].db_size };
        break;
      }
      case 'personnel': {
        const [r, p, s] = await Promise.all([
          sql`SELECT COUNT(*) AS n FROM personnel`,
          sql`SELECT COUNT(*) AS n FROM personnel_notifications WHERE status = 'pending'`,
          sql`SELECT pg_size_pretty(pg_database_size(current_database())) AS db_size`,
        ]);
        details = { personnel: Number(r[0].n), pendingNotifications: Number(p[0].n), dbSize: s[0].db_size };
        break;
      }
      case 'shared': {
        const [u, se, m, s] = await Promise.all([
          sql`SELECT COUNT(*) AS n FROM users`,
          sql`SELECT COUNT(*) AS n FROM sessions WHERE expires_at > NOW()`,
          sql`SELECT COUNT(*) AS n FROM messages`,
          sql`SELECT pg_size_pretty(pg_database_size(current_database())) AS db_size`,
        ]);
        details = { users: Number(u[0].n), activeSessions: Number(se[0].n), messages: Number(m[0].n), dbSize: s[0].db_size };
        break;
      }
    }

    return {
      module,
      label: MODULE_LABELS[module] || module,
      database: sanitizeUrl(DB_URLS[backingModule]),
      status: 'healthy',
      latencyMs: Date.now() - start,
      details,
    };
  } catch (err) {
    return {
      module,
      label: MODULE_LABELS[module] || module,
      database: sanitizeUrl(DB_URLS[backingModule]),
      status: 'error',
      latencyMs: Date.now() - start,
      error: String(err.message || err).slice(0, 300),
    };
  }
}

const adminHandler = requireAdmin(async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'GET only.' });

  const modules = ['inventory', 'clothing', 'paystores', 'jobcards', 'personnel', 'shared'];
  const results = await Promise.all(modules.map(checkModule));
  const healthy = results.filter(r => r.status === 'healthy').length;

  return sendJson(res, 200, {
    checkedAt: new Date().toISOString(),
    totalDatabases: modules.length,
    healthy,
    degraded: modules.length - healthy,
    databases: results,
  });
});

// Handle preflight before authentication middleware. Actual same-origin requests
// still require a valid administrator session.
module.exports = async function dbHealthRoute(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-dit-session, Authorization');
  if (req.method === 'OPTIONS') return res.status(204).end();
  return adminHandler(req, res);
};
