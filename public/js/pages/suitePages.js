import { apiFetch, esc, formatBytes, formatDateTime, playZoomChime, renderThemeToggleBtn, showToast } from '../api.js';

function initials(name) {
  return String(name || 'C').split(/\s+/).filter(Boolean).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
}

// 1. UNIFIED CHAT & MAIL HUB + TELEGRAM-STYLE MESSAGING CHAT (CELESTIAL THEME)
export async function renderCommHubPage(container, ctx) {
  let activeTab = ctx.initialTab === 'mail' ? 'mail' : 'chat';

  container.innerHTML = `
    <div class="cm-comm-hub">
      <header class="cm-comm-switchbar">
        <div class="cm-comm-switch-left">
          <div class="cm-comm-seg" role="tablist" aria-label="Chat and Mail switcher">
            <button type="button" class="cm-comm-tab ${activeTab === 'chat' ? 'active' : ''}" data-comm-tab="chat" role="tab" aria-selected="${activeTab === 'chat' ? 'true' : 'false'}">💬 Chat</button>
            <button type="button" class="cm-comm-tab ${activeTab === 'mail' ? 'active' : ''}" data-comm-tab="mail" role="tab" aria-selected="${activeTab === 'mail' ? 'true' : 'false'}">✉️ Mail</button>
          </div>
        </div>
        <div class="cm-comm-switch-right">
          <span class="cm-comm-hint">Chat &amp; Mail Workspace</span>
          ${renderThemeToggleBtn({ extraClass: 'cm-mob-only-btn' })}
        </div>
      </header>
      <div id="cm-comm-stage" class="cm-comm-stage"></div>
    </div>
  `;

  const stage = document.getElementById('cm-comm-stage');
  const syncTabButtons = () => {
    container.querySelectorAll('[data-comm-tab]').forEach((btn) => {
      const isAct = btn.getAttribute('data-comm-tab') === activeTab;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', isAct ? 'true' : 'false');
    });
  };

  async function switchTab(nextTab, updateUrl = true) {
    activeTab = nextTab === 'mail' ? 'mail' : 'chat';
    syncTabButtons();
    if (updateUrl) {
      const targetUrl = activeTab === 'mail' ? '/app/chat?tab=mail' : '/app/chat';
      if (window.location.pathname + window.location.search !== targetUrl) {
        window.history.replaceState({}, '', targetUrl);
      }
    }
    if (typeof window.__cmRoomCleanup === 'function') {
      try { window.__cmRoomCleanup(); } catch { /* ignore */ }
    }
    const mount = document.createElement('div');
    mount.className = 'cm-comm-pane';
    mount.innerHTML = `
      <div class="boot-loading" role="status" aria-live="polite" style="min-height:240px;">
        <div class="boot-spinner" aria-hidden="true"></div>
        <span>${activeTab === 'mail' ? 'Loading Mail…' : 'Loading Chat…'}</span>
      </div>
    `;
    stage.replaceChildren(mount);
    const hubCtx = {
      ...ctx,
      embeddedInHub: true,
      navigate: (target) => {
        if (target === '/app/chat') { switchTab('chat', true); return; }
        if (target === '/app/mail' || target === '/app/chat?tab=mail') { switchTab('mail', true); return; }
        ctx.navigate(target);
      },
    };
    if (activeTab === 'mail') await renderMailPage(mount, hubCtx);
    else await renderChatPage(mount, hubCtx);
  }

  container.querySelectorAll('[data-comm-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-comm-tab');
      if (next !== activeTab) switchTab(next, true);
    });
  });

  await switchTab(activeTab, false);
}

