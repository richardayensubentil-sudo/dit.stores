(function () {
  'use strict';
  // Authenticated storage client for DIT Stores.
  // All requests carry the server-side session token from dit-auth.js.
  // The old unauthenticated full-store dump is retired (HTTP 410); this client
  // bootstraps by fetching each inventory-owned key individually instead.
  const API_ROOT = '/api/storage';
  const LS_KEY = '__neon_cache_v1__';
  const values = Object.create(null);
  const revisions = Object.create(null);
  const writeQueues = new Map();
  let loadError = null;

  // Inventory-owned keys this client may read/write through /api/storage.
  const STATIC_KEYS = [
    'dit_stores_data_v33', 'dit_stores_data_v32', 'dit_departments_v1',
    'dit_theme', 'colVisByScope', 'safeKeepingItems', 'safeKeepingLoans',
    'safeKeepingPersonnel', 'safeKeepingMigrated',
  ];

  try {
    const cached = localStorage.getItem(LS_KEY);
    if (cached) { Object.assign(values, JSON.parse(cached)); }
  } catch (e) { console.warn('[neon-storage] Local cache could not be read:', e); }

  function saveCache() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(values)); }
    catch (e) { console.warn('[neon-storage] Local cache is full or unavailable:', e); }
  }

  function token() {
    try { return sessionStorage.getItem('dit_session_token') || null; } catch (_) { return null; }
  }

  function authHeaders(extra) {
    const h = Object.assign({}, extra || {});
    const t = token();
    if (t) h['x-dit-session'] = t;
    return h;
  }

  async function keyedGet(key) {
    const res = await fetch(API_ROOT + '/' + encodeURIComponent(key), {
      method: 'GET', cache: 'no-store', headers: authHeaders(),
    });
    if (res.status === 404) return null;          // unknown inventory key
    if (!res.ok) throw new Error('Storage read failed (HTTP ' + res.status + ')');
    return await res.json();                       // { value, revision }
  }

  async function keyedPut(key, body) {
    const res = await fetch(API_ROOT + '/' + encodeURIComponent(key), {
      method: 'PUT', cache: 'no-store',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.text()).slice(0, 240); } catch (_) {}
      throw new Error('Storage request failed (HTTP ' + res.status + ')' + (detail ? ': ' + detail : ''));
    }
    let result = {};
    try { result = await res.json(); } catch (_) {}
    return result;                                // { revision } or {}
  }

  // Bootstrap: fetch every static inventory key plus per-department safe-keeping
  // keys discovered from the inventory state's department list.
  async function bootstrap() {
    const fetched = {};
    for (const k of STATIC_KEYS) {
      const payload = await keyedGet(k).catch(() => null);
      if (payload && payload.value !== null && payload.value !== undefined) {
        fetched[k] = payload.value;
        if (Number.isSafeInteger(Number(payload.revision)) && Number(payload.revision) > 0) {
          revisions[k] = Number(payload.revision);
        }
      }
    }
    // Two-stage: derive department list, then hydrate safe-keeping keys.
    const invRaw = fetched['dit_stores_data_v33'] || fetched['dit_stores_data_v32'];
    if (invRaw) {
      try {
        const departments = JSON.parse(invRaw).departments || [];
        const deptKeys = [];
        for (const dept of departments) {
          deptKeys.push('safeKeepingItems_' + dept, 'safeKeepingLoans_' + dept);
        }
        for (const k of deptKeys) {
          const payload = await keyedGet(k).catch(() => null);
          if (payload && payload.value !== null && payload.value !== undefined) {
            fetched[k] = payload.value;
            if (Number.isSafeInteger(Number(payload.revision)) && Number(payload.revision) > 0) {
              revisions[k] = Number(payload.revision);
            }
          }
        }
      } catch (_) {}
    }
    Object.keys(values).forEach(k => delete values[k]);
    Object.assign(values, fetched);
    Object.keys(revisions).forEach(k => { if (!(k in values) && !(k in fetched)) delete revisions[k]; });
    saveCache();
    return values;
  }

  function broadcastRefresh() {
    try { window.dispatchEvent(new CustomEvent('dit-storage-refresh')); } catch (_) {}
  }

  // Pages await `ready`; the inventory page requires a confirmed server
  // refresh before initialising, and every other page only needs the local
  // cache (module data is served by the authenticated module APIs).
  const isInventoryPage = /(?:^|\/)inventories\.html(?:$|[?#])/i.test(location.pathname + location.search);
  let ready;
  if (isInventoryPage) {
    ready = bootstrap().then(data => { loadError = null; return data; }).catch(error => {
      loadError = error;
      console.warn('[neon-storage] Inventory server refresh failed — using local cache:', error);
      return values;
    });
  } else {
    ready = Promise.resolve(values);
  }

  function queueWrite(key, operation) {
    const previous = writeQueues.get(key) || Promise.resolve();
    const next = previous.catch(() => {}).then(operation);
    writeQueues.set(key, next);
    next.finally(() => { if (writeQueues.get(key) === next) writeQueues.delete(key); }).catch(() => {});
    return next;
  }

  async function ensureRevision(key) {
    // Returns the server-known revision, or null when unavailable/legacy.
    try {
      const payload = await keyedGet(key);
      if (!payload) return null;
      if (payload.value !== null && payload.value !== undefined) {
        values[key] = payload.value;
        saveCache();
      }
      const rv = Number(payload.revision);
      if (Number.isSafeInteger(rv) && rv > 0) { revisions[key] = rv; return rv; }
      return null;
    } catch (_) { return null; }
  }

  window.neonStorage = {
    ready,
    getItem(key) {
      if (Object.prototype.hasOwnProperty.call(values, key)) return values[key];
      return null;
    },
    setItem(key, value) {
      const serialized = String(value);
      values[key] = serialized;
      saveCache();
      const body = JSON.stringify({ value: serialized });
      const bytes = new Blob([body]).size;
      if (bytes > 3 * 1024 * 1024) console.warn('[neon-storage] Large write for key "' + key + '": ' + (bytes / 1048576).toFixed(2) + ' MB');
      return queueWrite(key, async () => {
        const result = await keyedPut(key, body);
        const rv = Number(result.revision);
        if (Number.isSafeInteger(rv) && rv > 0) revisions[key] = rv;
        broadcastRefresh();
      }).catch(error => { console.error('[neon-storage] Save failed for "' + key + '":', error); throw error; });
    },
    // Inventory writes use revision-based compare-and-set so a stale tab can
    // never silently overwrite a newer revision.
    compareAndSetItem(key, value) {
      const serialized = String(value);
      return queueWrite(key, async () => {
        let expectedRevision = Number(revisions[key] || 0);
        if (!(Number.isSafeInteger(expectedRevision) && expectedRevision > 0)) {
          const known = await ensureRevision(key);
          expectedRevision = known || 0;
        }
        const result = await keyedPut(key, { value: serialized, expectedRevision });
        const rv = Number(result.revision);
        if (Number.isSafeInteger(rv) && rv > 0) revisions[key] = rv;
        values[key] = serialized;
        saveCache();
        broadcastRefresh();
        return true;
      }).catch(error => { console.error('[neon-storage] Compare-and-set failed for "' + key + '":', error); throw error; });
    },
    restoreLocalItem(key, value) {
      if (value === null || value === undefined) delete values[key];
      else values[key] = String(value);
      saveCache();
      return true;
    },
    removeItem(key) {
      delete values[key];
      saveCache();
      return queueWrite(key, async () => {
        await fetch(API_ROOT + '/' + encodeURIComponent(key), {
          method: 'DELETE', cache: 'no-store', headers: authHeaders(),
        }).then(async response => {
          if (!response.ok && response.status !== 404) {
            throw new Error('Storage request failed (HTTP ' + response.status + ')');
          }
        });
        broadcastRefresh();
      }).catch(error => { console.error('[neon-storage] Delete failed for "' + key + '":', error); throw error; });
    },
    async refreshKey(key) {
      const payload = await keyedGet(key);
      if (!payload) return null;
      const value = payload.value !== undefined ? payload.value : null;
      revisions[key] = Number(payload.revision || 0);
      if (value === null) delete values[key]; else values[key] = value;
      saveCache();
      return value;
    },
    // Recognition patches always merge against the latest server record.
    patchInventoryRecognition(key, patches) {
      if (!Array.isArray(patches) || !patches.length) return Promise.reject(new Error('No recognition changes were supplied.'));
      return queueWrite(key, async () => {
        const payload = await keyedGet(key);
        const raw = payload && payload.value;
        const expectedRevision = Number(payload && payload.revision || 0);
        if (typeof raw !== 'string' || !raw.trim()) throw new Error('The latest inventory record is missing from Neon. Refresh the inventory from the server before retrying.');
        let latest;
        try { latest = JSON.parse(raw); } catch (_) { throw new Error('The latest Neon inventory record is not valid JSON. No changes were made.'); }
        if (!latest || !latest.data || !Array.isArray(latest.data.items)) throw new Error('The latest Neon record does not contain a valid inventory item list. No changes were made.');

        const norm = value => String(value == null ? '' : value).trim().toLocaleLowerCase();
        const makeSignature = item => [item && item.name, item && item.department, item && item.office,
          item && (item.serialNumber || item.serialNo || item.serial),
          item && (item.bodyNumber || item.bodyNo), item && item.category]
          .map(norm).join('|');
        let applied = 0;
        for (const patch of patches) {
          const id = String(patch && patch.id || '').trim();
          let matches = [];
          if (id) matches = latest.data.items.map((item, index) => ({ item, index }))
            .filter(entry => String(entry.item && (entry.item.id || entry.item.itemId) || '').trim() === id);
          if (matches.length !== 1 && patch && patch.match) {
            const signature = makeSignature(patch.match);
            if (signature.replace(/\|/g, '')) matches = latest.data.items.map((item, index) => ({ item, index }))
              .filter(entry => makeSignature(entry.item) === signature);
          }
          if (matches.length !== 1) {
            throw new Error(matches.length > 1
              ? 'More than one inventory row matches this item. No changes were made; refresh the page and retry.'
              : 'The selected item could not be matched to the latest Neon record. Refresh the page and retry.');
          }
          const item = latest.data.items[matches[0].index];
          if (!item || typeof item !== 'object') throw new Error('The matched inventory row is invalid. No changes were made.');
          if (Object.prototype.hasOwnProperty.call(patch, 'brand')) item.brand = String(patch.brand || '');
          if (Object.prototype.hasOwnProperty.call(patch, 'model')) item.model = String(patch.model || '');
          if (Object.prototype.hasOwnProperty.call(patch, 'productType')) item.productType = String(patch.productType || '');
          if (Object.prototype.hasOwnProperty.call(patch, 'recognitionStatus')) item.recognitionStatus = String(patch.recognitionStatus || 'needs_review');
          applied++;
        }
        if (!applied) throw new Error('No recognition changes could be matched. No changes were made.');
        const serialized = JSON.stringify(latest);
        const result = await keyedPut(key, { value: serialized, expectedRevision });
        const rv = Number(result.revision);
        if (Number.isSafeInteger(rv) && rv > 0) revisions[key] = rv;
        values[key] = serialized;
        saveCache();
        broadcastRefresh();
        return latest;
      });
    },
    async refresh() { const data = await bootstrap(); loadError = null; return data; },
    async flush() { await Promise.all(Array.from(writeQueues.values())); return true; },
    clearCache() { try { localStorage.removeItem(LS_KEY); } catch (_) {} Object.keys(values).forEach(k => delete values[k]); },
    get _cache() { return values; },
    get _loadError() { return loadError; },
  };
})();
