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

  // ── Config registry (module-scoped key/value) ─────────────────────────────
  const CONFIG_KEYS = new Set([
    'dit_custom_arms', 'dit_removed_arms', 'dit_custom_categories',
    'dit_personnel_cell_directory_v1', 'dit_personnel_removed_v1',
  ]);
  if (sub === 'config') {
    if (req.method === 'GET') {
      const rows = await sql`SELECT config_key, config_value FROM personnel_config`;
      const out = {};
      for (const r of rows) out[r.config_key] = r.config_value;
      return sendJson(res, 200, out);
    }
    if (req.method === 'PUT') {
      if (!canAccess(req.user, 'personnel', 'edit')) return sendJson(res, 403, { error: 'No edit permission.' });
      const body = req.body || {};
      for (const [key, value] of Object.entries(body)) {
        if (!CONFIG_KEYS.has(key)) return sendJson(res, 400, { error: 'Unknown personnel config key: ' + key });
        await sql`
          INSERT INTO personnel_config (config_key, config_value)
          VALUES (${key}, ${JSON.stringify(value)}::jsonb)
          ON CONFLICT (config_key) DO UPDATE
            SET config_value = EXCLUDED.config_value, updated_at = NOW()
        `;
      }
      return sendJson(res, 200, { ok: true });
    }
  }

  // ── State snapshot (exact UI contract) ──────────────────────────────────────
  if (sub === 'state' && req.method === 'GET') {
    const rows = await sql`SELECT * FROM personnel ORDER BY full_name`;
    const cfgRows = await sql`SELECT config_key, config_value FROM personnel_config`;
    const config = {};
    for (const r of cfgRows) config[r.config_key] = r.config_value;
    const personnel = rows.map(r => ({
      id: r.id, no: r.svc_no, rank: r.rank, name: r.full_name, sex: r.sex,
      arm: r.arm, loc: r.location, cell: r.cell, contactNo: r.contact_no,
      status: r.status, personnelType: r.personnel_type,
      sourceModule: r.source_module, userId: r.added_by,
    }));
    return sendJson(res, 200, { personnel, config });
  }

  // ── Full sync (authoritative replace within personnel module) ──────────────
  if (sub === 'sync' && req.method === 'POST') {
    if (!canAccess(req.user, 'personnel', 'edit')) return sendJson(res, 403, { error: 'No edit permission.' });
    const b = req.body || {};
    const list = Array.isArray(b.personnel) ? b.personnel : null;
    if (!list) return sendJson(res, 400, { error: 'personnel array is required.' });

    // Non-destructive guard: refuse to clear an existing personnel roster.
    if (list.length === 0) {
      const existing = await sql`SELECT COUNT(*) AS n FROM personnel`;
      if (Number(existing[0].n) > 0) {
        return sendJson(res, 409, { error: 'Refusing to replace ' + Number(existing[0].n) + ' existing personnel records with an empty list. Reload the module data and retry.' });
      }
    }

    for (const p of list) {
      const svcNo = String(p.no || p.svcNo || '').trim();
      if (!svcNo) continue;
      await sql`
        INSERT INTO personnel (id, svc_no, rank, full_name, sex, arm, location, cell, contact_no, status, personnel_type, source_module, added_by)
        VALUES (${p.id || `p_${svcNo}`}, ${svcNo}, ${p.rank || ''}, ${p.name || ''}, ${p.sex || ''},
                ${p.arm || ''}, ${p.loc || p.location || ''}, ${p.cell || ''}, ${p.contactNo || ''},
                ${p.status || 'Active'}, ${p.personnelType || 'military'}, ${p.sourceModule || 'personnel'}, ${p.userId || req.user.username})
        ON CONFLICT (svc_no) DO UPDATE
          SET rank = EXCLUDED.rank, full_name = EXCLUDED.full_name, sex = EXCLUDED.sex,
              arm = EXCLUDED.arm, location = EXCLUDED.location, cell = EXCLUDED.cell,
              contact_no = EXCLUDED.contact_no, status = EXCLUDED.status, updated_at = NOW()
      `;
    }
    const removed = Array.isArray(b.removedSvcNos) ? b.removedSvcNos.map(String) : [];
    for (const svcNo of removed) {
      await sql`DELETE FROM personnel WHERE svc_no = ${svcNo}`;
    }
    if (b.config && typeof b.config === 'object') {
      for (const [key, value] of Object.entries(b.config)) {
        if (!CONFIG_KEYS.has(key)) return sendJson(res, 400, { error: 'Unknown personnel config key: ' + key });
        await sql`
          INSERT INTO personnel_config (config_key, config_value)
          VALUES (${key}, ${JSON.stringify(value)}::jsonb)
          ON CONFLICT (config_key) DO UPDATE
            SET config_value = EXCLUDED.config_value, updated_at = NOW()
        `;
      }
    }
    const count = await sql`SELECT COUNT(*) AS n FROM personnel`;
    return sendJson(res, 200, { ok: true, personnel: Number(count[0].n) });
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
