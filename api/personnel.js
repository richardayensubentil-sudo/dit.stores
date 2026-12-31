// api/personnel.js
// Personnel module REST API — routes all requests to dit_personnel database.
//
// GET    /api/personnel          - list all personnel
// GET    /api/personnel/:svcNo   - get one person
// POST   /api/personnel          - create
// PUT    /api/personnel/:svcNo   - upsert
// PATCH  /api/personnel/:svcNo   - partial update
// DELETE /api/personnel/:svcNo   - delete
// GET    /api/personnel/notifications  - admin: get personnel notifications
// PATCH  /api/personnel/notifications/:id - admin: update notification status
'use strict';

const { getPersonnelSql } = require('../lib/db/connections');
const { ensureSchema }    = require('../lib/db/schema');
const { requireAuth, canAccess, isAdmin } = require('../lib/db/session');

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

  if (!canAccess(req.user, 'personnel', 'view')) return sendJson(res, 403, { error: 'No access to Personnel module.' });

  try { await ensureSchema('personnel'); } catch (e) { return sendJson(res, 503, { error: 'Personnel database unavailable.' }); }

  const sql = getPersonnelSql();
  const url = new URL(req.url, `https://${req.headers.host || 'localhost'}`);
  const sub = url.pathname.replace(/^\/api\/personnel\/?/, '');

  // ── Notifications (admin only) ────────────────────────────────────────────
  if (sub === 'notifications' || sub.startsWith('notifications/')) {
    if (!isAdmin(req.user)) return sendJson(res, 403, { error: 'Admin only.' });

    if (req.method === 'GET') {
      const notifs = await sql`SELECT * FROM personnel_notifications ORDER BY created_at DESC LIMIT 500`;
      return sendJson(res, 200, notifs);
    }
    if (req.method === 'PATCH') {
      const nId = sub.replace('notifications/', '');
      const { status, read } = req.body || {};
      await sql`UPDATE personnel_notifications SET status = ${status||null}, read = ${read??false}, updated_at = NOW() WHERE id = ${nId}`;
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST') {
      const b = req.body || {};
      const r = await sql`
        INSERT INTO personnel_notifications (id, type, module, record, actor_name, status, read)
        VALUES (${b.id||`notif_${Date.now()}`}, ${b.type||''}, ${b.module||'Personnel Management'}, ${JSON.stringify(b.record||{})}::jsonb, ${b.actorName||req.user.username}, ${b.status||'pending'}, FALSE)
        ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, updated_at = NOW()
        RETURNING *
      `;
      return sendJson(res, 201, r[0]);
    }
  }

  // ── List / create ─────────────────────────────────────────────────────────
  if (!sub || sub === '') {
    if (req.method === 'GET') {
      const q    = url.searchParams.get('q') || '';
      const rows = q
        ? await sql`SELECT * FROM personnel WHERE full_name ILIKE ${'%'+q+'%'} OR svc_no ILIKE ${'%'+q+'%'} ORDER BY full_name LIMIT 500`
        : await sql`SELECT * FROM personnel ORDER BY full_name LIMIT 2000`;
      return sendJson(res, 200, rows);
    }
    if (req.method === 'POST') {
      if (!canAccess(req.user, 'personnel', 'add')) return sendJson(res, 403, { error: 'No add permission.' });
      const b = req.body || {};
      if (!b.svcNo && !b.no) return sendJson(res, 400, { error: 'svcNo is required.' });
      const svcNo = String(b.svcNo || b.no).trim();
      const r = await sql`
        INSERT INTO personnel (id, svc_no, rank, full_name, sex, arm, location, cell, contact_no, status, personnel_type, source_module, added_by)
        VALUES (${b.id||`p_${Date.now()}`}, ${svcNo}, ${b.rank||''}, ${b.name||b.fullName||''}, ${b.sex||''}, ${b.arm||''}, ${b.loc||b.location||''}, ${b.cell||''}, ${b.contactNo||''}, ${b.status||'Active'}, ${b.personnelType||'military'}, 'personnel', ${req.user.username})
        ON CONFLICT (svc_no) DO UPDATE SET rank = EXCLUDED.rank, full_name = EXCLUDED.full_name, updated_at = NOW()
        RETURNING *
      `;
      return sendJson(res, 201, r[0]);
    }
  }

  // ── Single person ─────────────────────────────────────────────────────────
  const svcNo = decodeURIComponent(sub);
  if (req.method === 'GET') {
    const rows = await sql`SELECT * FROM personnel WHERE svc_no = ${svcNo} LIMIT 1`;
    if (!rows.length) return sendJson(res, 404, { error: 'Personnel record not found.' });
    return sendJson(res, 200, rows[0]);
  }
  if (req.method === 'PUT') {
    if (!canAccess(req.user, 'personnel', 'edit') && !canAccess(req.user, 'personnel', 'add')) return sendJson(res, 403, { error: 'No write permission.' });
    const b = req.body || {};
    const r = await sql`
      INSERT INTO personnel (id, svc_no, rank, full_name, sex, arm, location, cell, contact_no, status, personnel_type, source_module, added_by)
      VALUES (${b.id||`p_${Date.now()}`}, ${svcNo}, ${b.rank||''}, ${b.name||b.fullName||''}, ${b.sex||''}, ${b.arm||''}, ${b.loc||b.location||''}, ${b.cell||''}, ${b.contactNo||''}, ${b.status||'Active'}, ${b.personnelType||'military'}, 'personnel', ${req.user.username})
      ON CONFLICT (svc_no) DO UPDATE
         SET rank = EXCLUDED.rank, full_name = EXCLUDED.full_name, sex = EXCLUDED.sex,
             arm = EXCLUDED.arm, location = EXCLUDED.location, cell = EXCLUDED.cell,
             contact_no = EXCLUDED.contact_no, status = EXCLUDED.status, updated_at = NOW()
      RETURNING *
    `;
    return sendJson(res, 200, r[0]);
  }
  if (req.method === 'PATCH') {
    if (!canAccess(req.user, 'personnel', 'edit')) return sendJson(res, 403, { error: 'No edit permission.' });
    const b = req.body || {};
    await sql`UPDATE personnel SET status = COALESCE(${b.status||null}, status), cell = COALESCE(${b.cell||null}, cell), location = COALESCE(${b.loc||b.location||null}, location), updated_at = NOW() WHERE svc_no = ${svcNo}`;
    return sendJson(res, 200, { ok: true });
  }
  if (req.method === 'DELETE') {
    if (!canAccess(req.user, 'personnel', 'delete')) return sendJson(res, 403, { error: 'No delete permission.' });
    await sql`DELETE FROM personnel WHERE svc_no = ${svcNo}`;
    return sendJson(res, 204).end();
  }
  return sendJson(res, 405, { error: 'Method not allowed.' });
});
