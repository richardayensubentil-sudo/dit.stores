// api/paystores.js
// Pay Stores module REST API — routes all requests to dit_paystores database.
//
// GET    /api/paystores/registries         - list all registries
// POST   /api/paystores/registries         - create registry
// DELETE /api/paystores/registries/:id     - delete registry
// GET    /api/paystores/table/:id          - get table data
// POST   /api/paystores/table/:id          - add row
// PUT    /api/paystores/table/:id/:rowId   - update row
// DELETE /api/paystores/table/:id/:rowId   - delete row
// GET    /api/paystores/activity           - activity log
'use strict';

const { getPayStoresSql } = require('../lib/db/connections');
const { ensureSchema }    = require('../lib/db/schema');
const { requireAuth, canAccess, isAdmin } = require('../lib/db/session');

function sendJson(res, status, body) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-dit-session, Authorization');
  res.status(status).send(JSON.stringify(body));
}

module.exports = requireAuth(async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-dit-session, Authorization');
  if (req.method === 'OPTIONS') return res.status(204).end();

  if (!canAccess(req.user, 'payStores', 'view')) return sendJson(res, 403, { error: 'No access to Pay Stores module.' });

  try { await ensureSchema('paystores'); } catch (e) { return sendJson(res, 503, { error: 'Pay Stores database unavailable.' }); }

  const sql  = getPayStoresSql();
  const url  = new URL(req.url, `https://${req.headers.host || 'localhost'}`);
  const path = url.pathname.replace(/^\/api\/paystores\/?/, '');
  const parts = path.split('/').filter(Boolean);

  // ── Activity log ──────────────────────────────────────────────────────────
  if (parts[0] === 'activity') {
    const rows = await sql`SELECT * FROM pay_activity_log ORDER BY created_at DESC LIMIT 500`;
    return sendJson(res, 200, rows);
  }

  // ── Registries ────────────────────────────────────────────────────────────
  if (parts[0] === 'registries') {
    if (req.method === 'GET') {
      const regs = await sql`SELECT * FROM pay_registries ORDER BY name`;
      return sendJson(res, 200, regs);
    }
    if (req.method === 'POST') {
      if (!canAccess(req.user, 'payStores', 'add')) return sendJson(res, 403, { error: 'No add permission.' });
      const b = req.body || {};
      const r = await sql`INSERT INTO pay_registries (id, name, color) VALUES (${b.id||b.name?.toUpperCase().replace(/\s+/g,'_')}, ${b.name}, ${b.color||'blue'}) ON CONFLICT (id) DO NOTHING RETURNING *`;
      return sendJson(res, 201, r[0]);
    }
    if (req.method === 'DELETE' && parts[1]) {
      if (!canAccess(req.user, 'payStores', 'delete')) return sendJson(res, 403, { error: 'No delete permission.' });
      await sql`DELETE FROM pay_registries WHERE id = ${parts[1]}`;
      return sendJson(res, 204).end();
    }
  }

  // ── Table data ────────────────────────────────────────────────────────────
  if (parts[0] === 'table' && parts[1]) {
    const regId = parts[1];
    const rowId = parts[2] ? Number(parts[2]) : null;

    if (req.method === 'GET') {
      const rows = await sql`SELECT * FROM pay_transactions WHERE registry_id = ${regId} ORDER BY row_id`;
      return sendJson(res, 200, { data: rows });
    }
    if (req.method === 'POST') {
      if (!canAccess(req.user, 'payStores', 'add')) return sendJson(res, 403, { error: 'No add permission.' });
      const b = req.body || {};
      // Auto-increment row_id
      const maxRow = await sql`SELECT COALESCE(MAX(row_id), 0) AS m FROM pay_transactions WHERE registry_id = ${regId}`;
      const nextId = Number(maxRow[0].m) + 1;
      const r = await sql`
        INSERT INTO pay_transactions (registry_id, row_id, txn_date, svc_no, rank, full_name, unit, unit_of_meas, qty_in, qty_out, balance, remarks, created_by)
        VALUES (${regId}, ${nextId}, ${b.date||null}, ${b.svcNo||''}, ${b.rank||''}, ${b.name||b.fullName||''}, ${b.unit||''}, ${b.um||b.unitOfMeas||''}, ${Number(b.qtyIn)||0}, ${Number(b.qtyOut)||0}, ${Number(b.balance)||0}, ${b.remarks||''}, ${req.user.username})
        RETURNING *
      `;
      // Log activity
      await sql`INSERT INTO pay_activity_log (action, table_name, detail, quantity, created_by) VALUES ('received', ${regId}, ${'Row '+nextId}, ${Number(b.qtyIn)||0}, ${req.user.username})`.catch(() => {});
      return sendJson(res, 201, r[0]);
    }
    if (req.method === 'PUT' && rowId) {
      if (!canAccess(req.user, 'payStores', 'edit')) return sendJson(res, 403, { error: 'No edit permission.' });
      const b = req.body || {};
      await sql`UPDATE pay_transactions SET txn_date = ${b.date||null}, svc_no = ${b.svcNo||''}, rank = ${b.rank||''}, full_name = ${b.name||''}, unit = ${b.unit||''}, unit_of_meas = ${b.um||''}, qty_in = ${Number(b.qtyIn)||0}, qty_out = ${Number(b.qtyOut)||0}, balance = ${Number(b.balance)||0}, remarks = ${b.remarks||''} WHERE registry_id = ${regId} AND row_id = ${rowId}`;
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'DELETE' && rowId) {
      if (!canAccess(req.user, 'payStores', 'delete')) return sendJson(res, 403, { error: 'No delete permission.' });
      await sql`DELETE FROM pay_transactions WHERE registry_id = ${regId} AND row_id = ${rowId}`;
      return sendJson(res, 204).end();
    }
  }

  return sendJson(res, 404, { error: 'Route not found.' });
});
