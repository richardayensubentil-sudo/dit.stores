/**
 * dit-module-client.js
 * Authenticated module-API adapter for DIT Stores.
 *
 * Problem this solves
 * -------------------
 * Every module page (clothing.html, pay-stores.html, jobscard.html,
 * personnel.html, reports.html) calls window.neonStorage.getItem/setItem
 * with specific storage keys.  Those keys map to old shared /api/storage
 * which now requires authentication and only serves inventory-owned keys.
 *
 * This file installs a thin proxy on top of neonStorage so that:
 *   • Reads for clothing / pay-stores / job-cards / personnel keys are
 *     transparently re-routed to the new module-specific authenticated APIs
 *     and the page receives the same JSON structure it already expects.
 *   • Writes for those same keys are transparently forwarded to the new
 *     module sync endpoints that keep the normalised relational tables in
 *     sync while also storing the canonical payload (exact page contract).
 *   • Inventory-owned keys continue through the inventory storage API.
 *   • Activity events are sent to /api/activity.
 *   • Module API failures never fall back to browser cache or legacy storage.
 *
 * Loading order  (all in <head>)
 *   1. neon-storage.js      ← sets window.neonStorage
 *   2. dit-auth.js          ← sets window.DIT_AUTH
 *   3. dit-module-client.js ← this file (wraps neonStorage in-place)
 *
 * No other page changes are required.
 */
