/* DIT Stores: client-side module and action permission guard.
   This supplements the existing module checks and keeps unauthorized UI actions from firing.
   Server-side authorization must also be implemented before this can be considered a security boundary. */
(function () {
  'use strict';
  var page = (location.pathname.split('/').pop() || '').toLowerCase();
  var map = {
    'clothing.html': 'clothing',
    'inventories.html': 'inventories',
    'pay-stores.html': 'payStores',
    'jobscard.html': 'jobscard',
    'personnel.html': 'personnel',
    'reports.html': 'reports'
  };
  var moduleKey = map[page];
  if (!moduleKey) return;

  var user = null;
  try { user = JSON.parse(sessionStorage.getItem('loggedInUser') || 'null'); } catch (_) {}
  var isAdmin = !!(user && /^(admin|administrator)$/i.test(String(user.role || '')));
  var permission = isAdmin ? { view: true, add: true, edit: true, delete: true } :
    ((user && user.modules && user.modules[moduleKey]) || {});
  function allowed(action) { return isAdmin || permission === true || (!!permission && permission[action] === true); }
  var viewOnly = !isAdmin && !!permission && (permission === true || permission.view === true) && !permission.add && !permission.edit && !permission.delete;

  if (!user) {
    location.replace('index.html');
    return;
  }
  if (!allowed('view')) {
    location.replace('dashboard.html?access=denied&module=' + encodeURIComponent(moduleKey));
    return;
  }

  if (viewOnly) {
    document.documentElement.classList.add('dit-view-only');
    var st=document.createElement('style'); st.textContent='html.dit-view-only button,html.dit-view-only a,html.dit-view-only input,html.dit-view-only select,html.dit-view-only textarea,html.dit-view-only [onclick],html.dit-view-only [role=button],html.dit-view-only summary{pointer-events:none!important;cursor:default!important}';
    (document.head||document.documentElement).appendChild(st);
    ['click','dblclick','submit','change','input','keydown','keyup','contextmenu','dragstart'].forEach(function(type){document.addEventListener(type,function(e){var t=e.target;if(t&&t.closest&&t.closest('button,a[href],input,select,textarea,[onclick],[role=button],summary,[tabindex]')){e.preventDefault();e.stopImmediatePropagation();}},true);});
    document.addEventListener('focusin',function(e){if(e.target&&/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(e.target.tagName))e.target.blur();},true);
  }
  function actionFor(el) {
    var form = el.closest && el.closest('form');
    var modal = el.closest && el.closest('.modal, .modal-overlay, [role="dialog"]');
    var descriptor = [
      el.getAttribute && el.getAttribute('onclick'),
      el.id, el.getAttribute && el.getAttribute('aria-label'),
      el.getAttribute && el.getAttribute('title'),
      el.innerText, el.value
    ].filter(Boolean).join(' ').toLowerCase();

    if (/\b(delete|remove|trash|discard|purge)\b/.test(descriptor)) return 'delete';
    if (/handleRowAction/.test(descriptor) || /\b(edit|update|modify|transfer|move|adjust|mark|status|return|issue|loan|assign|unserviceable)\b/.test(descriptor)) return 'edit';
    if (/\b(add|create|new|import|receive|register|save new)\b/.test(descriptor)) return 'add';

    if (/\b(save|submit|confirm)\b/.test(descriptor)) {
      var context = ((form && (form.id + ' ' + form.className)) || '') + ' ' +
        ((modal && (modal.id + ' ' + modal.innerText.slice(0, 180))) || '');
      context = context.toLowerCase();
      if (/\b(edit|update)\b/.test(context) || (form && form.querySelector('[name="editId"], #editId, input[id*="edit"]'))) return 'edit';
      if (/\b(delete|remove)\b/.test(context)) return 'delete';
      return 'add';
    }
    return null;
  }

  function deny(event) {
    var target = event.target && event.target.closest &&
      event.target.closest('button, [role="button"], input[type="submit"], input[type="button"], a[onclick], div[onclick], span[onclick]');
    if (!target) return;
    var action = actionFor(target);
    if (!action || allowed(action)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (window.showToast) {
      try { window.showToast('You do not have permission to ' + action + ' in this module.', 'error'); return; } catch (_) {}
    }
    window.alert('Access denied: your account does not have ' + action.toUpperCase() + ' permission for this module.');
  }

  document.addEventListener('click', deny, true);
  document.addEventListener('submit', function (event) {
    var form = event.target;
    if (!form || form.tagName !== 'FORM') return;
    var modal = form.closest('.modal, .modal-overlay, [role="dialog"]');
    var context = ((form.id || '') + ' ' + (form.className || '') + ' ' +
      (modal ? (modal.id + ' ' + modal.innerText.slice(0, 180)) : '')).toLowerCase();
    var isEdit = /\b(edit|update)\b/.test(context) ||
      !!form.querySelector('[name="editId"], #editId, input[id*="edit"]');
    var action = isEdit ? 'edit' : 'add';
    if (allowed(action)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    window.alert('Access denied: your account does not have ' + action.toUpperCase() + ' permission for this module.');
  }, true);

  window.DITModuleAccess = {
    module: moduleKey,
    isAdmin: isAdmin,
    can: allowed,
    require: function (action) {
      if (allowed(action)) return true;
      if (window.showToast) { try { window.showToast('Permission denied: ' + action + ' is not allowed.', 'error'); } catch (_) {} }
      return false;
    }
  };
})();