export async function renderChatPage(container, ctx) {
  const { user, navigate, embeddedInHub } = ctx;
  const data = await apiFetch('/api/chat/channels');
  let channels = data.channels || [];
  let contacts = data.contacts || [];
  let activeId = channels[0]?.id || null;
  let messages = [];
  let channelFilter = '';
  let contactFilter = '';
  let listTab = 'all'; // 'all' | 'direct' | 'groups'
  let msgSearchOpen = false;
  let msgSearchQuery = '';
  let emojiOpen = false;
  let attachMenuOpen = false;
  let newChatOpen = false;
  let infoOpen = false;
  let replyTarget = null;
  let pendingAttachment = null; // { file, kind }
  let isUploadingMedia = false;
  let mediaRecorder = null;
  let recordStream = null;
  let recordChunks = [];
  let recordTimer = null;
  let recordStartedAt = 0;
  let isRecordingVoice = false;
  let recordSeconds = 0;
  let typingUser = '';
  let typingClearTimer = null;
  let lastTypingSentAt = 0;
  let mobileThreadOpen = false;
  let wsConnected = false;
  const seenMsgIds = new Set();

  const TG_REACTIONS = ['👍', '❤️', '😂', '🎉', '🔥', '🙏'];
  const QUICK_PALETTE = ['👍', '❤️', '😂', '🎉', '🔥', '👏', '✅', '🙏', '💡', '👋'];

  function stopVoiceRecorder(discard = true) {
    if (recordTimer) { clearInterval(recordTimer); recordTimer = null; }
    isRecordingVoice = false;
    recordSeconds = 0;
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      try {
        if (discard) mediaRecorder.onstop = null;
        mediaRecorder.stop();
      } catch { /* ignore */ }
    }
    if (recordStream) {
      recordStream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } });
      recordStream = null;
    }
    mediaRecorder = null;
    if (discard) recordChunks = [];
  }

  function inferKindFromFile(file) {
    const t = String(file?.type || '').toLowerCase();
    if (t.startsWith('audio/')) return 'audio';
    if (t.startsWith('video/')) return 'video';
    if (t.startsWith('image/')) return 'image';
    return 'file';
  }

  async function uploadChatAttachment(file, kind, captionText = '') {
    if (!activeId || !file) return;
    isUploadingMedia = true;
    draw();
    try {
      const qs = new URLSearchParams({
        kind: kind || inferKindFromFile(file),
        fileName: file.name || `media_${Date.now()}`,
      });
      if (captionText.trim()) qs.set('caption', captionText.trim());
      if (replyTarget?.id) qs.set('replyToId', replyTarget.id);
      const sent = await apiFetch(`/api/chat/channels/${encodeURIComponent(activeId)}/attachments?${qs.toString()}`, {
        method: 'POST',
        headers: { 'Content-Type': file.type || 'application/octet-stream' },
        body: file,
      });
      pendingAttachment = null;
      replyTarget = null;
      emojiOpen = false;
      attachMenuOpen = false;
      recordMessageArrival(sent.message);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      isUploadingMedia = false;
      draw();
      document.getElementById('chat-body-input')?.focus();
    }
  }

  const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${wsProto}//${window.location.host}/ws/suite?topic=${encodeURIComponent('chat:' + (activeId || ''))}`);
  ws.onopen = () => {
    wsConnected = true;
    const dot = document.getElementById('tg-ws-dot');
    const txt = document.getElementById('tg-ws-txt');
    if (dot) dot.classList.add('online');
    if (txt && !typingUser) updateSubtitle();
  };
  ws.onclose = () => {
    wsConnected = false;
    const dot = document.getElementById('tg-ws-dot');
    if (dot) dot.classList.remove('online');
    updateSubtitle();
  };

  window.__cmRoomCleanup = () => {
    stopVoiceRecorder(true);
    if (typingClearTimer) clearTimeout(typingClearTimer);
    try { ws.close(); } catch { /* ignore */ }
    window.__cmRoomCleanup = null;
  };

  function formatTgTime(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    } catch {
      return '';
    }
  }

  function formatTgDatePill(iso) {
    if (!iso) return 'Today';
    const d = new Date(iso);
    const today = new Date();
    if (d.toDateString() === today.toDateString()) return 'Today';
    return d.toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' });
  }

  function syncChannelPreview(channelId, msgBody, msgAt, senderName) {
    const ch = channels.find((c) => c.id === channelId);
    if (!ch) return;
    if (msgBody !== undefined) {
      ch.last_message_body = msgBody;
      ch.last_message_at = msgAt;
      ch.last_sender_name = senderName;
    }
    drawSidebarList();
  }

  function syncChannelMeta(chId) {
    const ch = channels.find((c) => c.id === chId);
    if (!ch) return;
    ch.message_count = messages.length;
    const last = messages[messages.length - 1];
    ch.last_message_body = last ? last.body : '';
    ch.last_message_at = last ? last.created_at : ch.created_at;
    ch.last_sender_name = last ? last.sender_name : '';
  }

  function recordMessageArrival(m) {
    if (!m || !m.id || seenMsgIds.has(m.id)) return;
    seenMsgIds.add(m.id);
    const ch = channels.find((c) => c.id === m.channel_id);
    if (ch) ch.message_count = Number(ch.message_count || 0) + 1;
    syncChannelPreview(m.channel_id, m.body, m.created_at, m.sender_name);
    if (m.channel_id === activeId && !messages.some((x) => x.id === m.id)) {
      messages.push(m);
      drawMessages();
    }
  }

  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'chat_message') {
        typingUser = '';
        updateSubtitle();
        recordMessageArrival(msg.message);
      } else if (msg.type === 'chat_reaction') {
        const target = messages.find((m) => m.id === msg.messageId);
        if (target) {
          target.reactions_json = msg.reactionsJson;
          drawMessages();
        }
      } else if (msg.type === 'chat_deleted') {
        messages = messages.filter((m) => m.id !== msg.messageId);
        syncChannelMeta(activeId);
        drawMessages();
        drawSidebarList();
        updateSubtitle();
      } else if (msg.type === 'chat_typing' && msg.channelId === activeId && msg.displayName !== user?.name) {
        typingUser = msg.typing ? `${msg.displayName} is typing…` : '';
        updateSubtitle();
        if (typingClearTimer) clearTimeout(typingClearTimer);
        if (msg.typing) {
          typingClearTimer = setTimeout(() => { typingUser = ''; updateSubtitle(); }, 3000);
        }
      }
    } catch { /* ignore */ }
  };

  function updateSubtitle() {
    const sub = document.getElementById('tg-ws-txt');
    if (!sub) return;
    if (typingUser) {
      sub.textContent = typingUser;
      sub.classList.add('typing');
    } else {
      sub.classList.remove('typing');
      const active = channels.find((c) => c.id === activeId);
      const isDm = Boolean(active?.is_direct || active?.dm_pair_key);
      sub.textContent = wsConnected
        ? (isDm ? 'online · direct message' : (active?.description || `${messages.length} messages · live`))
        : 'reconnecting…';
    }
  }

  async function selectChannel(chId, openMobile = false) {
    activeId = chId;
    replyTarget = null;
    emojiOpen = false;
    typingUser = '';
    if (openMobile) mobileThreadOpen = true;
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'subscribe', topic: `chat:${chId}` }));
    }
    const res = await apiFetch(`/api/chat/channels/${encodeURIComponent(chId)}/messages`);
    messages = res.messages || [];
    for (const m of messages) seenMsgIds.add(m.id);
    const ch = channels.find((c) => c.id === chId);
    if (ch) {
      ch.message_count = messages.length;
      if (messages.length > 0) {
        const last = messages[messages.length - 1];
        ch.last_message_body = last.body;
        ch.last_message_at = last.created_at;
        ch.last_sender_name = last.sender_name;
      }
    }
    draw();
  }

  async function startDirectChat(contactId) {
    try {
      const res = await apiFetch('/api/chat/direct', { method: 'POST', json: { targetUserId: contactId } });
      newChatOpen = false;
      const listRes = await apiFetch('/api/chat/channels');
      channels = listRes.channels || [];
      contacts = listRes.contacts || [];
      await selectChannel(res.channel.id, true);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function renderReactionChips(m) {
    let map = {};
    try { map = JSON.parse(m.reactions_json || '{}') || {}; } catch { map = {}; }
    const entries = Object.entries(map).filter(([, ids]) => Array.isArray(ids) && ids.length > 0);
    if (!entries.length) return '';
    return `
      <div class="tg-reactions-row">
        ${entries.map(([emoji, ids]) => `
          <button type="button" class="tg-react-chip ${ids.includes(user?.id) ? 'mine' : ''}" data-react-id="${esc(m.id)}" data-react-emoji="${esc(emoji)}">
            <span>${emoji}</span><span>${ids.length}</span>
          </button>
        `).join('')}
      </div>
    `;
  }

  function drawMessages() {
    const feed = document.getElementById('chat-msg-feed');
    if (!feed) return;
    const visibleMsgs = msgSearchQuery
      ? messages.filter((m) => `${m.sender_name} ${m.body}`.toLowerCase().includes(msgSearchQuery.toLowerCase()))
      : messages;

    if (visibleMsgs.length === 0) {
      feed.innerHTML = `
        <div class="tg-empty-thread">
          <div class="tg-empty-pill">${msgSearchQuery ? 'No messages match this search' : 'No messages yet — send a message below to start.'}</div>
        </div>
      `;
      return;
    }

    let lastDateLabel = '';
    feed.innerHTML = visibleMsgs.map((m) => {
      const dateLabel = formatTgDatePill(m.created_at);
      const dateDivider = dateLabel !== lastDateLabel
        ? `<div class="tg-date-divider"><span>${esc(dateLabel)}</span></div>`
        : '';
      lastDateLabel = dateLabel;

      const isMine = user && m.sender_id === user.id;
      let replyBlock = '';
      if (m.reply_preview_json) {
        try {
          const rp = JSON.parse(m.reply_preview_json);
          replyBlock = `
            <div class="tg-reply-quote ${isMine ? 'mine' : ''}">
              <strong>${esc(rp.senderName || 'Message')}</strong>
              <span>${esc(rp.body || '')}</span>
            </div>
          `;
        } catch { /* ignore */ }
      }

      const attUrl = m.attachment_kind ? `/api/chat/attachments/${encodeURIComponent(m.id)}` : '';
      let mediaBlock = '';
      if (m.attachment_kind === 'audio') {
        mediaBlock = `
          <div class="tg-media-audio">
            <audio controls preload="metadata" src="${attUrl}"></audio>
            <div class="tg-media-caption-meta">
              <span>${esc(m.attachment_name || 'Voice message')}</span>
              <span>${formatBytes(m.attachment_size || 0)}</span>
            </div>
          </div>
        `;
      } else if (m.attachment_kind === 'video') {
        mediaBlock = `
          <div class="tg-media-video">
            <video controls playsinline preload="metadata" src="${attUrl}"></video>
            <div class="tg-media-caption-meta">
              <span>${esc(m.attachment_name || 'Video')}</span>
              <a href="${attUrl}?download=1">Download</a>
            </div>
          </div>
        `;
      } else if (m.attachment_kind === 'image') {
        mediaBlock = `
          <div class="tg-media-image">
            <img src="${attUrl}" alt="${esc(m.attachment_name || 'Image attachment')}" loading="lazy" />
          </div>
        `;
      } else if (m.attachment_kind === 'file') {
        mediaBlock = `
          <a class="tg-media-file ${isMine ? 'mine' : ''}" href="${attUrl}?download=1">
            <span class="tg-file-ico">📄</span>
            <span class="tg-file-meta">
              <strong>${esc(m.attachment_name || 'Attachment')}</strong>
              <span>${formatBytes(m.attachment_size || 0)} · Download</span>
            </span>
          </a>
        `;
      }

      const showCaption = !m.attachment_kind || (m.body && !/^(Voice \/ Audio|Video|Photo|File):\s/.test(m.body));

      return `
        ${dateDivider}
        <div class="tg-msg-row ${isMine ? 'mine' : 'theirs'}" data-msg-id="${esc(m.id)}">
          ${!isMine ? `<span class="tg-msg-avatar" style="background:${esc(m.avatar_color || '#155EEF')};overflow:hidden;" title="${esc(m.sender_name)}">${m.avatar_url ? `<img class="cm-av-img" src="${esc(m.avatar_url)}" alt="${esc(m.sender_name)}" />` : esc(initials(m.sender_name))}</span>` : ''}
          <div class="tg-bubble-wrap">
            <div class="tg-bubble ${isMine ? 'mine' : 'theirs'}">
              ${!isMine ? `<div class="tg-sender-name" style="color:${esc(m.avatar_color || '#155EEF')};">${esc(m.sender_name)} <span>· ${esc(m.sender_role)}</span></div>` : ''}
              ${replyBlock}
              ${mediaBlock}
              ${showCaption ? `<div class="tg-bubble-text">${esc(m.body)}</div>` : ''}
              <div class="tg-bubble-meta">
                <span>${esc(formatTgTime(m.created_at))}</span>
                ${isMine ? `<span class="tg-ticks" title="Delivered &amp; Synced" aria-label="Delivered">✓✓</span>` : ''}
              </div>
              <div class="tg-hover-actions" aria-label="Message actions">
                ${TG_REACTIONS.slice(0, 3).map((em) => `<button type="button" class="tg-act-btn" data-react-id="${esc(m.id)}" data-react-emoji="${em}" title="React ${em}">${em}</button>`).join('')}
                <button type="button" class="tg-act-btn" data-reply-id="${esc(m.id)}" title="Reply">↩</button>
                ${(isMine || user?.role === 'admin') ? `<button type="button" class="tg-act-btn del" data-del-msg="${esc(m.id)}" title="Delete">✕</button>` : ''}
              </div>
            </div>
            ${renderReactionChips(m)}
          </div>
        </div>
      `;
    }).join('');
    feed.scrollTop = feed.scrollHeight;

    feed.querySelectorAll('[data-react-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const id = btn.getAttribute('data-react-id');
          const emoji = btn.getAttribute('data-react-emoji');
          const res = await apiFetch(`/api/chat/messages/${encodeURIComponent(id)}/react`, { method: 'POST', json: { emoji } });
          const target = messages.find((x) => x.id === id);
          if (target) target.reactions_json = res.reactionsJson;
          drawMessages();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    feed.querySelectorAll('[data-reply-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = messages.find((x) => x.id === btn.getAttribute('data-reply-id'));
        if (!target) return;
        replyTarget = { id: target.id, senderName: target.sender_name, body: target.body };
        draw();
        document.getElementById('chat-body-input')?.focus();
      });
    });

    feed.querySelectorAll('[data-del-msg]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const id = btn.getAttribute('data-del-msg');
          await apiFetch(`/api/chat/messages/${encodeURIComponent(id)}`, { method: 'DELETE' });
          messages = messages.filter((x) => x.id !== id);
          syncChannelMeta(activeId);
          drawMessages();
          drawSidebarList();
          updateSubtitle();
          showToast('Message deleted.');
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  function getFilteredChats() {
    return channels.filter((c) => {
      if (listTab === 'direct' && !c.is_direct && !c.dm_pair_key) return false;
      if (listTab === 'groups' && (c.is_direct || c.dm_pair_key)) return false;
      if (channelFilter) {
        const q = channelFilter.toLowerCase();
        return `${c.name} ${c.last_message_body || ''}`.toLowerCase().includes(q);
      }
      return true;
    });
  }

  function drawSidebarList() {
    const listEl = document.getElementById('tg-chat-list');
    if (!listEl) return;
    const visibleChats = getFilteredChats();
    listEl.innerHTML = visibleChats.length === 0
      ? `<div style="padding:24px 14px;text-align:center;font-size:12.5px;color:var(--cm-text-muted);display:flex;flex-direction:column;gap:10px;align-items:center;">
          <span>No matching chats yet.</span>
          <button type="button" class="btn btn-primary btn-sm cm-pill-btn" id="tg-empty-new-chat">+ Start New Chat</button>
        </div>`
      : visibleChats.map((c) => {
        const isDm = Boolean(c.is_direct || c.dm_pair_key);
        const avBg = isDm ? (c.peer_avatar_color || '#155EEF') : '#155EEF';
        const isSelfLast = user && c.last_sender_name === user.name;
        const preview = c.last_message_body
          ? `${isSelfLast ? 'You: ' : c.last_sender_name ? `${c.last_sender_name.split(' ')[0]}: ` : ''}${c.last_message_body}`
          : (c.description || 'Tap to message');
        return `
          <button type="button" class="tg-chat-item ${c.id === activeId ? 'active' : ''}" data-ch="${esc(c.id)}">
            <span class="tg-avatar" style="background:${c.id === activeId ? 'rgba(255,255,255,0.22)' : esc(avBg)};overflow:hidden;">${isDm && c.peer_avatar_url ? `<img class="cm-av-img" src="${esc(c.peer_avatar_url)}" alt="${esc(c.name)}" />` : (isDm ? esc(initials(c.name)) : '#')}</span>
            <span class="tg-chat-item-body">
              <span class="tg-chat-item-top">
                <strong class="tg-chat-item-name">${esc(c.name)}</strong>
                <span class="tg-chat-item-time">${esc(formatTgTime(c.last_message_at || c.created_at))}</span>
              </span>
              <span class="tg-chat-item-bottom">
                <span class="tg-chat-preview">${esc(preview)}</span>
                <span class="tg-count-pill">${Number(c.message_count || 0)}</span>
              </span>
            </span>
          </button>
        `;
      }).join('');

    listEl.querySelectorAll('[data-ch]').forEach((b) => {
      b.addEventListener('click', () => selectChannel(b.getAttribute('data-ch'), true));
    });
    document.getElementById('tg-empty-new-chat')?.addEventListener('click', () => {
      newChatOpen = true;
      draw();
    });
  }

  function draw() {
    const active = channels.find((c) => c.id === activeId);
    const activeIsDm = Boolean(active?.is_direct || active?.dm_pair_key);

    container.innerHTML = `
      <div class="tg-shell ${mobileThreadOpen ? 'mobile-thread-open' : ''} ${infoOpen ? 'info-open' : ''}">
        <aside class="tg-sidebar" id="tg-sidebar" aria-label="WhatsApp-style chats and channels">
          <div class="tg-sidebar-head" style="flex-direction:column;align-items:stretch;gap:10px;padding:14px 14px 10px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <div style="display:flex;align-items:center;gap:8px;">
                <strong style="font-size:18px;font-weight:800;color:var(--cm-text);letter-spacing:-0.01em;">Chats</strong>
              </div>
              <div style="display:flex;align-items:center;gap:6px;">
                ${embeddedInHub ? '' : renderThemeToggleBtn({ extraClass: 'cm-mob-only-btn' })}
                <button type="button" class="btn btn-primary btn-sm cm-pill-btn" style="padding:6px 12px;font-size:12px;" id="tg-new-chat-btn" aria-label="Start New Chat">
                  ${newChatOpen ? '✕ Close' : '+ New Chat'}
                </button>
              </div>
            </div>
            <input id="chat-filter-inp" class="tg-search-input" placeholder="Search chats or people…" value="${esc(channelFilter)}" aria-label="Search chats" />
          </div>

          ${newChatOpen ? `
            <div class="tg-new-chat-drawer" id="tg-new-chat-drawer">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                <strong style="font-size:12px;color:var(--cm-text);letter-spacing:0.03em;text-transform:uppercase;">Start New Chat</strong>
                <button type="button" class="tg-light-btn sm" id="tg-close-new-chat" aria-label="Close">✕</button>
              </div>
              <input id="tg-contact-search-inp" class="tg-dark-input" style="width:100%;margin-bottom:8px;" placeholder="Filter people by name or email…" value="${esc(contactFilter)}" />
              <div class="tg-contacts-list">
                ${contacts
                  .filter((ct) => !contactFilter.trim() || `${ct.name} ${ct.email} ${ct.role}`.toLowerCase().includes(contactFilter.trim().toLowerCase()))
                  .map((ct) => `
                  <button type="button" class="tg-contact-row" data-dm-user="${esc(ct.id)}">
                    <span class="tg-avatar sm" style="background:${esc(ct.avatar_color || '#155EEF')};overflow:hidden;">${ct.avatar_url ? `<img class="cm-av-img" src="${esc(ct.avatar_url)}" alt="${esc(ct.name)}" />` : esc(initials(ct.name))}</span>
                    <span style="min-width:0;text-align:left;">
                      <strong style="display:block;font-size:12.5px;color:var(--cm-text);">${esc(ct.name)}</strong>
                      <span style="font-size:11px;color:var(--cm-text-muted);">${esc(ct.role)} · ${esc(ct.email)}</span>
                    </span>
                  </button>
                `).join('')}
              </div>
              <form id="new-dm-email-form" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--cm-border);display:flex;gap:6px;">
                <input id="new-dm-email-inp" type="email" class="tg-dark-input" placeholder="Or message by user email…" required />
                <button type="submit" class="btn btn-primary btn-sm" style="padding:6px 12px;">Chat</button>
              </form>
              <form id="new-ch-form" style="margin-top:8px;display:flex;gap:6px;">
                <input id="new-ch-name" class="tg-dark-input" placeholder="Or new group chat name…" required />
                <button type="submit" class="btn btn-secondary btn-sm" style="padding:6px 12px;">Group</button>
              </form>
            </div>
          ` : ''}

          <div class="tg-folder-tabs" role="tablist" aria-label="Chat folders">
            ${[
              ['all', 'All'],
              ['direct', 'Direct'],
              ['groups', 'Groups'],
            ].map(([id, lbl]) => `
              <button type="button" class="tg-folder-tab ${listTab === id ? 'active' : ''}" data-tg-tab="${id}">${lbl}</button>
            `).join('')}
          </div>

          <div id="tg-chat-list" class="tg-chat-list"></div>
        </aside>

        <section class="tg-main" aria-label="Active conversation">
          <header class="tg-chat-header">
            <div class="tg-head-left">
              <button type="button" class="tg-light-btn tg-back-btn" id="tg-mobile-back" aria-label="Back to chats">←</button>
              <span class="tg-avatar" style="background:${activeIsDm ? esc(active?.peer_avatar_color || '#155EEF') : '#155EEF'};overflow:hidden;">
                ${activeIsDm && active?.peer_avatar_url ? `<img class="cm-av-img" src="${esc(active.peer_avatar_url)}" alt="${esc(active?.name)}" />` : (activeIsDm ? esc(initials(active?.name)) : '#')}
              </span>
              <div class="tg-head-meta">
                <strong class="tg-header-title">${esc(active?.name || 'Select a chat')}</strong>
                <div class="tg-header-status-row">
                  <i id="tg-ws-dot" class="tg-ws-dot ${wsConnected ? 'online' : ''}"></i>
                  <span id="tg-ws-txt" class="tg-header-sub ${typingUser ? 'typing' : ''}">
                    ${typingUser || (wsConnected ? (activeIsDm ? 'online · direct message' : (String(active?.description || '').trim() || 'live channel · synced')) : 'connecting…')}
                  </span>
                </div>
              </div>
            </div>
            <div class="tg-head-actions">
              <button type="button" class="tg-light-btn ${msgSearchOpen ? 'active' : ''}" id="tg-search-toggle" title="Search messages" aria-label="Search messages">🔍</button>
              <button type="button" class="tg-light-btn ${infoOpen ? 'active' : ''}" id="tg-info-toggle" title="Chat Info" aria-label="Chat Info">ⓘ</button>
              ${activeIsDm && active?.peer_user_id ? `<button type="button" class="btn btn-secondary btn-sm cm-pill-btn" style="padding:7px 11px;" id="chat-audio-call" title="Audio Call">Call</button>` : ''}
              <button type="button" class="btn btn-primary btn-sm cm-pill-btn" style="padding:7px 14px;" id="chat-goto-meetings">Video Call</button>
            </div>
          </header>

          ${msgSearchOpen ? `
            <div class="tg-inthread-search">
              <input id="tg-msg-search-inp" class="tg-inthread-input" placeholder="Search messages in this chat…" value="${esc(msgSearchQuery)}" />
              <button type="button" class="tg-light-btn sm" id="tg-clear-search" aria-label="Clear search">✕</button>
            </div>
          ` : ''}

          <div id="chat-msg-feed" class="tg-feed"></div>

          <div class="tg-composer-area">
            ${replyTarget ? `
              <div class="tg-reply-banner" id="tg-reply-banner">
                <div style="min-width:0;">
                  <strong style="font-size:12px;color:var(--cm-blue);">Reply to ${esc(replyTarget.senderName)}</strong>
                  <div style="font-size:12px;color:var(--cm-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(replyTarget.body)}</div>
                </div>
                <button type="button" class="tg-light-btn sm" id="tg-cancel-reply" aria-label="Cancel reply">✕</button>
              </div>
            ` : ''}

            ${pendingAttachment ? `
              <div class="tg-reply-banner" id="tg-staged-attachment">
                <div style="min-width:0;">
                  <strong style="font-size:12px;color:var(--cm-blue);">Attached (${esc(pendingAttachment.kind)}): ${esc(pendingAttachment.file.name)}</strong>
                  <div style="font-size:11.5px;color:var(--cm-text-muted);">${formatBytes(pendingAttachment.file.size)} · Add optional caption and press Send</div>
                </div>
                <button type="button" class="tg-light-btn sm" id="tg-clear-attachment" aria-label="Remove attachment">✕</button>
              </div>
            ` : ''}

            ${emojiOpen ? `
              <div class="tg-emoji-tray" id="tg-emoji-tray" role="menu" aria-label="Emoji picker">
                ${QUICK_PALETTE.map((em) => `<button type="button" class="tg-emoji-item" data-insert-emoji="${em}">${em}</button>`).join('')}
              </div>
            ` : ''}

            ${attachMenuOpen ? `
              <div class="tg-attach-popover" id="tg-attach-popover" role="menu" aria-label="Attach media">
                <button type="button" class="tg-attach-opt" id="tg-pick-media">🖼️ Photo or Video</button>
                <button type="button" class="tg-attach-opt" id="tg-pick-audio">🎵 Audio Track</button>
                <button type="button" class="tg-attach-opt" id="tg-pick-file">📄 Document / File</button>
              </div>
            ` : ''}

            <input id="tg-file-media" type="file" accept="image/*,video/*" hidden />
            <input id="tg-file-audio" type="file" accept="audio/*" hidden />
            <input id="tg-file-doc" type="file" hidden />

            ${isRecordingVoice ? `
              <div class="tg-composer-bar">
                <div class="tg-composer-pill tg-recording-pill">
                  <span class="pulse-dot" style="background:var(--cm-red);"></span>
                  <strong style="font-size:13px;color:var(--cm-text);">Recording voice note · ${String(Math.floor(recordSeconds / 60))}:${String(recordSeconds % 60).padStart(2, '0')}</strong>
                </div>
                <button type="button" class="btn btn-secondary btn-sm cm-pill-btn" id="tg-rec-cancel">Cancel</button>
                <button type="button" class="btn btn-primary btn-sm cm-pill-btn" id="tg-rec-send">Send Voice</button>
              </div>
            ` : `
              <form id="chat-send-form" class="tg-composer-bar">
                <div class="tg-composer-pill">
                  <button type="button" class="tg-light-btn sm ${emojiOpen ? 'active' : ''}" id="tg-emoji-btn" title="Emoji picker" aria-label="Emoji picker">😊</button>
                  <button type="button" class="tg-light-btn sm ${attachMenuOpen ? 'active' : ''}" id="tg-attach-btn" title="Attach Audio, Video, Photo, or File" aria-label="Attach media or file">📎</button>
                  <input id="chat-body-input" class="tg-composer-input" placeholder="${pendingAttachment ? 'Add a caption (optional)…' : 'Write a message…'}" aria-label="Message body" ${pendingAttachment ? '' : 'required'} ${isUploadingMedia ? 'disabled' : ''} />
                  <button type="button" class="tg-light-btn sm" id="tg-mic-btn" title="Record Voice Note" aria-label="Record voice note" ${isUploadingMedia ? 'disabled' : ''}>🎙️</button>
                </div>
                <button type="submit" class="tg-send-btn" id="tg-send-btn" title="Send message" aria-label="Send message" ${isUploadingMedia ? 'disabled' : ''}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>
                </button>
              </form>
            `}
          </div>
        </section>

        ${infoOpen ? `
          <aside class="tg-info-pane" id="tg-info-pane" aria-label="Chat Info">
            <div style="display:flex;justify-content:space-between;align-items:center;padding-bottom:10px;border-bottom:1px solid var(--cm-border);">
              <strong style="font-size:14px;">Chat Info</strong>
              <button type="button" class="tg-light-btn sm" id="tg-close-info" aria-label="Close info">✕</button>
            </div>
            <div style="text-align:center;padding:12px 4px;">
              <span class="tg-avatar" style="width:54px;height:54px;font-size:20px;margin:0 auto 10px;background:${activeIsDm ? esc(active?.peer_avatar_color || '#155EEF') : '#155EEF'};">
                ${activeIsDm ? esc(initials(active?.name)) : '#'}
              </span>
              <strong style="display:block;font-size:15px;">${esc(active?.name || '')}</strong>
              <span style="font-size:12px;color:var(--cm-text-muted);">${esc(active?.description || '')}</span>
            </div>
            <div style="border-top:1px solid var(--cm-border);padding-top:12px;">
              <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--cm-text-muted);margin-bottom:8px;">
                Directory (${contacts.length})
              </div>
              <div class="list-stack" style="gap:6px;">
                ${contacts.map((ct) => `
                  <button type="button" class="tg-info-contact" data-dm-user="${esc(ct.id)}">
                    <span class="tg-avatar sm" style="background:${esc(ct.avatar_color || '#155EEF')};overflow:hidden;">${ct.avatar_url ? `<img class="cm-av-img" src="${esc(ct.avatar_url)}" alt="${esc(ct.name)}" />` : esc(initials(ct.name))}</span>
                    <span style="min-width:0;text-align:left;">
                      <strong style="display:block;font-size:12.5px;color:var(--cm-text);">${esc(ct.name)}</strong>
                      <span style="font-size:11px;color:var(--cm-text-muted);">${esc(ct.role)}</span>
                    </span>
                  </button>
                `).join('')}
              </div>
            </div>
          </aside>
        ` : ''}
      </div>
    `;

    drawSidebarList();
    drawMessages();

    const launchDirectZoomCall = async (callMode) => {
      if (activeIsDm && active?.peer_user_id) {
        try {
          playZoomChime('attend');
          const res = await apiFetch('/api/meetings/instant-call', {
            method: 'POST',
            json: {
              targetUserId: active.peer_user_id,
              callMode,
              title: `${user.name} ↔ ${active.name}`,
            },
          });
          if (res.inviteToken) sessionStorage.setItem(`cm_new_invite_${res.meeting.id}`, res.inviteToken);
          sessionStorage.setItem(`cm_calling_peer_${res.meeting.id}`, JSON.stringify({
            targetUserIds: [active.peer_user_id],
            targetName: active.name,
            callMode,
            isInstantCall: true,
            startedAt: Date.now(),
          }));
          sessionStorage.setItem(`cm_auto_av_${res.meeting.id}`, JSON.stringify({
            audio: true,
            video: callMode === 'video',
            skipMuteOnEntry: true,
          }));
          showToast(`Ringing ${active.name} (${callMode} call)…`);
          navigate(`/app/room/${encodeURIComponent(res.meeting.id)}`);
          return;
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
      navigate('/app/meetings');
    };
    document.getElementById('chat-audio-call')?.addEventListener('click', () => launchDirectZoomCall('audio'));
    document.getElementById('chat-goto-meetings')?.addEventListener('click', () => launchDirectZoomCall('video'));
    document.getElementById('tg-mobile-back')?.addEventListener('click', () => { mobileThreadOpen = false; draw(); });
    document.getElementById('tg-new-chat-btn')?.addEventListener('click', () => { newChatOpen = !newChatOpen; draw(); });
    document.getElementById('tg-close-new-chat')?.addEventListener('click', () => { newChatOpen = false; draw(); });
    document.getElementById('tg-info-toggle')?.addEventListener('click', () => { infoOpen = !infoOpen; draw(); });
    document.getElementById('tg-close-info')?.addEventListener('click', () => { infoOpen = false; draw(); });

    container.querySelectorAll('[data-dm-user]').forEach((b) => {
      b.addEventListener('click', () => startDirectChat(b.getAttribute('data-dm-user')));
    });

    container.querySelectorAll('[data-tg-tab]').forEach((b) => {
      b.addEventListener('click', () => {
        listTab = b.getAttribute('data-tg-tab');
        draw();
      });
    });

    document.getElementById('chat-filter-inp')?.addEventListener('input', (e) => {
      channelFilter = e.target.value;
      drawSidebarList();
    });

    document.getElementById('tg-search-toggle')?.addEventListener('click', () => {
      msgSearchOpen = !msgSearchOpen;
      if (!msgSearchOpen) msgSearchQuery = '';
      draw();
      document.getElementById('tg-msg-search-inp')?.focus();
    });

    document.getElementById('tg-clear-search')?.addEventListener('click', () => {
      msgSearchQuery = '';
      msgSearchOpen = false;
      draw();
    });

    document.getElementById('tg-msg-search-inp')?.addEventListener('input', (e) => {
      msgSearchQuery = e.target.value;
      drawMessages();
    });

    document.getElementById('tg-cancel-reply')?.addEventListener('click', () => {
      replyTarget = null;
      draw();
    });

    document.getElementById('tg-emoji-btn')?.addEventListener('click', () => {
      emojiOpen = !emojiOpen;
      attachMenuOpen = false;
      draw();
      document.getElementById('chat-body-input')?.focus();
    });

    document.getElementById('tg-attach-btn')?.addEventListener('click', () => {
      attachMenuOpen = !attachMenuOpen;
      emojiOpen = false;
      draw();
    });

    document.getElementById('tg-clear-attachment')?.addEventListener('click', () => {
      pendingAttachment = null;
      draw();
    });

    const stagePickedFile = (file, forcedKind = null) => {
      if (!file) return;
      if (file.size > 25 * 1024 * 1024) {
        showToast('Attachments must be 25 MB or smaller.', 'error');
        return;
      }
      pendingAttachment = { file, kind: forcedKind || inferKindFromFile(file) };
      attachMenuOpen = false;
      draw();
      document.getElementById('chat-body-input')?.focus();
    };

    document.getElementById('tg-pick-media')?.addEventListener('click', () => document.getElementById('tg-file-media')?.click());
    document.getElementById('tg-pick-audio')?.addEventListener('click', () => document.getElementById('tg-file-audio')?.click());
    document.getElementById('tg-pick-file')?.addEventListener('click', () => document.getElementById('tg-file-doc')?.click());
    document.getElementById('tg-file-media')?.addEventListener('change', (e) => stagePickedFile(e.target.files?.[0]));
    document.getElementById('tg-file-audio')?.addEventListener('change', (e) => stagePickedFile(e.target.files?.[0], 'audio'));
    document.getElementById('tg-file-doc')?.addEventListener('change', (e) => stagePickedFile(e.target.files?.[0], 'file'));

    document.getElementById('tg-mic-btn')?.addEventListener('click', async () => {
      if (!activeId) return;
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        showToast('Microphone recording is unavailable in this browser. Use 📎 Audio Track to upload audio.', 'error');
        return;
      }
      try {
        recordStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        recordChunks = [];
        const mime = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '';
        mediaRecorder = mime ? new MediaRecorder(recordStream, { mimeType: mime }) : new MediaRecorder(recordStream);
        mediaRecorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) recordChunks.push(ev.data);
        };
        mediaRecorder.start(250);
        isRecordingVoice = true;
        recordStartedAt = Date.now();
        recordSeconds = 0;
        attachMenuOpen = false;
        emojiOpen = false;
        recordTimer = setInterval(() => {
          recordSeconds = Math.floor((Date.now() - recordStartedAt) / 1000);
          const strong = document.querySelector('.tg-recording-pill strong');
          if (strong) {
            strong.textContent = `Recording voice note · ${Math.floor(recordSeconds / 60)}:${String(recordSeconds % 60).padStart(2, '0')}`;
          }
        }, 500);
        draw();
      } catch {
        stopVoiceRecorder(true);
        showToast('Microphone permission denied or no microphone detected.', 'error');
      }
    });

    document.getElementById('tg-rec-cancel')?.addEventListener('click', () => {
      stopVoiceRecorder(true);
      draw();
    });

    document.getElementById('tg-rec-send')?.addEventListener('click', () => {
      if (!mediaRecorder) return;
      const rec = mediaRecorder;
      const outMime = rec.mimeType || 'audio/webm';
      rec.onstop = async () => {
        const blob = new Blob(recordChunks, { type: outMime });
        recordChunks = [];
        stopVoiceRecorder(true);
        if (blob.size > 0) {
          const voiceFile = new File([blob], `voice_note_${Date.now()}.webm`, { type: outMime });
          await uploadChatAttachment(voiceFile, 'audio');
        } else {
          draw();
        }
      };
      if (rec.state !== 'inactive') rec.stop();
    });

    container.querySelectorAll('[data-insert-emoji]').forEach((b) => {
      b.addEventListener('click', () => {
        const inp = document.getElementById('chat-body-input');
        if (!inp) return;
        inp.value += b.getAttribute('data-insert-emoji');
        emojiOpen = false;
        draw();
        const fresh = document.getElementById('chat-body-input');
        if (fresh) {
          fresh.value = inp.value;
          fresh.focus();
        }
      });
    });

    document.getElementById('new-dm-email-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const emailInput = document.getElementById('new-dm-email-inp');
      const email = emailInput?.value.trim();
      if (!email) return;
      try {
        const res = await apiFetch('/api/chat/direct', { method: 'POST', json: { email } });
        newChatOpen = false;
        contactFilter = '';
        const listRes = await apiFetch('/api/chat/channels');
        channels = listRes.channels || [];
        contacts = listRes.contacts || [];
        await selectChannel(res.channel.id, true);
      } catch (err) { showToast(err.message, 'error'); }
    });

    document.getElementById('tg-contact-search-inp')?.addEventListener('input', (e) => {
      contactFilter = e.target.value;
      const pos = e.target.selectionStart;
      draw();
      const restored = document.getElementById('tg-contact-search-inp');
      if (restored) {
        restored.focus();
        if (pos !== null) restored.setSelectionRange(pos, pos);
      }
    });

    document.getElementById('new-ch-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await apiFetch('/api/chat/channels', { method: 'POST', json: { name: document.getElementById('new-ch-name').value } });
        channels.unshift({ ...res.channel, message_count: 0 });
        newChatOpen = false;
        showToast(`Group "${res.channel.name}" created.`);
        await selectChannel(res.channel.id, true);
      } catch (err) { showToast(err.message, 'error'); }
    });

    document.getElementById('chat-body-input')?.addEventListener('input', () => {
      const now = Date.now();
      if (ws.readyState === WebSocket.OPEN && activeId && now - lastTypingSentAt > 1200) {
        lastTypingSentAt = now;
        ws.send(JSON.stringify({ type: 'chat_typing', channelId: activeId, typing: true }));
      }
    });

    document.getElementById('chat-send-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!activeId || isUploadingMedia) return;
      const inp = document.getElementById('chat-body-input');
      const body = inp.value.trim();
      if (pendingAttachment) {
        await uploadChatAttachment(pendingAttachment.file, pendingAttachment.kind, body);
        return;
      }
      if (!body) return;
      try {
        const payload = replyTarget ? { body, replyToId: replyTarget.id } : { body };
        const sent = await apiFetch(`/api/chat/channels/${encodeURIComponent(activeId)}/messages`, { method: 'POST', json: payload });
        inp.value = '';
        replyTarget = null;
        emojiOpen = false;
        attachMenuOpen = false;
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'chat_typing', channelId: activeId, typing: false }));
        }
        recordMessageArrival(sent.message);
        draw();
        document.getElementById('chat-body-input')?.focus();
      } catch (err) { showToast(err.message, 'error'); }
    });
  }

  if (activeId) await selectChannel(activeId, false);
  else draw();
}