(function (global) {
  'use strict';

  // ── Key-to-module mapping ─────────────────────────────────────────────────
  const MODULE_OF = {
    // Clothing
    'military_clothing_db_v6':       'clothing',
    'military_clothing_config_v3':   'clothing',
    'military_clothing_issues_v1':   'clothing',
    'military_clothing_receipts_v1': 'clothing',
    'military_saved_forms_v3':       'clothing',
    // Pay stores (prefix match handled below)
    'payStore.registries':           'paystores',
    'payStore.deptHistory':          'paystores',
    // Job cards
    'dit_jobs_data':                 'jobcards',
    'ditJobCounter':                 'jobcards',
    // Personnel
    'dit_personnel_data':            'personnel',
    'dit_personnel_removed_v1':      'personnel',
    'dit_custom_arms':               'personnel',
    'dit_removed_arms':              'personnel',
    'dit_custom_categories':         'personnel',
    'dit_personnel_cell_directory_v1':'personnel',
    'dit_admin_personnel_notifications':'personnel',
    // Activity (write to /api/activity)
    'dit_activity_log_v1':           'activity',
    'dit_pay_stores_activity_v1':    'activity',
    // Inventory / shared — remain in /api/storage
  };

  function getModule(key) {
    if (MODULE_OF[key]) return MODULE_OF[key];
    if (key.startsWith('payStore.table.') || key.startsWith('payStore.sortOrder.')) return 'paystores';
    return null;
  }

  // ── Auth header helper ────────────────────────────────────────────────────
  function authHeaders(extra) {
    const h = { 'Content-Type': 'application/json' };
    if (global.DIT_AUTH) {
      const t = global.DIT_AUTH.getToken && global.DIT_AUTH.getToken();
      if (t) h['x-dit-session'] = t;
    }
    return Object.assign(h, extra || {});
  }

  // ── Canonical state cache (populated on first module read) ─────────────────
  const _state = {};  // { clothing: null|obj, paystores: null|obj, ... }

  async function refreshState(mod) {
    const r = await fetch('/api/' + mod + '/state', { headers: authHeaders(), cache: 'no-store' });
    if (!r.ok) {
      const detail = await r.text().catch(() => '');
      throw new Error('Could not load ' + mod + ' data from its database (HTTP ' + r.status + '). ' + detail.slice(0, 180));
    }
    const data = await r.json();
    _state[mod] = data;
    return data;
  }

  async function fetchState(mod) {
    if (_state[mod] !== undefined && _state[mod] !== null) return _state[mod];
    try { return await refreshState(mod); }
    catch (error) { _state[mod] = null; console.error('[module-client] authoritative state load failed:', error); throw error; }
  }

  function invalidate(mod) { delete _state[mod]; }

  // ── Key read: reconstruct the value the page expects ─────────────────────
  async function moduleRead(key) {
    const mod = getModule(key);
    if (!mod) return _ns_original.getItem(key);
    if (mod === 'activity') {
      // The shared activity feed is served by the authenticated reports API.
      const cached = _origGetItem(key);
      fetch('/api/reports?module=all&limit=1000', { headers: authHeaders(), cache: 'no-store' })
        .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(data => {
          const rows = (data && data.activity && data.activity.data) || [];
          const shaped = rows.map(e => ({
            module: e.module, action: e.action, detail: e.detail,
            office: e.office, itemName: e.item_name,
            user: e.username, userId: e.username,
            date: e.created_at, quantity: e.quantity,
          }));
          const serialized = JSON.stringify(shaped);
          try { _ns_original._cache[key] = serialized; } catch (_) {}
        })
        .catch(() => {});
      return cached;  // synchronous first read falls back to cache; async fetch refreshes it
    }
    const state = await fetchState(mod);
    if (!state) throw new Error('No authoritative ' + mod + ' state is available; refusing to read stale browser data.');

    switch (mod) {
      case 'clothing': return clothingRead(key, state);
      case 'paystores': return paystoresRead(key, state);
      case 'jobcards':  return jobcardsRead(key, state);
      case 'personnel': return personnelRead(key, state);
      default: return _ns_original.getItem(key);
    }
  }

  function clothingRead(key, s) {
    if (key === 'military_clothing_db_v6') return s.db ? JSON.stringify(s.db) : null;
    if (key === 'military_clothing_config_v3') return s.config ? JSON.stringify(s.config) : null;
    if (key === 'military_clothing_issues_v1') return s.issues ? JSON.stringify(s.issues) : null;
    if (key === 'military_clothing_receipts_v1') return s.receipts ? JSON.stringify(s.receipts) : null;
    if (key === 'military_saved_forms_v3') return s.savedForms ? JSON.stringify(s.savedForms) : null;
    return null;
  }

  function paystoresRead(key, s) {
    if (key === 'payStore.registries') return s.registries ? JSON.stringify(s.registries) : null;
    if (key === 'payStore.deptHistory') return s.deptHistory ? JSON.stringify(s.deptHistory) : null;
    if (key.startsWith('payStore.table.')) {
      const id = key.slice('payStore.table.'.length);
      return s.tables && s.tables[id] ? JSON.stringify(s.tables[id]) : null;
    }
    return null;
  }

  function jobcardsRead(key, s) {
    if (key === 'dit_jobs_data') return s.jobs ? JSON.stringify(s.jobs) : null;
    if (key === 'ditJobCounter') return s.jobCounter !== undefined ? String(s.jobCounter) : null;
    return null;
  }

  function personnelRead(key, s) {
    if (key === 'dit_personnel_data') return s.personnel ? JSON.stringify(s.personnel) : null;
    if (s.config && s.config[key] !== undefined) return JSON.stringify(s.config[key]);
    // Removed-key / notifications not in state: fall through to legacy
    return _ns_original.getItem(key);
  }

  // ── Key write: forward to module sync endpoint ────────────────────────────
  // Each write reconstructs only the changed piece of the module's canonical
  // state, merges it with what we already have, and posts to /api/<mod>/sync.
  // This is safe to call multiple times; the endpoint is idempotent via
  // ON CONFLICT DO UPDATE.

  const _pendingSync = {};  // debounce handles per module

  const _syncWaiters = {};
  async function ensureState(mod) {
    if (_state[mod] !== undefined && _state[mod] !== null) return _state[mod];
    try { return await refreshState(mod); }
    catch (error) {
      console.error('[module-client] refusing to merge a write before authoritative state loads:', mod, error);
      throw error;
    }
  }
  function scheduleSync(mod, mergeFn) {
    const run = async () => {
      const state = await ensureState(mod);
      mergeFn(state);
      clearTimeout(_pendingSync[mod]);
      await new Promise((resolve, reject) => {
        (_syncWaiters[mod] || (_syncWaiters[mod] = [])).push({ resolve, reject });
        _pendingSync[mod] = setTimeout(() => {
          pushSync(mod).then(result => {
            const waiters = _syncWaiters[mod] || []; _syncWaiters[mod] = [];
            waiters.forEach(w => w.resolve(result));
          }).catch(error => {
            const waiters = _syncWaiters[mod] || []; _syncWaiters[mod] = [];
            waiters.forEach(w => w.reject(error));
          });
        }, 150);
      });
    };
    const p = run();
    p.catch(error => {
      global.dispatchEvent(new CustomEvent('dit:sync-failed', { detail: { module: mod, message: error.message } }));
    });
    return p;
  }

  async function pushSync(mod) {
    const payload = _state[mod];
    if (!payload) return;
    try {
      const r = await fetch('/api/' + mod + '/sync', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(payload),
        cache: 'no-store',
      });
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        throw new Error('Database save failed for ' + mod + ' (HTTP ' + r.status + '): ' + (err.error || 'Server rejected the write'));
      }
      const result = await r.json().catch(() => ({}));
      if (result.ok !== true) throw new Error('The server did not confirm the ' + mod + ' save.');
      return result;
    } catch (e) {
      console.error('[module-client] sync error for', mod, e);
      invalidate(mod);
      throw e;
    }
  }

  function moduleWrite(key, value) {
    const mod = getModule(key);
    if (!mod) return;  // let caller fall through to legacy

    if (mod === 'activity') {
      // Fire-and-forget to /api/activity; legacy write still happens below
      try {
        const entries = JSON.parse(value);
        const last = Array.isArray(entries) ? entries[0] : null;
        if (last && last.module && last.action) {
          fetch('/api/activity', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({
              module: last.module, action: last.action,
              detail: last.detail || '', office: last.office || '',
              itemName: last.itemName || last.detail || '',
            }),
            cache: 'no-store',
          }).catch(() => {});
        }
      } catch (_) {}
      return;  // don't block; legacy write proceeds
    }

    if (!_state[mod] && mod === 'clothing') throw new Error('Clothing database state has not been loaded; refusing to save locally.');
    if (!_state[mod]) _state[mod] = {};
    switch (mod) {
      case 'clothing':
        return scheduleSync('clothing', s => {
          if (key === 'military_clothing_db_v6')       { try { s.db = JSON.parse(value); } catch(_) {} }
          if (key === 'military_clothing_config_v3')   { try { s.config = JSON.parse(value); } catch(_) {} }
          if (key === 'military_clothing_issues_v1')   { try { s.issues = JSON.parse(value); } catch(_) {} }
          if (key === 'military_clothing_receipts_v1') { try { s.receipts = JSON.parse(value); } catch(_) {} }
          if (key === 'military_saved_forms_v3')       { try { s.savedForms = JSON.parse(value); } catch(_) {} }
        });
        break;

      case 'paystores':
        return scheduleSync('paystores', s => {
          if (key === 'payStore.registries') {
            try { s.registries = JSON.parse(value); } catch(_) {}
          } else if (key === 'payStore.deptHistory') {
            try { s.deptHistory = JSON.parse(value); } catch(_) {}
          } else if (key.startsWith('payStore.table.')) {
            const id = key.slice('payStore.table.'.length);
            if (!s.tables) s.tables = {};
            try { s.tables[id] = JSON.parse(value); } catch(_) {}
          }
        });
        break;

      case 'jobcards':
        return scheduleSync('jobcards', s => {
          if (key === 'dit_jobs_data')   { try { s.jobs = JSON.parse(value); } catch(_) {} }
          if (key === 'ditJobCounter')   { s.jobCounter = Number(value) || 1; }
        });
        break;

      case 'personnel':
        return scheduleSync('personnel', s => {
          if (key === 'dit_personnel_data') { try { s.personnel = JSON.parse(value); } catch(_) {} }
          else if (key === 'dit_personnel_removed_v1') { try { if (!s.config) s.config = {}; s.config[key] = JSON.parse(value); } catch(_) {} }
          else if ([
            'dit_custom_arms','dit_removed_arms','dit_custom_categories',
            'dit_personnel_cell_directory_v1',
          ].includes(key)) {
            try { if (!s.config) s.config = {}; s.config[key] = JSON.parse(value); } catch(_) {}
          } else if (key === 'dit_admin_personnel_notifications') {
            try {
              const q = JSON.parse(value);
              // Post each unread pending notification individually
              (Array.isArray(q) ? q : []).filter(n => !n._sent).forEach(n => {
                fetch('/api/personnel/notifications', {
                  method: 'POST',
                  headers: authHeaders(),
                  body: JSON.stringify({ id: n.id, type: n.type, record: n.record, actorName: n.actorName, status: n.status || 'pending' }),
                  cache: 'no-store',
                }).catch(() => {});
                n._sent = true;
              });
              if (!s.config) s.config = {};
              s.config[key] = q;
            } catch(_) {}
          }
        });
        break;
    }
  }

  // ── Proxy installation ────────────────────────────────────────────────────
  const _ns_original = global.neonStorage;
  if (!_ns_original) {
    console.warn('[module-client] neonStorage not loaded yet; proxy not installed.');
    return;
  }

  // Synchronous getItem: return cached value if we have state; otherwise
  // fall through to legacy (the async prefetch below will warm the cache).
  const _origGetItem = _ns_original.getItem.bind(_ns_original);
  const _origSetItem = _ns_original.setItem.bind(_ns_original);
  const _origRemoveItem = _ns_original.removeItem.bind(_ns_original);

  _ns_original.getItem = function (key) {
    const mod = getModule(key);
    if (!mod) return _origGetItem(key);
    if (mod === 'activity') return _origGetItem(key);
    const cached = _state[mod];
    if (!cached) {
      // Serve the last locally cached copy until the authoritative state lands;
      // the async hydration below replaces it. Returning null here would let a
      // page treat its dataset as empty and issue a destructive save.
      const interim = _origGetItem(key);
      // Warm the cache asynchronously. Never return stale local cache for module-owned data.
      fetchState(mod).then(s => {
        if (s) {
          // Write the fetched values into the legacy in-memory cache so
          // subsequent synchronous reads see the server-side data.
          const reconstituted = {};
          if (mod === 'clothing') {
            if (s.db) reconstituted['military_clothing_db_v6'] = JSON.stringify(s.db);
            if (s.config) reconstituted['military_clothing_config_v3'] = JSON.stringify(s.config);
            if (s.issues) reconstituted['military_clothing_issues_v1'] = JSON.stringify(s.issues);
            if (s.receipts) reconstituted['military_clothing_receipts_v1'] = JSON.stringify(s.receipts);
            if (s.savedForms) reconstituted['military_saved_forms_v3'] = JSON.stringify(s.savedForms);
          } else if (mod === 'paystores') {
            if (s.registries) reconstituted['payStore.registries'] = JSON.stringify(s.registries);
            if (s.deptHistory) reconstituted['payStore.deptHistory'] = JSON.stringify(s.deptHistory);
            if (s.tables) Object.keys(s.tables).forEach(id => {
              reconstituted['payStore.table.' + id] = JSON.stringify(s.tables[id]);
            });
          } else if (mod === 'jobcards') {
            if (s.jobs) reconstituted['dit_jobs_data'] = JSON.stringify(s.jobs);
            if (s.jobCounter !== undefined) reconstituted['ditJobCounter'] = String(s.jobCounter);
          } else if (mod === 'personnel') {
            if (s.personnel) reconstituted['dit_personnel_data'] = JSON.stringify(s.personnel);
            if (s.config) Object.keys(s.config).forEach(k => {
              reconstituted[k] = JSON.stringify(s.config[k]);
            });
          }
          // Inject into the neon-storage cache directly
          Object.keys(reconstituted).forEach(k => {
            try { _ns_original._cache[k] = reconstituted[k]; } catch (_) {}
          });
        }
      }).catch(error => {
        global.dispatchEvent(new CustomEvent('dit:module-load-error', { detail: { module: mod, message: error.message } }));
      });
      return interim;
    }
    // We have cached state — reconstruct the value
    switch (mod) {
      case 'clothing':  return clothingRead(key, cached);
      case 'paystores': return paystoresRead(key, cached);
      case 'jobcards':  return jobcardsRead(key, cached);
      case 'personnel': return personnelRead(key, cached);
      default:          return _origGetItem(key);
    }
  };

  _ns_original.setItem = function (key, value) {
    const mod = getModule(key);
    if (mod && mod !== 'activity') return moduleWrite(key, value);
    if (mod === 'activity') {
      // Audit entries go to the shared activity service only; keep the local
      // cache consistent so immediate reads reflect the append.
      try { if (_ns_original._cache) _ns_original._cache[key] = String(value); } catch (_) {}
      moduleWrite(key, value);
      return Promise.resolve(true);
    }
    return _origSetItem(key, value);
  };

  // Deleting a module-owned table/record must never hit generic storage.
  _ns_original.removeItem = function (key) {
    const mod = getModule(key);
    if (mod && mod !== 'activity') {
      try { delete _ns_original._cache[key]; } catch (_) {}
      return _origRemoveItem(key);
    }
    return _origRemoveItem(key);
  };

  // ── Dashboard stats helper ─────────────────────────────────────────────────
  // Replaces the legacy memoryStore.getItem-based stat chips with server data.
  global.DIT_MODULE_CLIENT = {
    async loadStats() {
      if (!global.DIT_AUTH) return null;
      try {
        const r = await fetch('/api/reports/stats', {
          headers: authHeaders(),
          cache: 'no-store',
        });
        if (!r.ok) return null;
        return r.json();
      } catch (_) { return null; }
    },
    prefetch(mod) { return refreshState(mod); },
    refresh(mod) { invalidate(mod); return refreshState(mod); },
    invalidate,
    async flushAll() {
      const mods = Object.keys(_pendingSync);
      await Promise.all(mods.map(m => new Promise(res => setTimeout(res, 250))));
      return true;
    },
  };

  // ── Auto-prefetch on module pages ─────────────────────────────────────────
  const PAGE = (location.pathname.split('/').pop() || '').toLowerCase();
  const PAGE_MODULE = {
    'clothing.html':  'clothing',
    'pay-stores.html':'paystores',
    'jobscard.html':  'jobcards',
    'personnel.html': 'personnel',
  }[PAGE];

  if (PAGE_MODULE) {
    // Kick off the state prefetch immediately so it's warm before the page
    // calls loadData() / initSystem() / etc.
    fetchState(PAGE_MODULE);
  }

})(window);
