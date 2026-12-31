// api/clothing.js
// Clothing module REST API — routes all requests to dit_clothing database.
// Every request requires a valid session. Write ops require clothing add/edit/delete.
//
// GET    /api/clothing               - list all clothing records
// GET    /api/clothing?svcNo=X       - get one record by service number
// POST   /api/clothing               - create record
// PUT    /api/clothing/:svcNo        - upsert record
// PATCH  /api/clothing/:svcNo        - partial update (item flags etc.)
// DELETE /api/clothing/:svcNo        - delete record
// GET    /api/clothing/config        - get module config
// PUT    /api/clothing/config        - save module config (admin)
// GET    /api/clothing/issues        - list all issue events
// POST   /api/clothing/issues        - record an issue event
'use strict';

const { getClothingSql } = require('../lib/db/connections');
const { ensureSchema }   = require('../lib/db/schema');
const { requireAuth, requireAdmin, canAccess, isAdmin } = require('../lib/db/session');

function sendJson(res, status, body) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-dit-session, Authorization');
  res.status(status).send(JSON.stringify(body));
}

module.exports = requireAuth(async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-dit-session, Authorization');
  if (req.method === 'OPTIONS') return res.status(204).end();

  if (!canAccess(req.user, 'clothing', 'view')) return sendJson(res, 403, { error: 'No access to Clothing module.' });

  try { await ensureSchema('clothing'); } catch (e) { return sendJson(res, 503, { error: 'Clothing database unavailable.' }); }

  const sql = getClothingSql();
  const url = new URL(req.url, `https://${req.headers.host || 'localhost'}`);
  const sub = url.pathname.replace(/^\/api\/clothing\/?/, '');

  // ── Config routes ──────────────────────────────────────────────────────────
  if (sub === 'config') {
    if (req.method === 'GET') {
      const rows = await sql`SELECT config_value FROM clothing_config WHERE config_key = 'military_clothing_config_v3'`;
      return sendJson(res, 200, rows[0]?.config_value || {});
    }
    if (req.method === 'PUT') {
      if (!isAdmin(req.user)) return sendJson(res, 403, { error: 'Admin only.' });
      await sql`INSERT INTO clothing_config (config_key, config_value) VALUES ('military_clothing_config_v3', ${JSON.stringify(req.body)}::jsonb) ON CONFLICT (config_key) DO UPDATE SET config_value = EXCLUDED.config_value, updated_at = NOW()`;
      return sendJson(res, 200, { ok: true });
    }
  }

  // ── Issue routes ───────────────────────────────────────────────────────────
  if (sub === 'issues') {
    if (req.method === 'GET') {
      const issues = await sql`SELECT * FROM clothing_issues ORDER BY created_at DESC`;
      return sendJson(res, 200, issues);
    }
    if (req.method === 'POST') {
      if (!canAccess(req.user, 'clothing', 'add')) return sendJson(res, 403, { error: 'No add permission.' });
      const b = req.body || {};
      const r = await sql`
        INSERT INTO clothing_issues (issue_key, issue_name, issue_date, personnel, created_by)
        VALUES (${b.itemKey||''}, ${b.itemName||''}, ${b.date||null}, ${JSON.stringify(b.personnel||[])}::jsonb, ${req.user.username})
        RETURNING *
      `;
      return sendJson(res, 201, r[0]);
    }
  }

  // ── Record routes — list / create ─────────────────────────────────────────
  if (!sub || sub === '') {
    if (req.method === 'GET') {
      const q   = url.searchParams.get('q') || '';
      const rows = q
        ? await sql`SELECT * FROM clothing_records WHERE svc_no ILIKE ${'%'+q+'%'} OR name ILIKE ${'%'+q+'%'} ORDER BY svc_no LIMIT 200`
        : await sql`SELECT * FROM clothing_records ORDER BY svc_no LIMIT 2000`;
      return sendJson(res, 200, rows);
    }
    if (req.method === 'POST') {
      if (!canAccess(req.user, 'clothing', 'add')) return sendJson(res, 403, { error: 'No add permission.' });
      const b = req.body || {};
      const r = await sql`
        INSERT INTO clothing_records (svc_no, rank, name, unit, location, sex, dept, items)
        VALUES (${b.svcNo||''}, ${b.rank||''}, ${b.name||''}, ${b.unit||''}, ${b.cloc||b.location||''}, ${b.sex||''}, ${b.dept||''}, ${JSON.stringify(b.items||{})}::jsonb)
        RETURNING *
      `;
      return sendJson(res, 201, r[0]);
    }
  }

  // ── Single record by svcNo ────────────────────────────────────────────────
  const svcNo = decodeURIComponent(sub);
  if (req.method === 'GET') {
    const rows = await sql`SELECT * FROM clothing_records WHERE svc_no = ${svcNo} LIMIT 1`;
    if (!rows.length) return sendJson(res, 404, { error: 'Record not found.' });
    return sendJson(res, 200, rows[0]);
  }
  if (req.method === 'PUT') {
    if (!canAccess(req.user, 'clothing', 'edit') && !canAccess(req.user, 'clothing', 'add')) return sendJson(res, 403, { error: 'No write permission.' });
    const b = req.body || {};
    const r = await sql`
      INSERT INTO clothing_records (svc_no, rank, name, unit, location, sex, dept, items)
      VALUES (${svcNo}, ${b.rank||''}, ${b.name||''}, ${b.unit||''}, ${b.cloc||b.location||''}, ${b.sex||''}, ${b.dept||''}, ${JSON.stringify(b.items||{})}::jsonb)
      ON CONFLICT (svc_no) DO UPDATE
         SET rank = EXCLUDED.rank, name = EXCLUDED.name, unit = EXCLUDED.unit,
             location = EXCLUDED.location, sex = EXCLUDED.sex, dept = EXCLUDED.dept,
             items = EXCLUDED.items, updated_at = NOW()
      RETURNING *
    `;
    return sendJson(res, 200, r[0]);
  }
  if (req.method === 'PATCH') {
    if (!canAccess(req.user, 'clothing', 'edit')) return sendJson(res, 403, { error: 'No edit permission.' });
    const b = req.body || {};
    // Merge item flags only
    const existing = await sql`SELECT items FROM clothing_records WHERE svc_no = ${svcNo}`;
    if (!existing.length) return sendJson(res, 404, { error: 'Record not found.' });
    const merged = Object.assign({}, existing[0].items || {}, b.items || {});
    await sql`UPDATE clothing_records SET items = ${JSON.stringify(merged)}::jsonb, updated_at = NOW() WHERE svc_no = ${svcNo}`;
    return sendJson(res, 200, { ok: true });
  }
  if (req.method === 'DELETE') {
    if (!canAccess(req.user, 'clothing', 'delete')) return sendJson(res, 403, { error: 'No delete permission.' });
    await sql`DELETE FROM clothing_records WHERE svc_no = ${svcNo}`;
    return sendJson(res, 204).end();
  }
  return sendJson(res, 405, { error: 'Method not allowed.' });
});
