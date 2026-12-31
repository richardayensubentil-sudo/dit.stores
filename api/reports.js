// api/reports.js
// Cross-module report aggregation.
//
// GET /api/reports/stats               → per-module summaries, permission-filtered.
// GET /api/reports?module=…&since=&until=&limit=&q=
//                                       → activity feed (delegates to shared activity_log).
//
// Every authenticated user may use this endpoint, but each module's numbers are
// included only when that user holds view permission for the module. A module's
// database failure is reported as ok:false for that module and never silently omitted.
'use strict';

const { getInventorySql, getClothingSql, getPayStoresSql, getJobCardsSql, getPersonnelSql, getSharedSql } = require('../lib/db/connections');
const { requireAuth, isAdmin, canAccess } = require('../lib/db/session');

function sendJson(res, status, body) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).send(JSON.stringify(body));
}

function applyCors(req, res) {
  const origin = process.env.ALLOWED_ORIGIN || '';
  if (origin && req.headers.origin === origin) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-dit-session, Authorization');
}

const MODULE_ALIASES = {
  inventory: ['inventory', 'inventories'],
  clothing:  ['clothing'],
  paystores:  ['paystores', 'payStores', 'printing'],
  jobcards:  ['jobcards', 'jobscard'],
  personnel:  ['personnel'],
};

function canSee(user, canonical) {
  return MODULE_ALIASES[canonical].some(alias => canAccess(user, alias, 'view'));
}

async function safeQuery(label, fn) {
  try { return { ok: true, data: await fn() }; }
  catch (e) {
    console.error(`[reports] ${label} failed:`, e.message);
    return { ok: false, error: String(e.message).slice(0, 200) };
  }
}

module.exports = async function route(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'GET only.' });

  return requireAuth(async function handler(req2, res2) {
    const url = new URL(req2.url, `https://${req2.headers.host || 'localhost'}`);
    const sub = url.pathname.replace(/^\/api\/reports\/?/, '');
    const user = req2.user;

    // ── Permission-filtered dashboard stats ──────────────────────────────────
    if (sub === 'stats') {
      const include = Object.keys(MODULE_ALIASES).filter(m => canSee(user, m));

      const tasks = [];
      const labels = [];
      if (include.includes('inventory')) {
        labels.push('inventory');
        tasks.push(safeQuery('inventory', async () => {
          const sql = getInventorySql();
          const rows = await sql`SELECT storage_value FROM app_storage WHERE storage_key = 'dit_stores_data_v33'`;
          if (!rows[0]) return { items: 0, departments: 0 };
          const d = JSON.parse(rows[0].storage_value);
          return { items: (d?.data?.items?.length || 0), departments: (d?.departments?.length || 0) };
        }));
      }
      if (include.includes('clothing')) {
        labels.push('clothing');
        tasks.push(safeQuery('clothing', async () => {
          const sql = getClothingSql();
          const r = await sql`SELECT COUNT(*) AS n FROM clothing_records`;
          const i = await sql`SELECT COUNT(*) AS n FROM clothing_issues`;
          const rc = await sql`SELECT COUNT(*) AS n FROM clothing_receipts`;
          return { records: Number(r[0].n), issues: Number(i[0].n), receipts: Number(rc[0].n) };
        }));
      }
      if (include.includes('paystores')) {
        labels.push('paystores');
        tasks.push(safeQuery('paystores', async () => {
          const sql = getPayStoresSql();
          const regs = await sql`SELECT COUNT(*) AS n FROM pay_registries`;
          const txns = await sql`SELECT COUNT(*) AS n FROM pay_transactions`;
          return { registries: Number(regs[0].n), transactions: Number(txns[0].n) };
        }));
      }
      if (include.includes('jobcards')) {
        labels.push('jobcards');
        tasks.push(safeQuery('jobcards', async () => {
          const sql = getJobCardsSql();
          const total = await sql`SELECT COUNT(*) AS n FROM job_cards`;
          const open  = await sql`SELECT COUNT(*) AS n FROM job_cards WHERE status NOT IN ('Completed','Collected')`;
          return { total: Number(total[0].n), open: Number(open[0].n) };
        }));
      }
      if (include.includes('personnel')) {
        labels.push('personnel');
        tasks.push(safeQuery('personnel', async () => {
          const sql = getPersonnelSql();
          const c = await sql`SELECT COUNT(*) AS n FROM personnel WHERE status <> 'Posted'`;
          return { active: Number(c[0].n) };
        }));
      }

      const results = await Promise.all(tasks);
      const payload = {};
      labels.forEach((label, idx) => { payload[label] = results[idx]; });
      // Explicitly report modules the user cannot see, instead of hiding them.
      const excluded = Object.keys(MODULE_ALIASES).filter(m => !include.includes(m));
      return sendJson(res2, 200, { stats: payload, excludedModules: excluded });
    }

    // ── Activity feed (shared activity_log, permission-filtered) ────────────
    const rawModule = url.searchParams.get('module') || 'all';
    const limit = Math.min(Number(url.searchParams.get('limit') || 500), 2000);
    const since = url.searchParams.get('since') || null;
    const until = url.searchParams.get('until') || null;

    const allowed = Object.keys(MODULE_ALIASES).filter(m => canSee(user, m));
    let modules = allowed;
    if (rawModule !== 'all') {
      const canonical = Object.keys(MODULE_ALIASES).find(m => MODULE_ALIASES[m].includes(rawModule.toLowerCase()));
      if (!canonical || !allowed.includes(canonical)) return sendJson(res2, 403, { error: 'No access to that module.' });
      modules = [canonical];
    }

    const act = await safeQuery('activity', async () => {
      const sql = getSharedSql();
      return await sql`
        SELECT id, module, action, detail, office, item_name, username, created_at
          FROM activity_log
         WHERE module = ANY(${modules}::text[])
           AND (${since}::timestamptz IS NULL OR created_at >= ${since}::timestamptz)
           AND (${until}::timestamptz IS NULL OR created_at <= ${until}::timestamptz)
         ORDER BY created_at DESC
         LIMIT ${limit}
      `;
    });

    return sendJson(res2, 200, { module: rawModule, modules, activity: act });
  })(req, res);
};
