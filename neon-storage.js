(function () {
  // All application data is persisted by the server API in Neon Postgres.
  // The values object is a per-page in-memory cache populated on load.
  const API_ROOT = '/api/storage';
  const SESSION_CACHE_KEY = '__neon_cache__';
  const values = Object.create(null);
  let loadError = null;

  // ── Seed from sessionStorage first (instant — no network) ───────────────
  let hadCache = false;
  try {
    const cached = sessionStorage.getItem(SESSION_CACHE_KEY);
    if (cached) {
      Object.assign(values, JSON.parse(cached));
      hadCache = true;
    }
  } catch(e) {}

  if (hadCache) {
    // Cache hit — page renders instantly from sessionStorage.
    // Kick off a background async refresh so data stays current.
    try {
      const bg = new XMLHttpRequest();
      bg.open('GET', API_ROOT, true); // async — does NOT block
      bg.onload = function () {
        if (bg.status >= 200 && bg.status < 300) {
          try {
            const fresh = JSON.parse(bg.responseText);
            Object.keys(values).forEach(function (k) { delete values[k]; });
            Object.assign(values, fresh);
            try { sessionStorage.setItem(SESSION_CACHE_KEY, JSON.stringify(values)); } catch(e) {}
          } catch(e) {}
        }
      };
      bg.send();
    } catch(e) {}
  } else {
    // No cache yet (first visit) — do one blocking load so page scripts have data.
    try {
      const request = new XMLHttpRequest();
      request.open('GET', API_ROOT, false); // synchronous — first visit only
      request.send();
      if (request.status >= 200 && request.status < 300) {
        const fresh = JSON.parse(request.responseText);
        Object.assign(values, fresh);
        try { sessionStorage.setItem(SESSION_CACHE_KEY, JSON.stringify(values)); } catch(e) {}
      } else {
        console.warn('neon-storage: initial load HTTP ' + request.status);
      }
    } catch (error) {
      loadError = error;
      console.warn('neon-storage: could not preload from Neon:', error.message || error);
    }
  }

  // ── Helper: synchronous XHR with retries (writes only) ──────────────────
  function syncRequest(method, url, body) {
    const MAX_TRIES = 3;
    let lastErr = null;
    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      try {
        const req = new XMLHttpRequest();
        req.open(method, url, false);
        if (body !== undefined) req.setRequestHeader('Content-Type', 'application/json');
        req.send(body !== undefined ? body : null);
        if (req.status >= 200 && req.status < 300) return req;
        if (req.status === 413) {
          throw new Error('Payload too large (HTTP 413). The data blob exceeds the server limit. Try clearing old records.');
        }
        if (req.status >= 500 && attempt < MAX_TRIES) {
          console.warn('neon-storage: server error HTTP ' + req.status + ', retrying (' + attempt + '/' + MAX_TRIES + ')');
          continue;
        }
        throw new Error('HTTP ' + req.status + ': ' + (req.responseText || '').slice(0, 200));
      } catch (e) {
        lastErr = e;
        if (e.message && e.message.startsWith('Payload too large')) throw e;
        if (attempt < MAX_TRIES) continue;
      }
    }
    throw lastErr || new Error('Request failed after ' + MAX_TRIES + ' attempts');
  }

  window.neonStorage = {
    /**
     * Read a value from the in-memory cache (populated on page load).
     * Returns null if the key does not exist.
     */
    getItem(key) {
      if (Object.prototype.hasOwnProperty.call(values, key)) return values[key];
      // Not in cache — fetch individually (async keys excluded from bulk load)
      if (loadError) {
        try {
          const req = syncRequest('GET', API_ROOT + '/' + encodeURIComponent(key));
          const parsed = JSON.parse(req.responseText || '{}');
          const val = parsed.value !== undefined ? parsed.value : null;
          if (val !== null) values[key] = val;
          return val;
        } catch (e) {
          console.error('neon-storage: getItem live fetch failed:', e.message || e);
          return null;
        }
      }
      // Key not in bulk load (e.g. clothing data excluded) — fetch individually
      try {
        const req = syncRequest('GET', API_ROOT + '/' + encodeURIComponent(key));
        const parsed = JSON.parse(req.responseText || '{}');
        const val = parsed.value !== undefined ? parsed.value : null;
        if (val !== null) {
          values[key] = val;
          try { sessionStorage.setItem(SESSION_CACHE_KEY, JSON.stringify(values)); } catch(e) {}
        }
        return val;
      } catch (e) {
        console.error('neon-storage: getItem fetch failed:', e.message || e);
        return null;
      }
    },

    /**
     * Persist a value to Neon and update the in-memory cache.
     */
    setItem(key, value) {
      const serialized = String(value);
      const body = JSON.stringify({ value: serialized });
      const bytes = new Blob([body]).size;
      if (bytes > 3 * 1024 * 1024) {
        console.warn('neon-storage: setItem "' + key + '" payload is ' + (bytes / 1024 / 1024).toFixed(2) + ' MB');
      }
      try {
        syncRequest('PUT', API_ROOT + '/' + encodeURIComponent(key), body);
        values[key] = serialized;
        try { sessionStorage.setItem(SESSION_CACHE_KEY, JSON.stringify(values)); } catch(e) {}
      } catch (error) {
        console.error('neon-storage: setItem failed for key "' + key + '":', error.message || error);
        throw error;
      }
    },

    /**
     * Delete a key from Neon and remove it from the in-memory cache.
     */
    removeItem(key) {
      try {
        syncRequest('DELETE', API_ROOT + '/' + encodeURIComponent(key));
        delete values[key];
        try { sessionStorage.setItem(SESSION_CACHE_KEY, JSON.stringify(values)); } catch(e) {}
      } catch (error) {
        console.error('neon-storage: removeItem failed for key "' + key + '":', error.message || error);
        throw error;
      }
    },

    /**
     * Force a fresh reload of all data from Neon into the cache.
     * Returns a Promise — call with await or .then().
     */
    refresh() {
      return new Promise(function (resolve, reject) {
        const req = new XMLHttpRequest();
        req.open('GET', API_ROOT, true); // always async
        req.onload = function () {
          if (req.status >= 200 && req.status < 300) {
            try {
              const fresh = JSON.parse(req.responseText);
              Object.keys(values).forEach(function (k) { delete values[k]; });
              Object.assign(values, fresh);
              loadError = null;
              try { sessionStorage.setItem(SESSION_CACHE_KEY, JSON.stringify(values)); } catch(e) {}
              resolve(fresh);
            } catch (e) { reject(e); }
          } else {
            reject(new Error('HTTP ' + req.status));
          }
        };
        req.onerror = function () { reject(new Error('Network error')); };
        req.send();
      });
    },

    get _cache() { return values; }
  };
})();
