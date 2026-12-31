// api/jobcards.js
// Job Cards module REST API — routes all requests to dit_jobcards database.
//
// GET    /api/jobcards              - list all job cards
// GET    /api/jobcards/:id          - get one job card
// POST   /api/jobcards              - create
// PUT    /api/jobcards/:id          - update
// DELETE /api/jobcards/:id          - delete
// GET    /api/jobcards/counter      - get next job number
'use strict';

const { getJobCardsSql } = require('../lib/db/connections');
const { ensureSchema }   = require('../lib/db/schema');
const { requireAuth, canAccess } = require('../lib/db/session');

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

  if (!canAccess(req.user, 'jobscard', 'view')) return sendJson(res, 403, { error: 'No access to Job Cards module.' });

  try { await ensureSchema('jobcards'); } catch (e) { return sendJson(res, 503, { error: 'Job Cards database unavailable.' }); }

  const sql  = getJobCardsSql();
  const url  = new URL(req.url, `https://${req.headers.host || 'localhost'}`);
  const sub  = url.pathname.replace(/^\/api\/jobcards\/?/, '');
  const year = new Date().getFullYear();

  // Ensure counter row exists
  await sql`INSERT INTO job_counter (year, next_num) VALUES (${year}, 1) ON CONFLICT DO NOTHING`;

  // ── Counter ───────────────────────────────────────────────────────────────
  if (sub === 'counter') {
    const r = await sql`SELECT next_num FROM job_counter WHERE year = ${year}`;
    return sendJson(res, 200, { nextNum: r[0]?.next_num || 1, year });
  }

  // ── State snapshot (exact UI contract) ──────────────────────────────────────
  if (sub === 'state' && req.method === 'GET') {
    const cfg = await sql`SELECT config_value FROM jobcard_config WHERE config_key = 'dit_jobs_data'`;
    const ctr = await sql`SELECT next_num FROM job_counter WHERE year = ${year}`;
    let jobs;
    if (cfg[0] && Array.isArray(cfg[0].config_value)) {
      jobs = cfg[0].config_value;
    } else {
      // Canonical payload absent before the first sync: reconstruct the page
      // contract from the normalized job-card rows.
      const rows = await sql`SELECT * FROM job_cards ORDER BY created_at`;
      jobs = rows.map(r => Object.assign({}, r.equipment || {}, r.complainant || {}, {
        id: r.id, no: r.job_number, title: (r.equipment && r.equipment.title) || '',
        serial: (r.equipment && r.equipment.serial) || '',
        unit: (r.complainant && r.complainant.unit) || '',
        assignedTo: (r.complainant && r.complainant.name) || '',
        dateIn: r.date_in, dateOut: r.date_out, status: r.status,
        faults: r.faults, workDone: r.work_done, signedOutBy: r.signed_out_by,
        supName: r.supervisor_name, userId: r.created_by,
      }));
    }
    return sendJson(res, 200, { jobs, jobCounter: Number(ctr[0]?.next_num || 1) });
  }

  // ── Full sync (authoritative canonical payload + normalized mirror) ────────
  if (sub === 'sync' && req.method === 'POST') {
    if (!canAccess(req.user, 'jobscard', 'edit') && !canAccess(req.user, 'jobscard', 'add')) {
      return sendJson(res, 403, { error: 'No write permission.' });
    }
    const b = req.body || {};
    if (!Array.isArray(b.jobs)) return sendJson(res, 400, { error: 'jobs array is required.' });
    const counter = Number(b.jobCounter) || 1;

    // Non-destructive guard: refuse to clear an existing job-card set.
    if (b.jobs.length === 0) {
      const existing = await sql`SELECT COUNT(*) AS n FROM job_cards`;
      if (Number(existing[0].n) > 0) {
        return sendJson(res, 409, { error: 'Refusing to replace ' + Number(existing[0].n) + ' existing job cards with an empty list. Reload the module data and retry.' });
      }
    }

    // 1) Canonical payload (exact UI contract) — single source of truth.
    await sql`
      INSERT INTO jobcard_config (config_key, config_value)
      VALUES ('dit_jobs_data', ${JSON.stringify(b.jobs)}::jsonb)
      ON CONFLICT (config_key) DO UPDATE
        SET config_value = EXCLUDED.config_value, updated_at = NOW()
    `;

    // 2) Counter.
    await sql`
      INSERT INTO job_counter (year, next_num)
      VALUES (${year}, ${counter})
      ON CONFLICT (year) DO UPDATE SET next_num = GREATEST(job_counter.next_num, EXCLUDED.next_num)
    `;

    // 3) Normalized mirror for reporting/health counts.
    const keepIds = [];
    for (const j of b.jobs) {
      const id = String(j.id || j.jobId || '');
      if (!id) continue;
      keepIds.push(id);
      const jobNumber = String(j.no || j.jobNumber || j.number || id);
      await sql`
        INSERT INTO job_cards (id, job_number, job_year, status, equipment, complainant, faults, work_done, signed_out_by, supervisor_name, date_in, date_out, created_by)
        VALUES (${id}, ${jobNumber}, ${year}, ${j.status || 'Pending'},
                ${JSON.stringify(j.equipment || {})}::jsonb, ${JSON.stringify(j.complainant || {})}::jsonb,
                ${JSON.stringify(j.faults || j.complaints || [])}::jsonb, ${j.workDone || j.repairSummary || ''},
                ${j.signedOutBy || ''}, ${j.supName || j.supervisor || ''},
                ${j.dateIn || j.eqDate || null}, ${j.dateOut || j.collectionDate || null},
                ${j.userId || req.user.username})
        ON CONFLICT (id) DO UPDATE
          SET job_number = EXCLUDED.job_number, status = EXCLUDED.status,
              equipment = EXCLUDED.equipment, complainant = EXCLUDED.complainant,
              faults = EXCLUDED.faults, work_done = EXCLUDED.work_done,
              signed_out_by = EXCLUDED.signed_out_by, supervisor_name = EXCLUDED.supervisor_name,
              date_in = EXCLUDED.date_in, date_out = EXCLUDED.date_out, updated_at = NOW()
      `;
    }
    if (keepIds.length) {
      await sql`DELETE FROM job_cards WHERE id <> ALL(${keepIds}::text[])`;
    } else {
      await sql`DELETE FROM job_cards`;
    }

    return sendJson(res, 200, { ok: true, jobs: b.jobs.length, counter });
  }

  // ── List / create ─────────────────────────────────────────────────────────
  if (!sub || sub === '') {
    if (req.method === 'GET') {
      const status = url.searchParams.get('status');
      const rows = status
        ? await sql`SELECT * FROM job_cards WHERE status = ${status} ORDER BY created_at DESC`
        : await sql`SELECT * FROM job_cards ORDER BY created_at DESC`;
      return sendJson(res, 200, rows);
    }
    if (req.method === 'POST') {
      if (!canAccess(req.user, 'jobscard', 'add')) return sendJson(res, 403, { error: 'No add permission.' });
      const b = req.body || {};
      // Atomically increment counter
      const ctr = await sql`UPDATE job_counter SET next_num = next_num + 1 WHERE year = ${year} RETURNING next_num - 1 AS issued`;
      const num = String(ctr[0].issued).padStart(3, '0');
      const jobNumber = `DIT/TECH/${num}/${String(year).slice(-2)}`;
      const id = b.id || `job_${Date.now()}`;

      const r = await sql`
        INSERT INTO job_cards (id, job_number, job_year, status, equipment, complainant, faults, work_done, signed_out_by, supervisor_name, date_in, date_out, created_by)
        VALUES (${id}, ${jobNumber}, ${year}, ${b.status||'Pending'},
                ${JSON.stringify(b.equipment||{})}::jsonb, ${JSON.stringify(b.complainant||{})}::jsonb,
                ${JSON.stringify(b.faults||[])}::jsonb, ${b.workDone||''}, ${b.signedOutBy||''}, ${b.supName||''},
                ${b.dateIn||null}, ${b.dateOut||null}, ${req.user.username})
        RETURNING *
      `;
      return sendJson(res, 201, r[0]);
    }
  }

  // ── Single card ───────────────────────────────────────────────────────────
  const id = sub;
  if (req.method === 'GET') {
    const rows = await sql`SELECT * FROM job_cards WHERE id = ${id} LIMIT 1`;
    if (!rows.length) return sendJson(res, 404, { error: 'Job card not found.' });
    return sendJson(res, 200, rows[0]);
  }
  if (req.method === 'PUT') {
    if (!canAccess(req.user, 'jobscard', 'edit')) return sendJson(res, 403, { error: 'No edit permission.' });
    const b = req.body || {};
    const r = await sql`
      UPDATE job_cards SET
        status          = COALESCE(${b.status||null}, status),
        equipment       = COALESCE(${b.equipment ? JSON.stringify(b.equipment) + '::jsonb' : null}, equipment),
        complainant     = COALESCE(${b.complainant ? JSON.stringify(b.complainant) + '::jsonb' : null}, complainant),
        faults          = COALESCE(${b.faults ? JSON.stringify(b.faults) + '::jsonb' : null}, faults),
        work_done       = COALESCE(${b.workDone||null}, work_done),
        signed_out_by   = COALESCE(${b.signedOutBy||null}, signed_out_by),
        supervisor_name = COALESCE(${b.supName||null}, supervisor_name),
        date_out        = COALESCE(${b.dateOut||null}, date_out),
        updated_at      = NOW()
      WHERE id = ${id}
      RETURNING *
    `;
    if (!r.length) return sendJson(res, 404, { error: 'Job card not found.' });
    return sendJson(res, 200, r[0]);
  }
  if (req.method === 'DELETE') {
    if (!canAccess(req.user, 'jobscard', 'delete')) return sendJson(res, 403, { error: 'No delete permission.' });
    await sql`DELETE FROM job_cards WHERE id = ${id}`;
    return sendJson(res, 204).end();
  }
  return sendJson(res, 405, { error: 'Method not allowed.' });
});
