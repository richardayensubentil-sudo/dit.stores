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

  // ── State snapshot (exact UI contract, from dit_paystores) ─────────────────
  if (parts[0] === 'state' && req.method === 'GET') {
    const cfgRows = await sql`SELECT config_key, config_value FROM pay_config`;
    const cfg = {};
    for (const r of cfgRows) cfg[r.config_key] = r.config_value;

    // Canonical config is authoritative once written; before the first sync it
    // is absent, so reconstruct the page contract from the normalized tables.
    let registries = cfg['payStore.registries'];
    if (!registries) {
      const regRows = await sql`SELECT id, name, color FROM pay_registries ORDER BY name`;
      let nextNum = 1;
      for (const r of regRows) {
        const m = /^(\d+)$/.exec(String(r.id)); // derive next registry number where possible
        if (m) nextNum = Math.max(nextNum, Number(m[1]) + 1);
      }
      registries = {
        registries: regRows.map(r => ({ id: r.id, name: r.name, color: r.color })),
        nextRegistryNum: nextNum,
      };
    }

    const deptRows = await sql`SELECT dept_name FROM pay_dept_history ORDER BY used_at DESC`;
    const deptHistory = Array.isArray(cfg['payStore.deptHistory'])
      ? cfg['payStore.deptHistory']
      : deptRows.map(d => d.dept_name).reverse();

    const regIds = Array.isArray(registries.registries) ? registries.registries.map(r => r.id) : [];
    const tables = {};
    for (const id of regIds) {
      const rows = await sql`SELECT * FROM pay_transactions WHERE registry_id = ${id} ORDER BY row_id`;
      const order = cfg['payStore.sortOrder.' + id] || [];
      tables[id] = {
        data: rows.map(r => ({
          id: r.row_id, date: r.txn_date, svcNo: r.svc_no, rank: r.rank, name: r.full_name,
          unit: r.unit, um: r.unit_of_meas, qtyIn: Number(r.qty_in), qtyOut: Number(r.qty_out),
          balance: Number(r.balance), remarks: r.remarks, user: r.created_by,
        })),
        nextId: rows.length ? Number(rows[rows.length - 1].row_id) + 1 : 1,
        sortOrder: order,
      };
    }
    return sendJson(res, 200, { registries, tables, deptHistory });
  }

  // ── Full sync (authoritative canonical payload + normalized mirror) ─────────
  if (parts[0] === 'sync' && req.method === 'POST') {
    if (!canAccess(req.user, 'payStores', 'edit') && !canAccess(req.user, 'payStores', 'add')) {
      return sendJson(res, 403, { error: 'No write permission.' });
    }
    const b = req.body || {};

    // Partial-payload contract: each top-level member is applied only when the
    // client actually sent it. A table-only save must never be interpreted as
    // "clear every registry", and a missing table must never clear that table.
    const providedRegistries = b.registries !== undefined;
    const providedTables = b.tables !== undefined && typeof b.tables === 'object' && b.tables !== null;
    if (!providedRegistries && !providedTables && !Array.isArray(b.deptHistory)) {
      return sendJson(res, 400, { error: 'Nothing to sync: send registries, tables, or deptHistory.' });
    }

    const registries = providedRegistries ? b.registries : null;
    const tables = providedTables ? b.tables : {};

    let regList = [];
    if (providedRegistries) {
      if (!registries || typeof registries !== 'object' || !Array.isArray(registries.registries)) {
        return sendJson(res, 400, { error: 'registries must be an object containing a registries array.' });
      }
      regList = registries.registries;
      // Non-destructive guard: refuse to clear an existing registry set.
      if (regList.length === 0) {
        const existing = await sql`SELECT COUNT(*) AS n FROM pay_registries`;
        if (Number(existing[0].n) > 0) {
          return sendJson(res, 409, { error: 'Refusing to replace ' + Number(existing[0].n) + ' existing pay-store registries with an empty list. Reload the module data and retry.' });
        }
      }
      // Canonical config row (single source of truth for the page contract).
      await sql`
        INSERT INTO pay_config (config_key, config_value)
        VALUES ('payStore.registries', ${JSON.stringify(registries)}::jsonb)
        ON CONFLICT (config_key) DO UPDATE SET config_value = EXCLUDED.config_value, updated_at = NOW()
      `;
    }

    if (Array.isArray(b.deptHistory)) {
      await sql`
        INSERT INTO pay_config (config_key, config_value)
        VALUES ('payStore.deptHistory', ${JSON.stringify(b.deptHistory)}::jsonb)
        ON CONFLICT (config_key) DO UPDATE SET config_value = EXCLUDED.config_value, updated_at = NOW()
      `;
    }

    const keepRegIds = [];
    const providedRegIds = new Set();
    if (providedRegistries) {
      for (const reg of regList) {
        if (!reg || !reg.id) continue;
        keepRegIds.push(String(reg.id));
        providedRegIds.add(String(reg.id));
        await sql`
          INSERT INTO pay_registries (id, name, color)
          VALUES (${reg.id}, ${reg.name || ''}, ${reg.color || 'blue'})
          ON CONFLICT (id) DO UPDATE
            SET name = EXCLUDED.name, color = EXCLUDED.color, updated_at = NOW()
        `;
      }
      if (keepRegIds.length) {
        await sql`DELETE FROM pay_registries WHERE id <> ALL(${keepRegIds}::text[])`;
      } else {
        await sql`DELETE FROM pay_registries`;
      }
    }

    if (providedTables) {
      for (const [tableId, t] of Object.entries(tables)) {
        if (!tableId || !t || typeof t !== 'object' || !Array.isArray(t.data)) continue;
        // Guarantee the registry row exists before inserting ledger rows.
        const regExists = await sql`SELECT id FROM pay_registries WHERE id = ${tableId} LIMIT 1`;
        if (!regExists.length && !providedRegIds.has(tableId)) {
          await sql`
            INSERT INTO pay_registries (id, name, color)
            VALUES (${tableId}, ${tableId}, 'blue')
            ON CONFLICT (id) DO NOTHING
          `;
        }
        const rows = t.data;
        const keepRowIds = [];
        const usedRowIds = new Set();
        let seq = 1;
        for (const row of rows) {
          let rowId = Number(row.id);
          if (!Number.isSafeInteger(rowId) || rowId <= 0 || usedRowIds.has(rowId)) rowId = seq;
          usedRowIds.add(rowId);
          seq = Math.max(seq, rowId + 1);
          keepRowIds.push(rowId);
          await sql`
            INSERT INTO pay_transactions (registry_id, row_id, txn_date, svc_no, rank, full_name, unit, unit_of_meas, qty_in, qty_out, balance, remarks, created_by)
            VALUES (${tableId}, ${rowId}, ${row.date || null}, ${row.svcNo || ''}, ${row.rank || ''}, ${row.name || ''},
                    ${row.unit || ''}, ${row.um || ''}, ${Number(row.qtyIn) || 0}, ${Number(row.qtyOut) || 0},
                    ${Number(row.balance) || 0}, ${row.remarks || ''}, ${row.user || req.user.username})
            ON CONFLICT (registry_id, row_id) DO UPDATE
              SET txn_date = EXCLUDED.txn_date, svc_no = EXCLUDED.svc_no, rank = EXCLUDED.rank,
                  full_name = EXCLUDED.full_name, unit = EXCLUDED.unit, unit_of_meas = EXCLUDED.unit_of_meas,
                  qty_in = EXCLUDED.qty_in, qty_out = EXCLUDED.qty_out, balance = EXCLUDED.balance,
                  remarks = EXCLUDED.remarks
          `;
        }
        // Non-destructive guard: an empty row list may only clear a populated
        // table when the client explicitly confirms hydration with allowTableClear.
        if (keepRowIds.length === 0) {
          const existingRows = await sql`SELECT COUNT(*) AS n FROM pay_transactions WHERE registry_id = ${tableId}`;
          if (Number(existingRows[0].n) > 0 && b.allowTableClear !== true) {
            return sendJson(res, 409, { error: 'Refusing to clear ' + Number(existingRows[0].n) + ' existing ledger rows for ' + tableId + ' from an unconfirmed empty table. Reload the pay-store data and retry.' });
          }
        }
        if (keepRowIds.length) {
          await sql`DELETE FROM pay_transactions WHERE registry_id = ${tableId} AND row_id <> ALL(${keepRowIds}::int[])`;
        } else {
          await sql`DELETE FROM pay_transactions WHERE registry_id = ${tableId}`;
        }
        if (Array.isArray(t.sortOrder)) {
          await sql`
            INSERT INTO pay_config (config_key, config_value)
            VALUES (${'payStore.sortOrder.' + tableId}, ${JSON.stringify(t.sortOrder)}::jsonb)
            ON CONFLICT (config_key) DO UPDATE SET config_value = EXCLUDED.config_value, updated_at = NOW()
          `;
        }
      }
    }

    if (Array.isArray(b.deptHistory)) {
      for (const name of b.deptHistory) {
        await sql`
          INSERT INTO pay_dept_history (dept_name) VALUES (${name})
          ON CONFLICT (dept_name) DO UPDATE SET used_at = NOW()
        `;
      }
    }

    const txnCount = await sql`SELECT COUNT(*) AS n FROM pay_transactions`;
    const regCount = await sql`SELECT COUNT(*) AS n FROM pay_registries`;
    return sendJson(res, 200, {
      ok: true,
      transactions: Number(txnCount[0].n),
      registries: Number(regCount[0].n),
      applied: { registries: providedRegistries, tables: providedTables, deptHistory: Array.isArray(b.deptHistory) },
    });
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
