// api/storage.js
// Inventory-scoped legacy storage API — hardened.
//
// Security contract:
//   • Every request requires a valid server-side session.
//   • Only inventory-owned keys are addressable; a server-side whitelist maps
//     key names to the Inventory module. No other module's data is reachable.
//   • The old unauthenticated full-store dump is permanently retired (410).
//   • Reads require inventory view permission; writes require edit/add;
//     deletes require delete. PUT supports revision compare-and-set (409).
'use strict';

const { neon } = require('@neondatabase/serverless');
const { requireAuth, canAccess } = require('../lib/db/session');
const { ensureSchema } = require('../lib/db/schema');

const DATABASE_URL = process.env.INVENTORY_DATABASE_URL || process.env.DATABASE_URL || '';
if (!DATABASE_URL) {
  console.error('[storage] FATAL: Neither INVENTORY_DATABASE_URL nor DATABASE_URL is set.');
}
let _sql = null;
function getSql() {
  if (!DATABASE_URL) throw new Error('INVENTORY_DATABASE_URL/DATABASE_URL is not set.');
  if (!_sql) _sql = neon(DATABASE_URL);
  return _sql;
}

// Inventory-owned keys only. Anything not on this list is rejected.
const INVENTORY_KEYS = new Set([
  'dit_stores_data_v33',
  'dit_stores_data_v32',
  'dit_departments_v1',
  'dit_theme',
  'colVisByScope',
  'safeKeepingItems',
  'safeKeepingMigrated',
  'safeKeepingPersonnel',
]);
// Per-department safe-keeping keys are dynamic: safeKeepingItems_<DEPT>.
function isInventoryKey(key) {
  return INVENTORY_KEYS.has(key) || /^safeKeepingItems_[A-Za-z0-9 _-]+$/.test(key);
}

function getKey(req) {
  const url = new URL(req.url, `https://${req.headers.host || 'localhost'}`);
  const prefix = '/api/storage/';
  if (url.pathname.startsWith(prefix)) {
    const raw = url.pathname.slice(prefix.length);
    return raw ? decodeURIComponent(raw) : null;
  }
  return null;
}

function sendJson(res, status, body) {
  res.setHeader('Content-Type', 'application/json');
  res.status(status).send(JSON.stringify(body));
}

function applyCors(req, res, methods) {
  const origin = process.env.ALLOWED_ORIGIN || '';
  if (origin && req.headers.origin === origin) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', methods + ', OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-dit-session, Authorization');
  res.setHeader('Cache-Control', 'no-store');
}

