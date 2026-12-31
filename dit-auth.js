/**
 * dit-auth.js
 * Client-side authentication helper for DIT Stores.
 *
 * Replaces browser-side password comparison with server-verified session tokens.
 * Session token stored in sessionStorage under 'dit_session_token'.
 * User profile stored in sessionStorage under 'loggedInUser' (backward-compat).
 *
 * Public API:
 *   DIT_AUTH.login(identifier, password)   → { token, user, forcePasswordChange }
 *   DIT_AUTH.logout()
 *   DIT_AUTH.whoami()                       → user object or null
 *   DIT_AUTH.getToken()                     → token string or null
 *   DIT_AUTH.authHeaders()                  → { 'x-dit-session': token }
 *   DIT_AUTH.isAdmin()                      → boolean
 *   DIT_AUTH.can(module, action)            → boolean
 */
(function (global) {
  'use strict';

  const API  = '/api/auth';
  const KEY  = 'dit_session_token';
  const UKEY = 'loggedInUser';

  function getToken() {
    try { return sessionStorage.getItem(KEY) || null; } catch (_) { return null; }
  }

  function setSession(token, user) {
    try { sessionStorage.setItem(KEY, token); } catch (_) {}
    try { sessionStorage.setItem(UKEY, JSON.stringify(user)); } catch (_) {}
    try { sessionStorage.setItem('isAdminSession', isAdminRole(user.role) ? 'true' : 'false'); } catch (_) {}
  }

  function clearSession() {
    try { sessionStorage.removeItem(KEY); } catch (_) {}
    try { sessionStorage.removeItem(UKEY); } catch (_) {}
    try { sessionStorage.removeItem('isAdminSession'); } catch (_) {}
  }

  function isAdminRole(role) {
    return /^(admin|administrator)$/i.test(String(role || ''));
  }

  function authHeaders() {
    const token = getToken();
    return token ? { 'x-dit-session': token } : {};
  }

  function getStoredUser() {
    try { return JSON.parse(sessionStorage.getItem(UKEY) || 'null'); } catch (_) { return null; }
  }

  async function login(identifier, password) {
    const res = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier, password }),
      cache: 'no-store',
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Login failed.');
    setSession(data.token, data.user);
    return data;
  }

  async function logout() {
    const token = getToken();
    if (token) {
      await fetch(API, {
        method: 'DELETE',
        headers: { 'x-dit-session': token },
        keepalive: true,
      }).catch(() => {});
    }
    clearSession();
  }

  async function whoami() {
    const token = getToken();
    if (!token) return null;
    try {
      const res = await fetch(API, {
        headers: { 'x-dit-session': token },
        cache: 'no-store',
      });
      if (res.status === 401 || res.status === 403) { clearSession(); return null; }
      if (!res.ok) throw new Error('Authentication service unavailable (HTTP ' + res.status + ').');
      const { user } = await res.json();
      // Refresh sessionStorage with latest server-side user data
      setSession(token, user);
      return user;
    } catch (error) {
      // Preserve a potentially valid token during temporary service/network outages.
      throw error;
    }
  }

  function isAdmin() {
    const u = getStoredUser();
    return u ? isAdminRole(u.role) : false;
  }

  function can(module, action) {
    if (isAdmin()) return true;
    const u = getStoredUser();
    if (!u) return false;
    const perms = u.modules && u.modules[module];
    if (!perms) return false;
    if (perms === true) return true;
    return !!perms[action];
  }

  global.DIT_AUTH = { login, logout, whoami, getToken, authHeaders, getStoredUser, isAdmin, can };
})(window);
