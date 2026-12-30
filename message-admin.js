/* Shared user-to-admin messaging. Uses the existing Neon-backed app storage API. */
(function () {
  'use strict';
  const STORAGE_KEY = 'dit_admin_messages';
  let currentUser = null;
  try { currentUser = JSON.parse(sessionStorage.getItem('loggedInUser') || 'null'); } catch (_) {}
  if (!currentUser) return;

  const role = String(currentUser.role || '').toLowerCase();
  const isAdmin = role === 'admin' || role === 'administrator';
  const userId = String(currentUser.userId || currentUser.id || currentUser.username || currentUser.email || currentUser.fullName || 'user');
  const displayName = String(currentUser.fullName || currentUser.username || currentUser.email || 'User');

  function readMessages() {
    try {
      const raw = window.neonStorage && window.neonStorage.getItem(STORAGE_KEY);
      const parsed = typeof raw === 'string' ? JSON.parse(raw || '[]') : (raw || []);
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      console.error('[messages] Unable to load messages:', error);
      return [];
    }
  }
  function writeMessages(messages) {
    if (!window.neonStorage || typeof window.neonStorage.setItem !== 'function') {
      throw new Error('Shared database storage is unavailable.');
    }
    return window.neonStorage.setItem(STORAGE_KEY, JSON.stringify(messages));
  }
  function safeDate(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
  }
  function styles() {
    if (document.getElementById('adminMessagesStyles')) return;
    const style = document.createElement('style');
    style.id = 'adminMessagesStyles';
    style.textContent = `
      .admin-message-modal{position:fixed;inset:0;z-index:12000;display:none;align-items:center;justify-content:center;padding:18px;background:rgba(15,23,42,.6)}
      .admin-message-modal.is-open{display:flex}.admin-message-panel{position:relative;width:min(620px,100%);max-height:85vh;overflow:auto;background:#fff;color:#172033;border-radius:12px;padding:22px;box-shadow:0 24px 70px #0003}
      .admin-message-panel h2{margin:0 34px 6px 0;font-size:1.2rem}.admin-message-panel p{margin:0 0 16px;color:#667085}
      .admin-message-panel textarea{box-sizing:border-box;width:100%;min-height:110px;resize:vertical;border:1px solid #cbd5e1;border-radius:7px;padding:11px;font:inherit;color:inherit}
      .admin-message-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:10px}.admin-message-actions button,.admin-message-read{border:0;border-radius:6px;padding:9px 13px;font:inherit;cursor:pointer}
      .admin-message-send{background:#087f5b;color:#fff;font-weight:600}.admin-message-cancel,.admin-message-read{background:#eef2f6;color:#263244}
      .admin-message-clear{background:#fff1f0;color:#b42318;border:1px solid #fecdca!important;font-weight:600}
      .admin-message-close{position:absolute;right:12px;top:10px;border:0;background:transparent;font-size:24px;cursor:pointer;color:#475467}
      .admin-message-list{display:grid;gap:10px}.admin-message-item{border:1px solid #e2e8f0;border-left:3px solid #94a3b8;border-radius:7px;padding:12px}.admin-message-item.is-unread{border-left-color:#087f5b;background:#f4fbf8}
      .admin-message-meta{display:flex;justify-content:space-between;gap:10px;margin-bottom:7px;color:#667085;font-size:.82rem}.admin-message-sender{color:#172033;font-weight:700}
      .admin-message-body{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.5}.admin-message-reply{margin-top:10px;padding:10px;background:#f1f5f9;border-radius:7px}.admin-message-reply textarea{min-height:72px;margin-top:8px}
      .admin-inbox-button{position:relative;display:inline-grid;place-items:center;width:42px;height:42px;margin-right:10px;border:1px solid var(--border,#dce2e8);border-radius:8px;background:var(--bg-secondary,#fff);color:var(--fg,#172033);cursor:pointer}
      .admin-inbox-count{position:absolute;top:-5px;right:-5px;min-width:18px;height:18px;padding:0 4px;border-radius:10px;background:#d94841;color:#fff;font-size:11px;line-height:18px;text-align:center}.admin-inbox-count[hidden]{display:none}
      @media(max-width:520px){.admin-message-panel{padding:16px}.admin-message-meta{flex-direction:column;gap:2px}}
    `;
    document.head.appendChild(style);
  }
  function modal(title, subtitle) {
    const overlay = document.createElement('div'); overlay.className = 'admin-message-modal';
    const panel = document.createElement('section'); panel.className = 'admin-message-panel'; panel.setAttribute('role','dialog'); panel.setAttribute('aria-modal','true'); panel.setAttribute('aria-label',title);
    const closeBtn = document.createElement('button'); closeBtn.type='button'; closeBtn.className='admin-message-close'; closeBtn.textContent='×'; closeBtn.setAttribute('aria-label','Close');
    const h = document.createElement('h2'); h.textContent=title; const p=document.createElement('p'); p.textContent=subtitle;
    panel.append(closeBtn,h,p); overlay.appendChild(panel); document.body.appendChild(overlay);
    const close=()=>overlay.classList.remove('is-open'); closeBtn.addEventListener('click',close); overlay.addEventListener('click',e=>{if(e.target===overlay)close();});
    return {overlay,panel,close};
  }
  function node(tag, cls, value) { const el=document.createElement(tag); if(cls)el.className=cls; if(value!==undefined)el.textContent=value; return el; }


  function notify(title, body, key) {
    styles();
    let host = document.getElementById('ditMessageNotifications');
    if (!host) {
      host = document.createElement('div');
      host.id = 'ditMessageNotifications';
      host.style.cssText = 'position:fixed;top:16px;right:16px;z-index:13000;display:grid;gap:8px;width:min(360px,calc(100vw - 32px));pointer-events:none';
      document.body.appendChild(host);
    }
    const toast = node('div','admin-message-item is-unread');
    toast.style.cssText = 'pointer-events:auto;background:#fff;color:#172033;box-shadow:0 8px 28px #0003;border-radius:10px;padding:13px;border:1px solid #dbe4ee';
    const head = node('div','admin-message-meta',title);
    const text = node('div','admin-message-body',body);
    const actions = node('div','admin-message-actions');
    const open = node('button','admin-message-send','Open messages');
    open.type = 'button';
    open.addEventListener('click', () => {
      const target = document.querySelector('[data-admin-inbox]');
      if (target) target.click(); else window.location.href='dashboard.html?openMessages=1';
      toast.remove();
    });
    const dismiss = node('button','admin-message-cancel','Dismiss');
    dismiss.type='button'; dismiss.addEventListener('click',()=>toast.remove());
    actions.append(open,dismiss); toast.append(head,text,actions); host.appendChild(toast);
    window.setTimeout(()=>{ if(toast.isConnected) toast.remove(); },12000);
    if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
      try { new Notification(title,{body,tag:key||'dit-message'}); } catch (_) {}
    }
  }

  async function refreshSharedMessages() {
    if (window.neonStorage && typeof window.neonStorage.refreshKey === 'function') {
      try { await window.neonStorage.refreshKey(STORAGE_KEY); } catch (error) {
        console.warn('[messages] background refresh failed:', error.message || error);
      }
    }
    return readMessages();
  }

  function initUser() {
    if (isAdmin) return;
    const menu=document.getElementById('navDropdownMenu');
    if(menu && menu.querySelector('[data-message-admin]')) return;
    styles();
    const trigger=node('button',menu?'nav-dropdown-item':'admin-inbox-button',menu?'Message Admin':'Message Admin'); trigger.type='button'; trigger.dataset.messageAdmin='true';
    if(menu){ const adminLink=document.getElementById('adminPanelNavItem'); const divider=menu.querySelector('.nav-dropdown-divider'); menu.insertBefore(trigger,adminLink||divider||null); }
    else { trigger.style.cssText='position:fixed;right:18px;bottom:18px;z-index:11000;width:auto;padding:10px 14px;background:#087f5b;color:white;border:0;border-radius:24px;box-shadow:0 5px 18px #0003'; document.body.appendChild(trigger); }
    const box=modal('Message Administrator','Send a private message to the system administrator.');
    const form=document.createElement('form'); const input=document.createElement('textarea'); input.maxLength=2000; input.required=true; input.placeholder='Write your message…'; input.setAttribute('aria-label','Message');
    const actions=node('div','admin-message-actions'); const cancel=node('button','admin-message-cancel','Cancel'); cancel.type='button'; cancel.addEventListener('click',box.close);
    const send=node('button','admin-message-send','Send message'); send.type='submit'; actions.append(cancel,send); form.append(input,actions);
    const replies=node('div','admin-message-list'); replies.style.marginTop='16px'; box.panel.append(form,replies);
    function renderReplies(){
      replies.replaceChildren(node('h3','','Your conversation'));
      const mine=readMessages().filter(m=>String(m.senderId)===userId || (m.direction==='admin_to_user' && (String(m.recipientId)===userId || m.recipientId==='all'))).sort((a,b)=>new Date(a.createdAt)-new Date(b.createdAt));
      if(!mine.length){replies.append(node('div','admin-message-empty','You have not sent any messages yet.'));return;}
      mine.forEach(m=>{const card=node('article','admin-message-item');card.append(node('div','admin-message-meta',`Sent ${safeDate(m.createdAt)} · ${m.status||'Sent'}`),node('div','admin-message-body',m.message||''));
        (m.replies||[]).forEach(r=>{const reply=node('div','admin-message-reply');reply.append(node('div','admin-message-meta',`Administrator · ${safeDate(r.createdAt)}`),node('div','admin-message-body',r.message));card.append(reply);});replies.append(card);});
    }
    trigger.addEventListener('click',()=>{input.value='';renderReplies();box.overlay.classList.add('is-open');});
    form.addEventListener('submit',e=>{e.preventDefault();const message=input.value.trim();if(!message)return;
      try{const all=readMessages();all.push({id:`${Date.now()}-${Math.random().toString(36).slice(2)}`,direction:'user_to_admin',recipientId:'admin',sender:displayName,senderId:userId,email:String(currentUser.email||''),message,createdAt:new Date().toISOString(),read:false,status:'Sent',replies:[]});writeMessages(all);input.value='';renderReplies();window.alert('Your message has been sent to the administrator.');}
      catch(err){console.error(err);window.alert('Your message could not be saved. Please try again.');}
    });
    let knownReplyIds = new Set(readMessages().filter(m=>String(m.senderId)===userId).flatMap(m=>(m.replies||[]).map(r=>String(r.id||r.createdAt))).concat(readMessages().filter(m=>m.direction==='admin_to_user' && (String(m.recipientId)===userId || m.recipientId==='all')).map(m=>'admin:'+String(m.id))));
    window.setInterval(async()=>{
      const latest=await refreshSharedMessages();
      let changed=false;
      latest.filter(m=>m.direction==='admin_to_user' && (String(m.recipientId)===userId || m.recipientId==='all')).forEach(m=>{const mid=String(m.id);if(!knownReplyIds.has('admin:'+mid)){knownReplyIds.add('admin:'+mid);notify(m.recipientId==='all'?'New system announcement':'New private message from administrator',m.message||'You have a new message.',mid);changed=true;}});
      latest.filter(m=>String(m.senderId)===userId).forEach(m=>(m.replies||[]).forEach(r=>{
        const rid=String(r.id||r.createdAt);
        if(!knownReplyIds.has(rid)){knownReplyIds.add(rid);notify('New administrator reply',r.message||'You have received a reply.',rid);changed=true;}
      }));
      if(changed && box.overlay.classList.contains('is-open')) renderReplies();
    },4000);
  }

  function initAdmin() {
    if(!isAdmin) return;
    const isDashboard=(location.pathname.split('/').pop()||'').toLowerCase()==='dashboard.html';
    styles();
    if(!isDashboard){let known=new Set(readMessages().map(m=>String(m.id)));window.setInterval(async()=>{const latest=await refreshSharedMessages();latest.filter(m=>(m.direction==='user_to_admin'||!m.direction)&&!known.has(String(m.id))).forEach(m=>{known.add(String(m.id));notify('New message from '+(m.sender||'a user'),'A user sent you a message. Open the dashboard to reply.',m.id);});},4000);return;}
    const header=document.querySelector('.header-right');
    const button=node('button','admin-inbox-button');button.type='button';button.dataset.adminInbox='true';button.title='Messages from users';button.setAttribute('aria-label','Messages from users');
    const icon=node('span','','✉'); const badge=node('span','admin-inbox-count','0');badge.hidden=true;button.append(icon,badge);
    if(header && !header.querySelector('[data-admin-inbox]')) header.insertBefore(button,header.querySelector('.logout-btn')||null);
    else if(!document.querySelector('[data-admin-inbox]')) { /* no floating inbox icon outside dashboard */ }
    const box=modal('Messages and announcements','Reply privately, message one user, or send an announcement to everyone.');
    const compose=node('section','admin-message-item');
    const recipientLabel=node('label','','Recipient'); recipientLabel.style.cssText='display:block;font-weight:600;margin-bottom:6px';
    const recipient=document.createElement('select'); recipient.style.cssText='width:100%;padding:10px;border:1px solid #cbd5e1;border-radius:7px;margin-bottom:9px';
    const broadcast=document.createElement('option'); broadcast.value='all'; broadcast.textContent='All ordinary users (announcement)'; recipient.append(broadcast);
    function refreshRecipients(){
      while(recipient.options.length>1) recipient.remove(1);
      try { const usersRaw=window.neonStorage && window.neonStorage.getItem('dit_stores_users'); const users=typeof usersRaw==='string'?JSON.parse(usersRaw||'[]'):(usersRaw||[]); (Array.isArray(users)?users:[]).filter(u=>!['admin','administrator'].includes(String(u.role||'').toLowerCase())).forEach(u=>{const id=String(u.userId||u.id||u.username||u.email||u.fullName||'');if(!id)return;const opt=document.createElement('option');opt.value=id;opt.textContent=(u.fullName||u.username||u.email||id)+' ('+id+')';recipient.append(opt);}); } catch(e){console.warn('[messages] User list unavailable',e);}
    }
    refreshRecipients();
    const composeInput=document.createElement('textarea');composeInput.maxLength=2000;composeInput.placeholder='Write a private message or announcement…';composeInput.setAttribute('aria-label','Admin message');
    const composeActions=node('div','admin-message-actions');const composeSend=node('button','admin-message-send','Send message');composeSend.type='button';composeActions.append(composeSend);compose.append(recipientLabel,recipient,composeInput,composeActions);
    const clearActions=node('div','admin-message-actions');
    const clearIncoming=node('button','admin-message-clear','Clear messages from users');clearIncoming.type='button';clearActions.append(clearIncoming);
    const list=node('div','admin-message-list');box.panel.append(compose,clearActions,list);
    composeSend.addEventListener('click',()=>{const message=composeInput.value.trim();if(!message)return;const target=recipient.value||'all';const all=readMessages();all.push({id:`${Date.now()}-${Math.random().toString(36).slice(2)}`,direction:'admin_to_user',recipientId:target,sender:displayName,senderId:userId,message,createdAt:new Date().toISOString(),read:false,status:'Sent',replies:[]});try{writeMessages(all);composeInput.value='';window.alert(target==='all'?'Announcement sent to all ordinary users.':'Private message sent.');}catch(err){console.error(err);window.alert('Message could not be saved.');}});
    clearIncoming.addEventListener('click',async()=>{
      if(!window.confirm('Delete all messages received from users, including their replies? Messages and announcements sent by administrators will be kept.'))return;
      try{
        if(window.neonStorage&&typeof window.neonStorage.refreshKey==='function')await window.neonStorage.refreshKey(STORAGE_KEY);
        const previousValue=window.neonStorage.getItem(STORAGE_KEY);
        const all=readMessages();
        const remaining=all.filter(m=>m.direction&&m.direction!=='user_to_admin');
        const removedCount=all.length-remaining.length;
        if(!removedCount){window.alert('There are no messages from users to clear.');return;}
        try{
          await writeMessages(remaining);
        }catch(error){
          if(window.neonStorage.restoreLocalItem)window.neonStorage.restoreLocalItem(STORAGE_KEY,previousValue);
          throw error;
        }
        knownMessageIds=new Set(remaining.map(m=>String(m.id)));
        render();
        window.alert('Messages received from users have been cleared.');
      }catch(error){
        console.error('[messages] Unable to clear user messages:',error);
        window.alert('Messages could not be cleared. Please try again.');
      }
    });
    function render(){const messages=readMessages().sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt));const unread=messages.filter(m=>!m.read).length;badge.textContent=unread>99?'99+':String(unread);badge.hidden=!unread;list.replaceChildren();
      if(!messages.length){list.append(node('div','admin-message-empty','No messages yet.'));return;}
      messages.forEach(m=>{const card=node('article',`admin-message-item${m.read?'':' is-unread'}`);card.append(node('div','admin-message-meta',`${m.sender||'User'} · ${safeDate(m.createdAt)}`));if(m.email)card.append(node('div','admin-message-meta',m.email));card.append(node('div','admin-message-body',m.message||''));
        (m.replies||[]).forEach(r=>{const reply=node('div','admin-message-reply');reply.append(node('div','admin-message-meta',`Admin reply · ${safeDate(r.createdAt)}`),node('div','admin-message-body',r.message));card.append(reply);});
        const controls=node('div','admin-message-actions');if(!m.read){const mark=node('button','admin-message-read','Mark as read');mark.type='button';mark.addEventListener('click',()=>{const all=readMessages();const target=all.find(x=>x.id===m.id);if(target){target.read=true;writeMessages(all);render();}});controls.append(mark);}
        const replyForm=document.createElement('form');const replyInput=document.createElement('textarea');replyInput.maxLength=2000;replyInput.required=true;replyInput.placeholder='Write a reply to this user…';replyInput.setAttribute('aria-label','Reply');const send=node('button','admin-message-send','Send reply');send.type='submit';replyForm.append(replyInput,send);replyForm.addEventListener('submit',e=>{e.preventDefault();const message=replyInput.value.trim();if(!message){return;}const all=readMessages();const target=all.find(x=>x.id===m.id);if(!target)return;target.replies=Array.isArray(target.replies)?target.replies:[];target.replies.push({id:`${Date.now()}-${Math.random().toString(36).slice(2)}`,message,createdAt:new Date().toISOString(),admin:displayName});target.status='Replied';target.read=true;try{writeMessages(all);render();}catch(err){console.error(err);window.alert('Reply could not be saved.');}});
        card.append(controls,replyForm);list.append(card);
      });
    }
    button.addEventListener('click',()=>{refreshRecipients();render();box.overlay.classList.add('is-open');});
    let knownMessageIds = new Set(readMessages().map(m=>String(m.id)));
    window.setInterval(async()=>{
      const latest=await refreshSharedMessages();
      const incoming=latest.filter(m=>(m.direction==='user_to_admin' || !m.direction) && !knownMessageIds.has(String(m.id)));
      incoming.forEach(m=>{knownMessageIds.add(String(m.id));notify('New message from '+(m.sender||'a user'),m.message||'A user sent a message.',m.id);});
      if(incoming.length || box.overlay.classList.contains('is-open')) render();
    },4000);
    document.addEventListener('keydown',e=>{if(e.key==='Escape')box.close();});
    render();
    if(new URLSearchParams(location.search).get('openMessages')==='1')setTimeout(()=>button.click(),250);
  }

  initUser(); initAdmin();
})();