module.exports = async function route(req, res) {
  applyCors(req, res, 'GET, PUT, DELETE');
  if (req.method === 'OPTIONS') return res.status(204).end();

  // ── Retired unauthenticated full-store dump ────────────────────────────────
  if (req.method === 'GET' && getKey(req) === null) {
    return sendJson(res, 410, {
      retired: true,
      error: 'The generic full-store dump endpoint has been retired. Use the authenticated module APIs.',
      inventoryKeysEndpoint: '/api/storage/<inventory-key>',
    });
  }

  return requireAuth(async function handler(req2, res2) {
    if (!canAccess(req2.user, 'inventory', 'view') && !canAccess(req2.user, 'inventories', 'view')) {
      return sendJson(res2, 403, { error: 'No access to Inventory module.' });
    }
    try { await ensureSchema('inventory'); }
    catch (err) {
      console.error('[storage] schema check failed:', err.message || err);
      return sendJson(res2, 503, { error: 'Inventory database unavailable: ' + String(err.message || err).slice(0, 200) });
    }

    const sql = getSql();
    const key = getKey(req2);

    if (!isInventoryKey(key)) {
      return sendJson(res2, 404, { error: 'Unknown inventory storage key.' });
    }

    try {
      if (req2.method === 'GET') {
        const rows = await sql`SELECT storage_value, revision FROM app_storage WHERE storage_key = ${key}`;
        if (!rows[0]) return sendJson(res2, 200, { value: null, revision: 0 });
        return sendJson(res2, 200, { value: rows[0].storage_value, revision: Number(rows[0].revision || 1) });
      }

      if (req2.method === 'PUT') {
        if (!canAccess(req2.user, 'inventory', 'edit') && !canAccess(req2.user, 'inventory', 'add')
            && !canAccess(req2.user, 'inventories', 'edit') && !canAccess(req2.user, 'inventories', 'add')) {
          return sendJson(res2, 403, { error: 'No write permission for Inventory.' });
        }
        let value; let expectedRevision = null;
        if (req2.body && typeof req2.body === 'object' && typeof req2.body.value === 'string') {
          value = req2.body.value;
          if (Object.prototype.hasOwnProperty.call(req2.body, 'expectedRevision')) {
            const candidate = Number(req2.body.expectedRevision);
            if (!Number.isSafeInteger(candidate) || candidate < 0) {
              return sendJson(res2, 400, { error: 'expectedRevision must be a non-negative integer.' });
            }
            expectedRevision = candidate;
          }
        } else if (typeof req2.body === 'string') {
          try {
            const parsed = JSON.parse(req2.body);
            value = typeof parsed.value === 'string' ? parsed.value : req2.body;
          } catch { value = req2.body; }
        } else {
          return sendJson(res2, 400, { error: '"value" must be a string in the JSON body.' });
        }

        const byteLen = Buffer.byteLength(value, 'utf8');
        if (byteLen > 8 * 1024 * 1024) {
          return sendJson(res2, 413, { error: `Value too large (${(byteLen / 1048576).toFixed(2)} MB).` });
        }

        if (expectedRevision !== null) {
          let rows;
          if (expectedRevision === 0) {
            rows = await sql`
              INSERT INTO app_storage (storage_key, storage_value, updated_at, revision)
              VALUES (${key}, ${value}, NOW(), 1)
              ON CONFLICT (storage_key) DO NOTHING
              RETURNING revision
            `;
          } else {
            rows = await sql`
              UPDATE app_storage
                 SET storage_value = ${value}, updated_at = NOW(), revision = revision + 1
               WHERE storage_key = ${key} AND revision = ${expectedRevision}
              RETURNING revision
            `;
          }
          if (!rows || rows.length !== 1) {
            return sendJson(res2, 409, { error: 'Inventory changed in Neon after this page loaded. Your update was not applied. Refresh the inventory and try again.' });
          }
          return sendJson(res2, 200, { revision: Number(rows[0].revision) });
        }

        await sql`
          INSERT INTO app_storage (storage_key, storage_value, updated_at, revision)
          VALUES (${key}, ${value}, NOW(), 1)
          ON CONFLICT (storage_key) DO UPDATE
            SET storage_value = EXCLUDED.storage_value,
                updated_at    = NOW(),
                revision      = app_storage.revision + 1
        `;
        return sendJson(res2, 200, { ok: true });
      }

      if (req2.method === 'DELETE') {
        if (!canAccess(req2.user, 'inventory', 'delete') && !canAccess(req2.user, 'inventories', 'delete')) {
          return sendJson(res2, 403, { error: 'No delete permission for Inventory.' });
        }
        await sql`DELETE FROM app_storage WHERE storage_key = ${key}`;
        return res2.status(204).end();
      }

      return sendJson(res2, 405, { error: 'Method not allowed.' });
    } catch (err) {
      console.error(`[storage] ${req2.method} ${key} failed:`, err.message || err);
      const msg = err.message || String(err);
      if (msg.includes('ECONNREFUSED') || msg.includes('ETIMEDOUT') || msg.includes('connect')) {
        _sql = null;
        return sendJson(res2, 503, { error: 'Database connection failed. Please try again.' });
      }
      return sendJson(res2, 500, { error: 'Storage error: ' + msg.slice(0, 200) });
    }
  })(req, res);
};
