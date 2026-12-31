// api/reports.js
// Cross-module report aggregation endpoint.
// Queries all 5 databases, handles individual database failures gracefully.
// Admin-only.
//
// GET /api/reports?module=all&limit=200&since=ISO&until=ISO
// GET /api/reports?module=inventory|clothing|paystores|jobcards|personnel
// GET /api/reports/stats     - dashboard stats from all DBs
'use strict';

const { getInventorySql, getClothingSql, getPayStoresSql, getJobCardsSql, getPersonnelSql, getSharedSql } = require('../lib/db/connections');
const { ensureSchema } = require('../lib/db/schema');
const { requireAdmin } = require('../lib/db/session');

function sendJson(res, status, body) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-dit-session, Authorization');
  res.status(status).send(JSON.stringify(body));
}

async function safeQuery(label, fn) {
  try { return { ok: true, data: await fn() }; }
  catch (e) { console.error(`[reports] ${label} failed:`, e.message); return { ok: false, error: e.message }; }
}

module.exports = requireAdmin(async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-dit-session, Authorization');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'GET only.' });

  const url    = new URL(req.url, `https://${req.headers.host || 'localhost'}`);
  const sub    = url.pathname.replace(/^\/api\/reports\/?/, '');
  const mod    = url.searchParams.get('module') || 'all';
  const limit  = Math.min(Number(url.searchParams.get('limit') || 500), 2000);
  const since  = url.searchParams.get('since') || null;
  const until  = url.searchParams.get('until') || null;

  // ── Dashboard stats ───────────────────────────────────────────────────────
  if (sub === 'stats') {
    const [inv, cloth, pay, jobs, pers] = await Promise.all([
      safeQuery('inventory', async () => {
        await ensureSchema('inventory');
        const sql = getInventorySql();
        const rows = await sql`SELECT storage_value FROM app_storage WHERE storage_key = 'dit_stores_data_v33'`;
        if (!rows[0]) return { items: 0, departments: 0 };
        const d = JSON.parse(rows[0].storage_value);
        return { items: (d?.data?.items?.length || 0), departments: (d?.departments?.length || 0) };
      }),
      safeQuery('clothing', async () => {
        await ensureSchema('clothing');
        const sql   = getClothingSql();
        const count = await sql`SELECT COUNT(*) AS n FROM clothing_records`;
        return { records: Number(count[0].n) };
      }),
      safeQuery('paystores', async () => {
        await ensureSchema('paystores');
        const sql   = getPayStoresSql();
        const regs  = await sql`SELECT COUNT(*) AS n FROM pay_registries`;
        const txns  = await sql`SELECT COUNT(*) AS n FROM pay_transactions`;
        return { registries: Number(regs[0].n), transactions: Number(txns[0].n) };
      }),
      safeQuery('jobcards', async () => {
        await ensureSchema('jobcards');
        const sql   = getJobCardsSql();
        const total = await sql`SELECT COUNT(*) AS n FROM job_cards`;
        const open  = await sql`SELECT COUNT(*) AS n FROM job_cards WHERE status NOT IN ('Completed','Collected')`;
        return { total: Number(total[0].n), open: Number(open[0].n) };
      }),
      safeQuery('personnel', async () => {
        await ensureSchema('personnel');
        const sql   = getPersonnelSql();
        const count = await sql`SELECT COUNT(*) AS n FROM personnel WHERE status <> 'Posted'`;
        return { active: Number(count[0].n) };
      }),
    ]);

    return sendJson(res, 200, { inventory: inv, clothing: cloth, paystores: pay, jobcards: jobs, personnel: pers });
  }

  // ── Activity log ──────────────────────────────────────────────────────────
  const filters = [];
  if (mod !== 'all') filters.push(mod);

  const actResult = await safeQuery('activity', async () => {
    await ensureSchema('shared');
    const sql = getSharedSql();
    const rows = filters.length
      ? await sql`SELECT * FROM activity_log WHERE module = ANY(${filters}::text[]) AND (${since}::timestamptz IS NULL OR created_at >= ${since}::timestamptz) AND (${until}::timestamptz IS NULL OR created_at <= ${until}::timestamptz) ORDER BY created_at DESC LIMIT ${limit}`
      : await sql`SELECT * FROM activity_log WHERE (${since}::timestamptz IS NULL OR created_at >= ${since}::timestamptz) AND (${until}::timestamptz IS NULL OR created_at <= ${until}::timestamptz) ORDER BY created_at DESC LIMIT ${limit}`;
    return rows;
  });

  return sendJson(res, 200, {
    module: mod,
    since, until, limit,
    activity: actResult,
  });
});
