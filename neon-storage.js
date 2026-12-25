(function () {
  'use strict';
  const API_ROOT = '/api/storage';
  const LS_KEY = '__neon_cache_v1__';
  const values = Object.create(null);
  const revisions = Object.create(null);
  const writeQueues = new Map();
  let loadError = null;
  let hasCache = false;

  try {
    const cached = localStorage.getItem(LS_KEY);
    if (cached) { Object.assign(values, JSON.parse(cached)); hasCache = true; }
  } catch (e) { console.warn('[neon-storage] Local cache could not be read:', e); }

  function saveCache() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(values)); }
    catch (e) { console.warn('[neon-storage] Local cache is full or unavailable:', e); }
  }
  function parseResponse(text, response) {
    const parsed = JSON.parse(text || '{}');
    Object.keys(values).forEach(k => delete values[k]);
    Object.assign(values, parsed && typeof parsed === 'object' ? parsed : {});
    Object.keys(revisions).forEach(k => delete revisions[k]);
    try { Object.assign(revisions, JSON.parse(response && response.headers ? response.headers.get('X-Storage-Revisions') || '{}' : '{}')); } catch (_) {}
    saveCache();
    return values;
  }
  async function fetchAll() {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeout = controller ? setTimeout(() => controller.abort(), 8000) : null;
    try {
      const response = await fetch(API_ROOT, { method: 'GET', cache: 'no-store', signal: controller ? controller.signal : undefined });
      if (!response.ok) throw new Error('Storage refresh failed (HTTP ' + response.status + ')');
      return parseResponse(await response.text(), response);
    } finally { if (timeout) clearTimeout(timeout); }
  }

  // Inventory waits for an asynchronous server refresh before initialising its data model.
  // Other legacy pages retain their synchronous first-visit fallback for compatibility.
  const isInventoryPage = /(?:^|\/)inventories\.html(?:$|[?#])/i.test(location.pathname + location.search);
  let ready;
  if (isInventoryPage) {
    // Try a server refresh first; if it fails (e.g. running locally without the API),
    // fall back to whatever is in the local cache so the page can still load.
    ready = fetchAll().then(data => { loadError = null; return data; }).catch(error => {
      loadError = error;
      console.warn('[neon-storage] Inventory server refresh failed — using local cache:', error);
      return values; // resolve with cached/empty values so the page can initialise
    });
  } else if (hasCache) {
    ready = Promise.resolve(values);
    fetchAll().catch(error => { loadError = error; console.warn('[neon-storage] Background refresh failed:', error); });
  } else {
    // Compatibility path for older pages; inventory itself never uses this blocking path.
    try {
      const req = new XMLHttpRequest();
      req.open('GET', API_ROOT, false);
      req.send();
      if (req.status >= 200 && req.status < 300) { parseResponse(req.responseText, null); ready = Promise.resolve(values); }
      else { loadError = new Error('Initial storage load HTTP ' + req.status); ready = Promise.resolve(values); }
    } catch (error) { loadError = error; ready = Promise.resolve(values); }
  }

  function queueWrite(key, operation) {
    const previous = writeQueues.get(key) || Promise.resolve();
    const next = previous.catch(() => {}).then(operation);
    writeQueues.set(key, next);
    next.finally(() => { if (writeQueues.get(key) === next) writeQueues.delete(key); }).catch(() => {});
    return next;
  }
  function request(method, url, body) {
    return fetch(url, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? body : undefined,
      // Do not use keepalive for inventory writes: browsers cap keepalive request
      // bodies (commonly around 64 KB), while the inventory JSON can be much larger.
      cache: 'no-store'
    }).then(async response => {
      if (!response.ok) {
        let detail = '';
        try { detail = (await response.text()).slice(0, 240); } catch (_) {}
        throw new Error('Storage request failed (HTTP ' + response.status + ')' + (detail ? ': ' + detail : ''));
      }
      return response;
    });
  }

  // Returns the server-known revision for a key, or null when the deployed
  // storage API predates revision support (legacy 204-only writes).
  async function ensureRevision(key) {
    try {
      const response = await request('GET', API_ROOT + '/' + encodeURIComponent(key));
      const payload = await response.json();
      const raw = payload && payload.value !== undefined ? payload.value : null;
      if (typeof raw === 'string') { values[key] = raw; saveCache(); }
      const rv = Number(payload && payload.revision);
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
      if (bytes > 3 * 1024 * 1024) console.warn('[neon-storage] Large write for key "' + key + '": ' + (bytes / 1024 / 1024).toFixed(2) + ' MB');
      return queueWrite(key, () => request('PUT', API_ROOT + '/' + encodeURIComponent(key), body))
        .catch(error => { console.error('[neon-storage] Save failed for "' + key + '":', error); throw error; });
    },
    // Inventory writes use revision-based compare-and-set. This prevents a tab
    // with stale inventory from silently overwriting newer changes made by another user.
    compareAndSetItem(key, value) {
      const serialized = String(value);
      return queueWrite(key, async () => {
        let expectedRevision = Number(revisions[key] || 0);
        if (!(Number.isSafeInteger(expectedRevision) && expectedRevision > 0)) {
          const known = await ensureRevision(key);
          expectedRevision = known || 0;
        }
        const body = JSON.stringify({ value: serialized, expectedRevision });
        const response = await request('PUT', API_ROOT + '/' + encodeURIComponent(key), body);
        let result = {};
        try { result = await response.json(); } catch (_) {}
        const confirmedRevision = Number(result && result.revision);
        if (Number.isSafeInteger(confirmedRevision) && confirmedRevision > 0) {
          revisions[key] = confirmedRevision;
        } else if (response.status === 204) {
          // Legacy deployed storage API: 204 with no body means the write was
          // accepted. Accept the confirmed write and leave the revision unknown so
          // the next save re-checks the server and resumes strict CAS once the
          // revision-aware API is deployed.
          revisions[key] = 0;
        } else {
          throw new Error('The storage server did not confirm the new inventory revision.');
        }
        values[key] = serialized;
        saveCache();
        return true;
      }).catch(error => { console.error('[neon-storage] Compare-and-set failed for "' + key + '":', error); throw error; });
    },
    // Restore the browser cache after a rejected write without issuing another
    // database write. This prevents an unsaved edit being shown as if it persisted.
    restoreLocalItem(key, value) {
      if (value === null || value === undefined) delete values[key];
      else values[key] = String(value);
      saveCache();
      return true;
    },
    removeItem(key) {
      delete values[key];
      saveCache();
      return queueWrite(key, () => request('DELETE', API_ROOT + '/' + encodeURIComponent(key)))
        .catch(error => { console.error('[neon-storage] Delete failed for "' + key + '":', error); throw error; });
    },
    async refreshKey(key) {
      const response = await request('GET', API_ROOT + '/' + encodeURIComponent(key));
      const parsed = await response.json();
      const value = parsed && parsed.value !== undefined ? parsed.value : null;
      revisions[key] = Number(parsed && parsed.revision || 0);
      if (value === null) delete values[key]; else values[key] = value;
      saveCache();
      return value;
    },
    // Safely update recognition metadata without replacing the inventory snapshot
    // held by this browser tab. Always merge against the latest server-side record.
    patchInventoryRecognition(key, patches) {
      if (!Array.isArray(patches) || !patches.length) return Promise.reject(new Error('No recognition changes were supplied.'));
      return queueWrite(key, async () => {
        const response = await request('GET', API_ROOT + '/' + encodeURIComponent(key));
        let payload;
        try { payload = await response.json(); } catch (_) { throw new Error('The storage API returned an unreadable response.'); }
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
          // Older inventory records may not have a stable id. In that case, use a
          // conservative natural-key match and only update when exactly one row matches.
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
        const saveResponse = await request('PUT', API_ROOT + '/' + encodeURIComponent(key), JSON.stringify({ value: serialized, expectedRevision }));
        let saveResult = {}; try { saveResult = await saveResponse.json(); } catch (_) {}
        const savedRevision = Number(saveResult && saveResult.revision);
        if (Number.isSafeInteger(savedRevision) && savedRevision > 0) revisions[key] = savedRevision;
        else if (saveResponse.status !== 204) throw new Error('The storage server did not confirm the recognition update.');
        // A bare 204 comes from the legacy deployed API and still means the write
        // was accepted; keep the revision unknown so the next save re-syncs it.
        values[key] = serialized;
        saveCache();
        return latest;
      });
    },
    async refresh() { const data = await fetchAll(); loadError = null; return data; },
    async flush() { await Promise.all(Array.from(writeQueues.values())); return true; },
    clearCache() { try { localStorage.removeItem(LS_KEY); } catch (_) {} Object.keys(values).forEach(k => delete values[k]); },
    get _cache() { return values; },
    get _loadError() { return loadError; }
  };
})();
