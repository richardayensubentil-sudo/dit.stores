(function () {
  const API_ROOT = '/api/storage';
  const LS_KEY   = '__neon_cache_v1__';
  const values   = Object.create(null);
  let loadError  = null;

  // ── 1. Seed instantly from localStorage (zero network, zero block) ────────
  let hadCache = false;
  try {
    const cached = localStorage.getItem(LS_KEY);
    if (cached) {
      Object.assign(values, JSON.parse(cached));
      hadCache = true;
    }
  } catch(e) {}

  if (hadCache) {
    // Cache hit — page renders immediately from localStorage.
    // Fire async refresh in background so data stays fresh.
    try {
      const bg = new XMLHttpRequest();
      bg.open('GET', API_ROOT, true); // async — never blocks
      bg.onload = function () {
        if (bg.status >= 200 && bg.status < 300) {
          try {
            const fresh = JSON.parse(bg.responseText);
            Object.keys(values).forEach(function(k){ delete values[k]; });
            Object.assign(values, fresh);
            try { localStorage.setItem(LS_KEY, JSON.stringify(values)); } catch(e){}
          } catch(e) {}
        }
      };
      bg.send();
    } catch(e) {}

  } else {
    // First ever visit — do one blocking load, then cache it.
    try {
      const request = new XMLHttpRequest();
      request.open('GET', API_ROOT, false); // sync — first visit only
      request.send();
      if (request.status >= 200 && request.status < 300) {
        const fresh = JSON.parse(request.responseText);
        Object.assign(values, fresh);
        try { localStorage.setItem(LS_KEY, JSON.stringify(values)); } catch(e){}
      } else {
        console.warn('neon-storage: initial load HTTP ' + request.status);
      }
    } catch (error) {
      loadError = error;
      console.warn('neon-storage: initial load failed:', error.message || error);
    }
  }

  // ── Helper: sync XHR for writes ──────────────────────────────────────────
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
          throw new Error('Payload too large (HTTP 413). Try clearing old records.');
        }
        if (req.status >= 500 && attempt < MAX_TRIES) continue;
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

    getItem(key) {
      // Return from cache if available
      if (Object.prototype.hasOwnProperty.call(values, key)) return values[key];
      // Not in cache — fetch individually (sync, one-off)
      try {
        const req = syncRequest('GET', API_ROOT + '/' + encodeURIComponent(key));
        const parsed = JSON.parse(req.responseText || '{}');
        const val = parsed.value !== undefined ? parsed.value : null;
        if (val !== null) {
          values[key] = val;
          try { localStorage.setItem(LS_KEY, JSON.stringify(values)); } catch(e){}
        }
        return val;
      } catch (e) {
        console.error('neon-storage: getItem failed for "' + key + '":', e.message || e);
        return null;
      }
    },

    setItem(key, value) {
      const serialized = String(value);
      const body = JSON.stringify({ value: serialized });
      const bytes = new Blob([body]).size;
      if (bytes > 3 * 1024 * 1024) {
        console.warn('neon-storage: setItem "' + key + '" is ' + (bytes/1024/1024).toFixed(2) + ' MB');
      }
      try {
        syncRequest('PUT', API_ROOT + '/' + encodeURIComponent(key), body);
        values[key] = serialized;
        try { localStorage.setItem(LS_KEY, JSON.stringify(values)); } catch(e){}
      } catch (error) {
        console.error('neon-storage: setItem failed for "' + key + '":', error.message || error);
        throw error;
      }
    },

    removeItem(key) {
      try {
        syncRequest('DELETE', API_ROOT + '/' + encodeURIComponent(key));
        delete values[key];
        try { localStorage.setItem(LS_KEY, JSON.stringify(values)); } catch(e){}
      } catch (error) {
        console.error('neon-storage: removeItem failed for "' + key + '":', error.message || error);
        throw error;
      }
    },

    refreshKey(key) {
      return new Promise(function (resolve, reject) {
        const req = new XMLHttpRequest();
        req.open('GET', API_ROOT + '/' + encodeURIComponent(key), true);
        req.onload = function () {
          if (req.status >= 200 && req.status < 300) {
            try {
              const parsed = JSON.parse(req.responseText || '{}');
              const val = parsed.value !== undefined ? parsed.value : null;
              if (val === null) delete values[key];
              else values[key] = val;
              try { localStorage.setItem(LS_KEY, JSON.stringify(values)); } catch(e) {}
              resolve(val);
            } catch (e) { reject(e); }
          } else reject(new Error('HTTP ' + req.status));
        };
        req.onerror = function () { reject(new Error('Network error')); };
        req.send();
      });
    },

    refresh() {
      return new Promise(function (resolve, reject) {
        const req = new XMLHttpRequest();
        req.open('GET', API_ROOT, true); // always async
        req.onload = function () {
          if (req.status >= 200 && req.status < 300) {
            try {
              const fresh = JSON.parse(req.responseText);
              Object.keys(values).forEach(function(k){ delete values[k]; });
              Object.assign(values, fresh);
              loadError = null;
              try { localStorage.setItem(LS_KEY, JSON.stringify(values)); } catch(e){}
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

    // Force clear cache (call this on logout)
    clearCache() {
      try { localStorage.removeItem(LS_KEY); } catch(e){}
      Object.keys(values).forEach(function(k){ delete values[k]; });
    },

    get _cache() { return values; }
  };
})();