// 2. MAIL
export async function renderMailPage(container, ctx) {
  const { navigate, embeddedInHub } = ctx;
  let box = 'inbox';
  let messages = [];
  let dir = [];
  let contacts = [];
  let selectedId = null;
  let mailQuery = '';
  let composeOpen = false;
  let replyDraft = null;
  let mobileReaderOpen = false;

  async function load() {
    const [mData, uData] = await Promise.all([apiFetch(`/api/mail?box=${box}`), apiFetch('/api/auth/users-directory')]);
    messages = mData.messages || [];
    dir = uData.users || [];
    contacts = (mData.contacts && mData.contacts.length) ? mData.contacts : dir;
    if (!selectedId || !messages.some((m) => m.id === selectedId)) {
      selectedId = messages[0]?.id || null;
    }
    draw();
  }

  function formatShortMailDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function avatarBgFor(name) {
    const palette = ['#155EEF', '#0F4CD4', '#0B0B0F', '#3B82F6', '#D62828'];
    let hash = 0;
    const s = String(name || '');
    for (let i = 0; i < s.length; i += 1) hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
    return palette[hash % palette.length];
  }

  function openComposeView(draft = null) {
    replyDraft = draft;
    composeOpen = true;
    mobileReaderOpen = true;
    draw();
    requestAnimationFrame(() => {
      if (draft?.toEmail) document.getElementById('mail-sub')?.focus();
      else document.getElementById('mail-to')?.focus();
    });
  }

  function draw() {
    const visible = messages.filter((m) => {
      if (!mailQuery) return true;
      const hay = `${m.subject} ${m.other_name} ${m.other_email} ${m.body}`.toLowerCase();
      return hay.includes(mailQuery.toLowerCase());
    });
    const activeMsg = !composeOpen ? (visible.find((m) => m.id === selectedId) || visible[0] || null) : null;
    const unreadCount = box === 'inbox' ? messages.filter((m) => !m.is_read).length : 0;

    container.innerHTML = `
      <div class="mail-shell ${mobileReaderOpen ? 'mobile-reader-open' : ''}">
        <header class="mail-topbar">
          <div class="mail-topbar-left">
            <strong style="font-size:17px;letter-spacing:-0.02em;color:var(--cm-black);">Mail</strong>
            <div class="mail-mobile-folders" role="tablist" aria-label="Mail folders">
              ${[
                { id: 'inbox', label: 'Inbox', badge: unreadCount || null },
                { id: 'sent', label: 'Sent', badge: null },
                { id: 'archived', label: 'Archived', badge: null },
              ].map((f) => `
                <button type="button" class="mail-tab ${box === f.id ? 'active' : ''}" data-box="${f.id}" role="tab" aria-selected="${box === f.id ? 'true' : 'false'}">
                  <span>${f.label}</span>
                  ${f.badge ? `<span class="mail-tab-count">${f.badge}</span>` : ''}
                </button>
              `).join('')}
            </div>
          </div>

          <div class="mail-search-wrap">
            <span class="mail-search-ico" aria-hidden="true">🔍</span>
            <input id="mail-search-inp" class="mail-search-input" placeholder="Search mail by sender, subject, or message…" value="${esc(mailQuery)}" aria-label="Search mail" />
            ${mailQuery ? `<button type="button" class="mail-search-clear" id="mail-clear-search" aria-label="Clear search">✕</button>` : ''}
          </div>

          <div class="mail-topbar-actions">
            <button type="button" class="btn btn-secondary btn-sm cm-pill-btn" id="mail-refresh-btn">Refresh</button>
            ${embeddedInHub ? '' : `<button type="button" class="btn btn-secondary btn-sm cm-pill-btn mail-hide-sm" id="mail-goto-chat">Team Chat</button>`}
            <button type="button" class="btn btn-secondary btn-sm cm-pill-btn mail-hide-sm" id="mail-goto-cal">Calendar</button>
            <button type="button" class="btn btn-primary btn-sm cm-pill-btn cm-mob-only-btn" id="mail-open-compose">+ Compose</button>
          </div>
        </header>

        <div class="mail-body-grid">
          <aside class="mail-rail" aria-label="Mailbox folders">
            <button type="button" class="btn btn-primary cm-pill-btn" style="width:100%;justify-content:center;padding:10px 16px;" id="mail-rail-compose">
              + Compose Mail
            </button>
            <div class="mail-rail-nav" role="tablist" aria-label="Folders">
              ${[
                { id: 'inbox', label: 'Inbox', count: box === 'inbox' ? (unreadCount || messages.length) : null },
                { id: 'sent', label: 'Sent', count: box === 'sent' ? messages.length : null },
                { id: 'archived', label: 'Archived', count: box === 'archived' ? messages.length : null },
              ].map((f) => `
                <button type="button" class="mail-rail-btn ${box === f.id && !composeOpen ? 'active' : ''}" data-box="${f.id}">
                  <span>${f.label}</span>
                  ${f.count !== null ? `<span class="mail-rail-badge">${f.count}</span>` : ''}
                </button>
              `).join('')}
            </div>

            <div class="mail-rail-contacts">
              <div class="mail-rail-label">Quick Message</div>
              ${contacts.slice(0, 6).map((u) => `
                <button type="button" class="mail-contact-chip" data-compose-to="${esc(u.email)}" title="${esc(u.email)}">
                  <span class="mail-item-avatar" style="width:24px;height:24px;font-size:10px;margin-top:0;background:${avatarBgFor(u.name)};">${esc(initials(u.name))}</span>
                  <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(u.name)}</span>
                </button>
              `).join('')}
            </div>
          </aside>

          <div class="mail-list-col" aria-label="Mail list">
            <div class="mail-list-header">
              <span>${box[0].toUpperCase() + box.slice(1)}</span>
              <span class="mail-list-meta">${visible.length} ${visible.length === 1 ? 'message' : 'messages'}</span>
            </div>
            <div class="mail-list-scroll">
              ${visible.length === 0 ? `
                <div class="mail-empty-col">
                  <div style="font-size:26px;margin-bottom:6px;">✉️</div>
                  <strong>No messages in ${esc(box)}</strong>
                  <span>${mailQuery ? 'Try adjusting your search filter.' : 'Click Compose to send your first mail.'}</span>
                </div>
              ` : visible.map((m) => `
                <button type="button" class="mail-list-item ${!composeOpen && activeMsg?.id === m.id ? 'active' : ''} ${box === 'inbox' && !m.is_read ? 'unread' : ''}" data-sel-mail="${esc(m.id)}">
                  <span class="mail-item-avatar" style="background:${avatarBgFor(m.other_name)};">${esc(initials(m.other_name))}</span>
                  <span class="mail-item-content">
                    <span class="mail-item-top">
                      <strong class="mail-item-sender">${esc(m.other_name)}</strong>
                      <span class="mail-item-date">${esc(formatShortMailDate(m.created_at))}</span>
                    </span>
                    <span class="mail-item-subject">
                      ${box === 'inbox' && !m.is_read ? `<i class="mail-unread-dot" aria-label="Unread"></i>` : ''}
                      <span>${esc(m.subject)}</span>
                    </span>
                    <span class="mail-item-snippet">${esc(String(m.body || '').replace(/\s+/g, ' ').trim())}</span>
                  </span>
                </button>
              `).join('')}
            </div>
          </div>

          <section class="mail-reader-col" aria-label="${composeOpen ? 'Compose message' : 'Message reader'}">
            ${composeOpen ? `
              <div class="mail-compose-pane">
                <div class="mail-compose-head">
                  <div style="display:flex;align-items:center;gap:10px;">
                    <button type="button" class="btn btn-secondary btn-sm mail-back-btn" id="mail-mobile-back">← Back</button>
                    <h2 style="margin:0;font-size:19px;color:var(--cm-black);">${replyDraft ? 'Reply to Message' : 'New Message'}</h2>
                  </div>
                  <button type="button" class="btn btn-ghost btn-sm" id="mail-discard-compose">Discard</button>
                </div>
                <form id="mail-compose-form" class="mail-compose-form">
                  <div class="mail-compose-field-row mail-compose-to-row">
                    <label for="mail-to">To</label>
                    <div class="mail-to-wrap">
                      <input
                        id="mail-to"
                        type="text"
                        inputmode="email"
                        class="mail-compose-control"
                        required
                        autocomplete="off"
                        spellcheck="false"
                        value="${esc(replyDraft?.toEmail || '')}"
                        placeholder="Type any email address (e.g. name@example.com) or select saved…"
                        aria-autocomplete="list"
                        aria-expanded="false"
                        aria-controls="mail-to-suggestions"
                      />
                      <div id="mail-to-suggestions" class="mail-autocomplete-menu" role="listbox" hidden></div>
                    </div>
                  </div>
                  <div class="mail-compose-field-row">
                    <label for="mail-sub">Subject</label>
                    <input id="mail-sub" class="mail-compose-control" required value="${esc(replyDraft?.subject || '')}" placeholder="Write a clear subject…" />
                  </div>
                  <div class="mail-compose-editor-wrap">
                    <textarea id="mail-body" class="mail-compose-textarea" required placeholder="Write your message here…">${esc(replyDraft?.body || '')}</textarea>
                  </div>
                  <div class="mail-compose-footer">
                    <button type="submit" class="btn btn-primary cm-pill-btn" style="padding:9px 22px;">Send Mail</button>
                    <button type="button" class="btn btn-secondary cm-pill-btn" id="cancel-mail-modal">Cancel</button>
                  </div>
                </form>
              </div>
            ` : !activeMsg ? `
              <div class="empty-state" style="margin:auto;border:none;max-width:420px;">
                <strong style="font-size:17px;">${visible.length === 0 ? `Your ${box} is empty` : 'Select a message to read'}</strong>
                <p style="margin:8px 0 0;font-size:13.5px;">Select a message from the left list or use + Compose Mail to send direct academic mail.</p>
              </div>
            ` : `
              <div class="mail-reader-head">
                <button type="button" class="btn btn-secondary btn-sm mail-back-btn" id="mail-mobile-back">← Back</button>
                <div class="mail-reader-subject-row">
                  <h2>${esc(activeMsg.subject)}</h2>
                  <div class="mail-reader-actions">
                    <button type="button" class="btn btn-primary btn-sm cm-pill-btn" id="mail-reply-btn">Reply</button>
                    ${box === 'inbox' && !activeMsg.is_read ? `<button type="button" class="btn btn-secondary btn-sm cm-pill-btn" data-mark-read="${esc(activeMsg.id)}">Mark Read</button>` : ''}
                    ${box === 'inbox' ? `<button type="button" class="btn btn-secondary btn-sm cm-pill-btn" data-archive-mail="${esc(activeMsg.id)}">Archive</button>` : ''}
                  </div>
                </div>
                <div class="mail-reader-sender-bar">
                  <span class="mail-item-avatar md" style="background:${avatarBgFor(activeMsg.other_name)};">${esc(initials(activeMsg.other_name))}</span>
                  <div class="mail-reader-sender-meta">
                    <div class="mail-reader-sender-line">
                      <strong>${esc(activeMsg.other_name)}</strong>
                      <span class="mail-reader-email">&lt;${esc(activeMsg.other_email)}&gt;</span>
                    </div>
                    <div class="mail-reader-timestamp">${box === 'sent' ? (activeMsg.is_external ? 'To external email · Saved in Sent' : 'To recipient · Sent') : 'From sender · Received'} · ${esc(formatDateTime(activeMsg.created_at))}</div>
                  </div>
                </div>
              </div>
              <div class="mail-reader-body">${esc(activeMsg.body)}</div>
              <form id="mail-quick-reply-form" class="mail-quick-reply">
                <textarea id="mail-quick-reply-body" class="mail-quick-reply-input" rows="2" required placeholder="Reply directly to ${esc(activeMsg.other_name)}…"></textarea>
                <div style="display:flex;justify-content:flex-end;margin-top:8px;">
                  <button type="submit" class="btn btn-primary btn-sm cm-pill-btn">Send Reply</button>
                </div>
              </form>
            `}
          </section>
        </div>
      </div>
    `;

    document.getElementById('mail-goto-chat')?.addEventListener('click', () => navigate('/app/chat'));
    document.getElementById('mail-goto-cal')?.addEventListener('click', () => navigate('/app/calendar'));
    document.getElementById('mail-refresh-btn')?.addEventListener('click', () => load());
    document.getElementById('mail-mobile-back')?.addEventListener('click', () => {
      composeOpen = false;
      mobileReaderOpen = false;
      draw();
    });

    const openNew = () => openComposeView(null);
    document.getElementById('mail-open-compose')?.addEventListener('click', openNew);
    document.getElementById('mail-rail-compose')?.addEventListener('click', openNew);
    document.getElementById('mail-empty-compose')?.addEventListener('click', openNew);

    container.querySelectorAll('[data-compose-to]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openComposeView({ toEmail: btn.getAttribute('data-compose-to'), subject: '', body: '' });
      });
    });

    const closeCompose = () => {
      composeOpen = false;
      replyDraft = null;
      if (!selectedId) mobileReaderOpen = false;
      draw();
    };
    document.getElementById('mail-discard-compose')?.addEventListener('click', closeCompose);
    document.getElementById('cancel-mail-modal')?.addEventListener('click', closeCompose);

    const toInput = document.getElementById('mail-to');
    const toMenu = document.getElementById('mail-to-suggestions');
    if (toInput && toMenu) {
      let activeIdx = -1;
      let filtered = [];

      const closeMenu = () => {
        toMenu.hidden = true;
        toInput.setAttribute('aria-expanded', 'false');
        activeIdx = -1;
      };

      const pickContact = (email) => {
        toInput.value = email;
        closeMenu();
        const subInput = document.getElementById('mail-sub');
        if (subInput && !subInput.value.trim()) subInput.focus();
      };

      const renderMenu = () => {
        const q = toInput.value.trim().toLowerCase();
        filtered = contacts
          .filter((c) => !q || c.email.toLowerCase().includes(q) || String(c.name || '').toLowerCase().includes(q))
          .slice(0, 8);
        if (q && filtered.length === 1 && filtered[0].email.toLowerCase() === q) {
          closeMenu();
          return;
        }
        if (!filtered.length) {
          closeMenu();
          return;
        }
        if (activeIdx >= filtered.length) activeIdx = 0;
        toMenu.innerHTML = filtered.map((c, idx) => `
          <button type="button" class="mail-autocomplete-item ${idx === activeIdx ? 'active' : ''}" role="option" aria-selected="${idx === activeIdx ? 'true' : 'false'}" data-pick-email="${esc(c.email)}">
            <span class="mail-item-avatar" style="width:28px;height:28px;font-size:11px;margin-top:0;background:${avatarBgFor(c.name || c.email)};">${esc(initials(c.name || c.email))}</span>
            <span class="mail-autocomplete-meta">
              <strong>${esc(c.name && c.name !== c.email ? c.name : c.email)}</strong>
              <span>${esc(c.email)}</span>
            </span>
            <span class="mail-autocomplete-tag">${esc(c.source === 'saved' && c.role === 'saved contact' ? 'Saved' : (c.role || 'Contact'))}</span>
          </button>
        `).join('');
        toMenu.hidden = false;
        toInput.setAttribute('aria-expanded', 'true');
        toMenu.querySelectorAll('[data-pick-email]').forEach((item) => {
          item.addEventListener('mousedown', (ev) => {
            ev.preventDefault();
            pickContact(item.getAttribute('data-pick-email'));
          });
        });
      };

      toInput.addEventListener('focus', () => {
        if (toInput.value.trim()) renderMenu();
      });
      toInput.addEventListener('input', () => {
        activeIdx = 0;
        renderMenu();
      });
      toInput.addEventListener('keydown', (ev) => {
        if (toMenu.hidden || !filtered.length) return;
        if (ev.key === 'ArrowDown') {
          ev.preventDefault();
          activeIdx = (activeIdx + 1) % filtered.length;
          renderMenu();
        } else if (ev.key === 'ArrowUp') {
          ev.preventDefault();
          activeIdx = (activeIdx <= 0 ? filtered.length - 1 : activeIdx - 1);
          renderMenu();
        } else if (ev.key === 'Enter' && activeIdx >= 0 && filtered[activeIdx]) {
          ev.preventDefault();
          pickContact(filtered[activeIdx].email);
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          closeMenu();
        }
      });
      toInput.addEventListener('blur', () => {
        setTimeout(closeMenu, 120);
      });
    }

    document.getElementById('mail-compose-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const recipientEmail = document.getElementById('mail-to').value.trim();
        const result = await apiFetch('/api/mail', {
          method: 'POST',
          json: {
            recipientEmail,
            subject: document.getElementById('mail-sub').value,
            body: document.getElementById('mail-body').value,
          },
        });
        composeOpen = false;
        replyDraft = null;
        showToast(result.deliveryMode === 'external_saved' ? `Saved to Sent for ${recipientEmail}` : 'Message sent!');
        box = 'sent';
        await load();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('mail-quick-reply-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!activeMsg) return;
      const bodyText = document.getElementById('mail-quick-reply-body').value.trim();
      if (!bodyText) return;
      try {
        await apiFetch('/api/mail', {
          method: 'POST',
          json: {
            recipientEmail: activeMsg.other_email,
            subject: activeMsg.subject.startsWith('Re:') ? activeMsg.subject : `Re: ${activeMsg.subject}`,
            body: bodyText,
          },
        });
        showToast(`Reply sent to ${activeMsg.other_name}!`);
        box = 'sent';
        await load();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('mail-search-inp')?.addEventListener('input', (e) => {
      mailQuery = e.target.value;
      draw();
      const inp = document.getElementById('mail-search-inp');
      if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    });
    document.getElementById('mail-clear-search')?.addEventListener('click', () => {
      mailQuery = '';
      draw();
    });

    container.querySelectorAll('[data-box]').forEach((b) => b.addEventListener('click', () => {
      box = b.getAttribute('data-box');
      composeOpen = false;
      selectedId = null;
      mobileReaderOpen = false;
      load();
    }));

    container.querySelectorAll('[data-sel-mail]').forEach((b) => b.addEventListener('click', async () => {
      selectedId = b.getAttribute('data-sel-mail');
      composeOpen = false;
      mobileReaderOpen = true;
      const m = messages.find((x) => x.id === selectedId);
      if (m && box === 'inbox' && !m.is_read) {
        m.is_read = 1;
        await apiFetch(`/api/mail/${encodeURIComponent(m.id)}/read`, { method: 'POST', json: {} }).catch(() => {});
      }
      draw();
    }));

    document.getElementById('mail-reply-btn')?.addEventListener('click', () => {
      if (!activeMsg) return;
      openComposeView({
        toEmail: activeMsg.other_email,
        subject: activeMsg.subject.startsWith('Re:') ? activeMsg.subject : `Re: ${activeMsg.subject}`,
        body: `\n\n--- On ${formatDateTime(activeMsg.created_at)}, ${activeMsg.other_name} wrote ---\n${activeMsg.body}`,
      });
    });

    container.querySelectorAll('[data-mark-read]').forEach((b) => b.addEventListener('click', async () => {
      await apiFetch(`/api/mail/${encodeURIComponent(b.getAttribute('data-mark-read'))}/read`, { method: 'POST', json: {} });
      load();
    }));

    container.querySelectorAll('[data-archive-mail]').forEach((b) => b.addEventListener('click', async () => {
      await apiFetch(`/api/mail/${encodeURIComponent(b.getAttribute('data-archive-mail'))}/archive`, { method: 'POST', json: {} });
      showToast('Message archived.');
      selectedId = null;
      load();
    }));
  }

  await load();
}

// 3. SCHEDULER
export async function renderSchedulerPage(container, ctx) {
  const { user, navigate } = ctx;
  const isStaff = user.role === 'instructor' || user.role === 'admin';
  const data = await apiFetch('/api/scheduler/profiles');

  const defaultSlot = new Date(Date.now() + 24 * 3600_000);
  defaultSlot.setMinutes(0, 0, 0);
  const localVal = `${defaultSlot.getFullYear()}-${String(defaultSlot.getMonth() + 1).padStart(2, '0')}-${String(defaultSlot.getDate()).padStart(2, '0')}T10:00`;

  container.innerHTML = `
    <header class="cm-home-top" style="margin-bottom:18px;">
      <div>
        <span class="badge badge-blue">APPOINTMENT SCHEDULE</span>
        <h1 style="margin:6px 0 2px;">Schedule</h1>
        <p style="margin:0;color:var(--cm-text-muted);font-size:13.5px;">Book office hours and consultations—automatically provisioning a Calendar event and Meeting Room.</p>
      </div>
    </header>
    <div class="grid-2" style="align-items:start;">
      <section class="card">
        <h2 style="margin:0 0 12px;font-size:17px;">Bookable Profiles</h2>
        <div class="list-stack">
          ${data.profiles.map((p) => `
            <div class="card" style="padding:14px;">
              <strong>${esc(p.title)}</strong>
              <div style="font-size:12.5px;color:var(--cm-text-muted);margin:4px 0 8px;">
                Host: ${esc(p.host_name)} · ${p.duration_minutes} mins · Hours: ${p.start_hour}:00–${p.end_hour}:00 (${esc(p.timezone)})
              </div>
              <p style="margin:0 0 10px;font-size:13.5px;">${esc(p.description)}</p>
              <form class="book-slot-form" data-pid="${esc(p.id)}" style="display:flex;gap:8px;flex-wrap:wrap;align-items:end;">
                <div class="field" style="flex:1;min-width:190px;">
                  <label>Select Date &amp; Time (${esc(Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local')})</label>
                  <input class="input slot-dt" type="datetime-local" required value="${localVal}" />
                </div>
                <div class="field" style="flex:1;min-width:160px;">
                  <label>Topic / Notes</label>
                  <input class="input slot-notes" placeholder="Midterm prep question" />
                </div>
                <button type="submit" class="btn btn-primary btn-sm">Book Slot</button>
              </form>
            </div>
          `).join('')}
        </div>
        ${isStaff ? `
          <form id="new-sch-form" class="form-grid" style="margin-top:16px;padding-top:14px;border-top:1px solid var(--cm-border);">
            <h3 style="margin:0;font-size:15px;">Create New Availability Page</h3>
            <div class="field">
              <label for="sch-title">Availability Title</label>
              <input id="sch-title" class="input" required placeholder="Lab Review Office Hours" />
            </div>
            <div class="field">
              <label for="sch-desc">Session Description</label>
              <input id="sch-desc" class="input" placeholder="1-on-1 architecture feedback" />
            </div>
            <button type="submit" class="btn btn-primary btn-sm" style="justify-self:start;">Publish Booking Link</button>
          </form>
        ` : ''}
      </section>

      <section class="card">
        <h2 style="margin:0 0 12px;font-size:17px;">Confirmed Appointments (${data.myBookings.length})</h2>
        ${data.myBookings.length === 0 ? `<div class="empty-state">No appointments booked yet.</div>` : `
          <div class="list-stack">
            ${data.myBookings.map((b) => `
              <div class="list-row">
                <div>
                  <strong>${esc(b.profile_title)}</strong>
                  <div style="font-size:12.5px;color:var(--cm-text-muted);">${esc(b.booker_name)} · ${esc(formatDateTime(b.slot_start))}</div>
                  ${b.room_code ? `<div style="font-size:12px;">Room Code: <code>${esc(b.room_code)}</code></div>` : ''}
                </div>
                ${b.meeting_id ? `<button type="button" class="btn btn-primary btn-sm" data-open-mtg="${esc(b.meeting_id)}">Open Room</button>` : ''}
              </div>
            `).join('')}
          </div>
        `}
      </section>
    </div>
  `;

  container.querySelectorAll('.book-slot-form').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const pid = form.getAttribute('data-pid');
        const dt = form.querySelector('.slot-dt').value;
        const notes = form.querySelector('.slot-notes').value;
        await apiFetch(`/api/scheduler/profiles/${encodeURIComponent(pid)}/book`, {
          method: 'POST',
          json: { slotStart: new Date(dt).toISOString(), notes },
        });
        showToast('Appointment booked! Meeting room & Calendar event created.');
        renderSchedulerPage(container, ctx);
      } catch (err) { showToast(err.message, 'error'); }
    });
  });

  document.getElementById('new-sch-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiFetch('/api/scheduler/profiles', {
        method: 'POST',
        json: { title: document.getElementById('sch-title').value, description: document.getElementById('sch-desc').value },
      });
      showToast('Booking profile created!');
      renderSchedulerPage(container, ctx);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  container.querySelectorAll('[data-open-mtg]').forEach((b) => b.addEventListener('click', () => navigate(`/app/room/${encodeURIComponent(b.getAttribute('data-open-mtg'))}`)));
}

