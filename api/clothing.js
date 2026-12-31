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

  // ── State snapshot (exact UI contract, from dit_clothing) ───────────────────
  if (sub === 'state' && req.method === 'GET') {
    const recs = await sql`SELECT record_json, svc_no FROM clothing_records ORDER BY svc_no`;
    const cfgRows = await sql`SELECT config_key, config_value FROM clothing_config`;
    const cfg = {};
    for (const r of cfgRows) cfg[r.config_key] = r.config_value;
    const issues = await sql`SELECT issue_key, issue_name, issue_date, personnel, created_at FROM clothing_issues ORDER BY created_at DESC`;
    const receipts = await sql`SELECT receipt_ref, items, received_by, created_at FROM clothing_receipts ORDER BY created_at DESC`;
    const records = recs.map(r => (r.record_json && typeof r.record_json === 'object' && Object.keys(r.record_json).length)
      ? r.record_json
      : { svcNo: r.svc_no });
    const db = cfg['military_clothing_db_v6'] || {};
    return sendJson(res, 200, {
      db: { records, nextOfficer: db.nextOfficer || 1, nextSoldier: db.nextSoldier || 1 },
      config: cfg['military_clothing_config_v3'] || {},
      issues: issues.map(i => ({ itemKey: i.issue_key, itemName: i.issue_name, date: i.issue_date, personnel: i.personnel })),
      receipts: receipts.map(r => ({ receiptRef: r.receipt_ref, items: r.items, receivedBy: r.received_by, createdAt: r.created_at })),
      savedForms: cfg['military_saved_forms_v3'] || [],
    });
  }

  // ── Full sync (authoritative canonical payload + normalized rows) ───────────
  if (sub === 'sync' && req.method === 'POST') {
    if (!canAccess(req.user, 'clothing', 'edit') && !canAccess(req.user, 'clothing', 'add')) {
      return sendJson(res, 403, { error: 'No write permission.' });
    }
    const b = req.body || {};
    const records = Array.isArray(b.db && b.db.records) ? b.db.records : null;
    if (!records) return sendJson(res, 400, { error: 'db.records array is required.' });

    // Non-destructive guard: refuse to replace a populated module with an empty
    // dataset. Bulk clears must be an explicit, separately reviewed operation.
    if (records.length === 0) {
      const existing = await sql`SELECT COUNT(*) AS n FROM clothing_records`;
      if (Number(existing[0].n) > 0) {
        return sendJson(res, 409, { error: 'Refusing to replace ' + Number(existing[0].n) + ' existing clothing records with an empty list. Reload the module data and retry.' });
      }
    }
    const dbPayload = b.db;

    // 1) Canonical config rows (single source of truth for the page contract).
    await sql`
      INSERT INTO clothing_config (config_key, config_value)
      VALUES ('military_clothing_db_v6', ${JSON.stringify(dbPayload)}::jsonb)
      ON CONFLICT (config_key) DO UPDATE
        SET config_value = EXCLUDED.config_value, updated_at = NOW()
    `;
    if (b.config && typeof b.config === 'object') {
      await sql`
        INSERT INTO clothing_config (config_key, config_value)
        VALUES ('military_clothing_config_v3', ${JSON.stringify(b.config)}::jsonb)
        ON CONFLICT (config_key) DO UPDATE SET config_value = EXCLUDED.config_value, updated_at = NOW()
      `;
    }
    if (Array.isArray(b.savedForms)) {
      await sql`
        INSERT INTO clothing_config (config_key, config_value)
        VALUES ('military_saved_forms_v3', ${JSON.stringify(b.savedForms)}::jsonb)
        ON CONFLICT (config_key) DO UPDATE SET config_value = EXCLUDED.config_value, updated_at = NOW()
      `;
    }
    if (Array.isArray(b.issues)) {
      await sql`DELETE FROM clothing_issues`;
      for (const iss of b.issues) {
        await sql`
          INSERT INTO clothing_issues (issue_key, issue_name, issue_date, personnel, created_by)
          VALUES (${iss.itemKey || ''}, ${iss.itemName || ''}, ${iss.date || null}, ${JSON.stringify(iss.personnel || [])}::jsonb, ${req.user.username})
          ON CONFLICT (issue_key) DO UPDATE
            SET issue_name = EXCLUDED.issue_name, issue_date = EXCLUDED.issue_date,
                personnel = EXCLUDED.personnel
        `;
      }
    }
    if (Array.isArray(b.receipts)) {
      await sql`DELETE FROM clothing_receipts`;
      for (const r of b.receipts) {
        await sql`
          INSERT INTO clothing_receipts (receipt_ref, items, received_by)
          VALUES (${r.receiptRef || ''}, ${JSON.stringify(r.items || [])}::jsonb, ${r.receivedBy || ''})
        `;
      }
    }

    // 2) Normalized rows (search/reporting) keyed by svc_no — no duplicates.
    const keepSvc = [];
    for (const r of records) {
      const svcNo = String(r.svcNo || '').trim();
      if (!svcNo) continue;
      keepSvc.push(svcNo);
      await sql`
        INSERT INTO clothing_records (svc_no, rank, name, unit, location, sex, dept, items, record_json)
        VALUES (${svcNo}, ${r.rank || ''}, ${r.name || ''}, ${r.unit || ''}, ${r.cloc || r.location || ''},
                ${r.sex || ''}, ${r.dept || ''}, ${JSON.stringify({})}::jsonb, ${JSON.stringify(r)}::jsonb)
        ON CONFLICT (svc_no) DO UPDATE
          SET rank = EXCLUDED.rank, name = EXCLUDED.name, unit = EXCLUDED.unit,
              location = EXCLUDED.location, sex = EXCLUDED.sex, dept = EXCLUDED.dept,
              record_json = EXCLUDED.record_json, updated_at = NOW()
      `;
    }
    if (keepSvc.length) {
      await sql`DELETE FROM clothing_records WHERE svc_no <> ALL(${keepSvc}::text[])`;
    } else {
      await sql`DELETE FROM clothing_records`;
    }

    return sendJson(res, 200, { ok: true, records: records.length });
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