// 5. VIDEO MANAGEMENT
export async function renderVideosPage(container, ctx) {
  const { user } = ctx;
  const isStaff = user.role === 'instructor' || user.role === 'admin';
  const [chanData, recData, clipsData] = await Promise.all([
    apiFetch('/api/videos/channels'),
    apiFetch('/api/recordings'),
    apiFetch('/api/clips'),
  ]);

  container.innerHTML = `
    <header class="cm-home-top" style="margin-bottom:18px;">
      <div>
        <span class="badge badge-blue">CHANNEL REPOSITORY</span>
        <h1 style="margin:6px 0 2px;">Video Management &amp; Channels</h1>
        <p style="margin:0;color:var(--cm-text-muted);font-size:13.5px;">Organize lecture recordings, seminar replays, and short clips into curated channels.</p>
      </div>
    </header>
    <div class="grid-2" style="align-items:start;">
      <section class="card">
        <h2 style="margin:0 0 12px;font-size:17px;">Video Channels (${chanData.channels.length})</h2>
        <div class="list-stack" style="margin-bottom:16px;">
          ${chanData.channels.map((ch) => {
            const desc = String(ch.description || '').trim().replace(/\.+$/, '');
            const recLabel = `${ch.recording_count} ${Number(ch.recording_count) === 1 ? 'recording' : 'recordings'}`;
            const clipLabel = `${ch.clip_count} ${Number(ch.clip_count) === 1 ? 'clip' : 'clips'}`;
            return `
            <div class="list-row">
              <div>
                <span class="badge badge-blue">${esc(ch.category)}</span>
                <strong style="display:block;margin-top:4px;">${esc(ch.name)}</strong>
                <div style="font-size:12.5px;color:var(--cm-text-muted);">${desc ? `${esc(desc)} · ` : ''}${recLabel} · ${clipLabel}</div>
              </div>
            </div>
          `;
          }).join('')}
        </div>
        ${isStaff ? `
          <form id="new-vc-form" class="form-grid" style="border-top:1px solid var(--cm-border);padding-top:14px;">
            <div class="field">
              <label for="vc-name">Channel Name</label>
              <input id="vc-name" class="input" required placeholder="e.g. CS 302 Seminar Replays" />
            </div>
            <div class="field">
              <label for="vc-desc">Description</label>
              <input id="vc-desc" class="input" placeholder="Optional course or archive overview" />
            </div>
            <button type="submit" class="btn btn-primary btn-sm" style="justify-self:start;">+ Create Channel</button>
          </form>
        ` : ''}
      </section>

      <section class="card">
        <h2 style="margin:0 0 12px;font-size:17px;">Channel Library (${recData.recordings.length + clipsData.clips.length} videos)</h2>
        ${isStaff ? `
          <form id="upload-clip-form" class="form-grid" style="margin-bottom:16px;padding-bottom:14px;border-bottom:1px solid var(--cm-border);">
            <div class="form-row">
              <div class="field">
                <label for="clp-title">Clip / Video Title</label>
                <input id="clp-title" class="input" required placeholder="e.g. Week 4 Algorithm Walkthrough" />
              </div>
              <div class="field">
                <label for="clp-channel">Channel (Optional)</label>
                <select id="clp-channel" class="select">
                  <option value="">General Clips</option>
                  ${chanData.channels.map((ch) => `<option value="${esc(ch.id)}">${esc(ch.name)}</option>`).join('')}
                </select>
              </div>
            </div>
            <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
              <input id="clp-file" type="file" accept="video/*" required style="font-size:12.5px;flex:1;min-width:180px;" />
              <button type="submit" class="btn btn-primary btn-sm">+ Upload Video Clip</button>
            </div>
          </form>
        ` : ''}
        ${recData.recordings.length + clipsData.clips.length === 0 ? `<div class="empty-state">Record a meeting or upload a clip above to populate channels.</div>` : `
          <div class="list-stack">
            ${recData.recordings.filter((r) => r.status === 'ready').map((r) => `
              <div class="list-row">
                <div><span class="badge badge-red">Recording</span> <strong>${esc(r.title)}</strong></div>
                <a class="btn btn-secondary btn-sm" href="/api/recordings/${encodeURIComponent(r.id)}/stream?download=1">Download</a>
              </div>
            `).join('')}
            ${clipsData.clips.map((c) => `
              <div class="list-row" style="flex-direction:column;align-items:stretch;gap:8px;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                  <div><span class="badge badge-blue">${esc(c.channel_name || 'Clip')}</span> <strong>${esc(c.title)}</strong></div>
                  <div style="display:flex;align-items:center;gap:8px;">
                    <span style="font-size:12px;color:var(--cm-text-muted);">${formatBytes(c.size_bytes)}</span>
                    ${isStaff || c.created_by === user.id ? `<button type="button" class="btn btn-ghost btn-sm" style="color:var(--cm-red);padding:2px 6px;" data-del-clip="${esc(c.id)}">Delete</button>` : ''}
                  </div>
                </div>
                <video controls playsinline webkit-playsinline preload="metadata" style="width:100%;max-height:220px;border-radius:10px;background:#0B0B0F;" src="/api/clips/${encodeURIComponent(c.id)}/stream"></video>
              </div>
            `).join('')}
          </div>
        `}
      </section>
    </div>
  `;

  document.getElementById('new-vc-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiFetch('/api/videos/channels', {
        method: 'POST',
        json: { name: document.getElementById('vc-name').value, description: document.getElementById('vc-desc').value },
      });
      showToast('Video channel created!');
      renderVideosPage(container, ctx);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('upload-clip-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const file = document.getElementById('clp-file')?.files?.[0];
    const title = document.getElementById('clp-title')?.value?.trim();
    const channelId = document.getElementById('clp-channel')?.value || '';
    if (!file || !title) return;
    try {
      showToast('Uploading video clip…');
      const qs = new URLSearchParams({ title });
      if (channelId) qs.set('channelId', channelId);
      await apiFetch(`/api/clips?${qs.toString()}`, {
        method: 'POST',
        headers: { 'Content-Type': file.type || 'video/webm' },
        body: file,
      });
      showToast('Video clip uploaded!');
      renderVideosPage(container, ctx);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  container.querySelectorAll('[data-del-clip]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await apiFetch(`/api/clips/${encodeURIComponent(b.getAttribute('data-del-clip'))}`, { method: 'DELETE' });
        showToast('Clip deleted.');
        renderVideosPage(container, ctx);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

// 6. VISITOR MANAGEMENT
export async function renderVisitorsPage(container, ctx) {
  const { user, navigate } = ctx;
  const isStaff = user.role === 'instructor' || user.role === 'admin';
  if (!isStaff) {
    container.innerHTML = `
      <div class="card-soft-red" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
        <div><strong>Access Restricted:</strong> Instructor or Administrator permissions required to view Visitor Management.</div>
        <button type="button" class="btn btn-primary btn-sm" id="vis-back-dash">Return to Home</button>
      </div>`;
    document.getElementById('vis-back-dash')?.addEventListener('click', () => navigate('/app'));
    return;
  }
  const [visData, roomsData] = await Promise.all([apiFetch('/api/visitors'), apiFetch('/api/rooms')]);

  container.innerHTML = `
    <header class="cm-home-top" style="margin-bottom:18px;">
      <div>
        <span class="badge badge-blue">ACCESS &amp; GUEST PASSES</span>
        <h1 style="margin:6px 0 2px;">Visitor Management</h1>
        <p style="margin:0;color:var(--cm-text-muted);font-size:13.5px;">Issue secure visitor passes, track physical and hybrid guest arrivals, and maintain audit check-in logs.</p>
      </div>
    </header>
    <div class="grid-2" style="align-items:start;">
      ${isStaff ? `
        <section class="card">
          <h2 style="margin:0 0 12px;font-size:17px;">Issue Visitor Pass</h2>
          <form id="vis-form" class="form-grid">
            <div class="form-row">
              <div class="field"><label for="v-name">Visitor Name</label><input id="v-name" class="input" required placeholder="Samira Khan" /></div>
              <div class="field"><label for="v-email">Visitor Email</label><input id="v-email" class="input" type="email" required placeholder="samira@partner.org" /></div>
            </div>
            <div class="form-row">
              <div class="field"><label for="v-org">Organization</label><input id="v-org" class="input" placeholder="Partner University" /></div>
              <div class="field">
                <label for="v-room">Destination Room</label>
                <select id="v-room" class="select">
                  <option value="">General Campus</option>
                  ${roomsData.rooms.map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('')}
                </select>
              </div>
            </div>
            <div class="field"><label for="v-purpose">Purpose of Visit</label><input id="v-purpose" class="input" required placeholder="Guest lecture & lab tour" /></div>
            <button type="submit" class="btn btn-primary" style="justify-self:start;">Issue Pass</button>
          </form>
        </section>
      ` : ''}

      <section class="card">
        <h2 style="margin:0 0 12px;font-size:17px;">Visitor Passes (${visData.visitors.length})</h2>
        ${visData.visitors.length === 0 ? `<div class="empty-state">No visitor passes on record.</div>` : `
          <div class="list-stack">
            ${visData.visitors.map((v) => `
              <div class="list-row">
                <div>
                  <div style="display:flex;gap:8px;align-items:center;">
                    <span class="badge ${v.status === 'checked_in' ? 'badge-blue' : v.status === 'revoked' ? 'badge-red' : 'badge-neutral'}">${esc(v.status.replace('_', ' ').toUpperCase())}</span>
                    <code>${esc(v.pass_code)}</code>
                  </div>
                  <strong style="display:block;margin-top:4px;">${esc(v.visitor_name)} ${v.organization ? `(${esc(v.organization)})` : ''}</strong>
                  <div style="font-size:12.5px;color:var(--cm-text-muted);">${esc(v.purpose)} · Host: ${esc(v.host_name)} ${v.space_name ? `· ${esc(v.space_name)}` : ''}</div>
                </div>
                ${isStaff ? `
                  <div style="display:flex;gap:6px;">
                    ${v.status === 'expected' ? `<button type="button" class="btn btn-primary btn-sm" data-v-act="check_in" data-v-id="${esc(v.id)}">Check In</button>` : ''}
                    ${v.status === 'checked_in' ? `<button type="button" class="btn btn-secondary btn-sm" data-v-act="check_out" data-v-id="${esc(v.id)}">Check Out</button>` : ''}
                    ${v.status !== 'revoked' && v.status !== 'checked_out' ? `<button type="button" class="btn btn-ghost btn-sm" style="color:var(--cm-red);" data-v-act="revoke" data-v-id="${esc(v.id)}">Revoke</button>` : ''}
                  </div>
                ` : ''}
              </div>
            `).join('')}
          </div>
        `}
      </section>
    </div>
  `;

  document.getElementById('vis-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiFetch('/api/visitors', {
        method: 'POST',
        json: {
          visitorName: document.getElementById('v-name').value,
          visitorEmail: document.getElementById('v-email').value,
          organization: document.getElementById('v-org').value,
          spaceRoomId: document.getElementById('v-room').value,
          purpose: document.getElementById('v-purpose').value,
        },
      });
      showToast('Visitor pass issued!');
      renderVisitorsPage(container, ctx);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  container.querySelectorAll('[data-v-act]').forEach((b) => b.addEventListener('click', async () => {
    try {
      await apiFetch(`/api/visitors/${encodeURIComponent(b.getAttribute('data-v-id'))}/status`, {
        method: 'POST',
        json: { action: b.getAttribute('data-v-act') },
      });
      showToast('Visitor status updated.');
      renderVisitorsPage(container, ctx);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }));
}
