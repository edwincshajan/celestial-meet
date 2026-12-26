import { apiFetch, esc, initAppSecurityAndViewport, initThemeSystem, playZoomChime, renderThemeToggleBtn, setCsrfToken, showToast, startZoomRingtone, stopZoomRingtone } from './api.js';
import { renderIcon, renderLogo } from './components/logo.js';
import { getPwaStatus, initPwaRuntime, openMobileInstallModal, renderMobileAppPage } from './components/pwaInstall.js';
import { renderAdminPage } from './pages/admin.js';
import { renderAttendancePage } from './pages/attendance.js';
import { renderAuthPage, renderGuestInvitePage } from './pages/auth.js';
import { renderCalendarPage } from './pages/calendar.js';
import { renderDashboardPage } from './pages/dashboard.js';
import { renderExamsPage } from './pages/exams.js';
import { renderExamWorkspacePage } from './pages/examWorkspace.js';
import { renderLandingPage } from './pages/landing.js';
import { renderLibraryPage } from './pages/library.js';
import { renderMeetingRoomPage } from './pages/meetingRoom.js';
import { renderMeetingsPage } from './pages/meetings.js';
import { renderProfilePage } from './pages/profile.js';
import {
  renderCommHubPage,
  renderVideosPage,
  renderVisitorsPage,
} from './pages/suitePages.js';

const bootstrapEl = document.getElementById('cm-bootstrap');
const bootstrap = bootstrapEl ? JSON.parse(bootstrapEl.textContent) : { authenticated: false, user: null, csrfToken: null };
setCsrfToken(bootstrap.csrfToken);

let currentUser = bootstrap.user || null;
const root = document.getElementById('app-root');

let userCallSocket = null;
let userCallSocketUserId = null;
let userCallReconnectTimer = null;
let activeIncomingCallId = null;

function dismissIncomingCallModal() {
  stopZoomRingtone();
  activeIncomingCallId = null;
  document.getElementById('cm-incoming-call-modal')?.remove();
}

function formatZoomId(code) {
  const clean = String(code || '').replace(/[^A-Za-z0-9]/g, '');
  if (/^\d{9,11}$/.test(clean)) {
    return `${clean.slice(0, 3)} ${clean.slice(3, 6)} ${clean.slice(6)}`;
  }
  return String(code || '—');
}

function showIncomingCallModal(msg) {
  if (!currentUser || !msg?.meetingId) return;
  if (window.location.pathname === `/app/room/${msg.meetingId}`) return;
  dismissIncomingCallModal();
  activeIncomingCallId = msg.meetingId;
  startZoomRingtone();

  const wrap = document.createElement('div');
  wrap.id = 'cm-incoming-call-modal';
  wrap.className = 'cm-incoming-call-overlay';
  const callerInitials = String(msg.callerName || 'Host').split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  const isAudioOnly = msg.callMode === 'audio';
  wrap.innerHTML = `
    <div class="cm-incoming-call-card" role="dialog" aria-modal="true" aria-label="Incoming Celestial Meet Call">
      <div class="cm-call-pulse-ring" style="background:${esc(msg.callerAvatarColor || '#155EEF')};">${esc(callerInitials)}</div>
      <div style="text-align:center;margin-top:12px;">
        <span class="badge ${isAudioOnly ? 'badge-blue' : 'badge-red'}">${isAudioOnly ? 'INCOMING AUDIO CALL' : 'INCOMING VIDEO CALL'}</span>
        <h2 style="margin:10px 0 4px;font-size:20px;">${esc(msg.callerName || 'Celestial Meet Host')}</h2>
        <div style="font-size:13px;color:var(--cm-text-muted);">${esc(msg.title || 'Instant Meeting Call')}</div>
        <div style="margin-top:10px;display:inline-flex;gap:8px;flex-wrap:wrap;justify-content:center;font-size:12px;color:var(--cm-text-soft);">
          <span class="badge badge-slate">ID: ${esc(formatZoomId(msg.roomCode))}</span>
          ${msg.passcode ? `<span class="badge badge-slate">Passcode: ${esc(msg.passcode)}</span>` : ''}
        </div>
      </div>
      <div class="cm-incoming-call-actions">
        <button type="button" class="btn btn-danger" id="cm-call-decline">Cut / Decline</button>
        <button type="button" class="btn btn-secondary" id="cm-call-accept-audio">Accept Audio</button>
        <button type="button" class="btn btn-primary" id="cm-call-accept-video">Accept Video</button>
      </div>
    </div>
  `;
  document.body.appendChild(wrap);

  const autoDismissTimer = setTimeout(() => {
    dismissIncomingCallModal();
  }, 40000);

  const respond = async (status, mode) => {
    clearTimeout(autoDismissTimer);
    dismissIncomingCallModal();
    try {
      await apiFetch(`/api/meetings/${encodeURIComponent(msg.meetingId)}/call-response`, {
        method: 'POST',
        json: { status, callerUserId: msg.callerUserId || '' },
      });
    } catch { /* ignore */ }
    if (status === 'accepted') {
      playZoomChime('attend');
      if (msg.passcode) {
        try { sessionStorage.setItem(`cm_room_passcode_${msg.meetingId}`, msg.passcode); } catch { /* ignore */ }
      }
      try {
        sessionStorage.setItem(`cm_auto_av_${msg.meetingId}`, JSON.stringify({
          audio: true,
          video: mode === 'video',
          skipMuteOnEntry: true,
        }));
      } catch { /* ignore */ }
      navigate(`/app/room/${encodeURIComponent(msg.meetingId)}`);
    }
  };

  document.getElementById('cm-call-decline')?.addEventListener('click', () => respond('declined', 'audio'));
  document.getElementById('cm-call-accept-audio')?.addEventListener('click', () => respond('accepted', 'audio'));
  document.getElementById('cm-call-accept-video')?.addEventListener('click', () => respond('accepted', 'video'));
}

function syncUserCallSocket() {
  if (!currentUser?.id) {
    if (userCallReconnectTimer) { clearTimeout(userCallReconnectTimer); userCallReconnectTimer = null; }
    if (userCallSocket) { try { userCallSocket.close(); } catch { /* ignore */ } userCallSocket = null; }
    userCallSocketUserId = null;
    dismissIncomingCallModal();
    return;
  }
  if (userCallSocket && userCallSocketUserId === currentUser.id && (userCallSocket.readyState === WebSocket.OPEN || userCallSocket.readyState === WebSocket.CONNECTING)) {
    return;
  }
  if (userCallSocket) { try { userCallSocket.close(); } catch { /* ignore */ } userCallSocket = null; }
  userCallSocketUserId = currentUser.id;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${window.location.host}/ws/suite?topic=${encodeURIComponent(`user:${currentUser.id}`)}`);
  userCallSocket = ws;

  ws.addEventListener('message', (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'incoming_call') {
        showIncomingCallModal(msg);
      } else if (msg.type === 'call_cancelled') {
        if (activeIncomingCallId && msg.meetingId === activeIncomingCallId) {
          dismissIncomingCallModal();
          showToast(`${msg.callerName || 'Caller'} ended the call.`);
        }
      } else if (msg.type === 'call_response' && msg.userId !== currentUser?.id) {
        const label = msg.status === 'accepted' ? 'accepted your call and is joining...' : msg.status === 'declined' ? 'declined the call.' : 'is busy right now.';
        showToast(`${msg.userName || 'Participant'} ${label}`, msg.status === 'declined' ? 'error' : 'info');
      }
    } catch { /* ignore */ }
  });

  ws.addEventListener('close', () => {
    if (userCallSocket === ws) userCallSocket = null;
    if (currentUser?.id && !userCallReconnectTimer) {
      userCallReconnectTimer = setTimeout(() => {
        userCallReconnectTimer = null;
        syncUserCallSocket();
      }, 3500);
    }
  });
}

const PRIMARY_NAV = [
  { path: '/app', label: 'Home', icon: 'dashboard' },
  { path: '/app/meetings', label: 'Meetings', icon: 'meetings' },
  { path: '/app/chat', label: 'Chat & Mail', icon: 'chat' },
  { path: '/app/calendar', label: 'Calendar', icon: 'calendar' },
  { path: '/app/exams', label: 'Exams', icon: 'exams' },
  { path: '/app/attendance', label: 'Attendance', icon: 'attendance' },
  { path: '/app/library', label: 'Library', icon: 'library' },
];

const MORE_NAV = [
  { path: '/app/videos', label: 'Videos', icon: 'videos' },
  { path: '/app/visitors', label: 'Visitors', icon: 'visitors', roles: ['instructor', 'admin'] },
  { path: '/app/profile', label: 'My Profile', icon: 'user' },
  { path: '/app/mobile', label: 'Phone App', icon: 'mobile' },
];

let moreToolsExpanded = false;

function navigate(targetPath) {
  if (window.location.pathname + window.location.search !== targetPath) {
    window.history.pushState({}, '', targetPath);
  }
  renderRoute();
}

function renderAvatarContent(u) {
  const initials = String(u?.name || 'U').split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  return u?.avatar_url
    ? `<img class="cm-av-img" src="${esc(u.avatar_url)}" alt="${esc(u.name || 'User')}" />`
    : esc(initials);
}

function setUser(u) {
  currentUser = u;
  syncUserCallSocket();
  document.querySelectorAll('.topbar-avatar').forEach((el) => {
    if (!u) return;
    el.style.background = u.avatar_color || '#155EEF';
    el.innerHTML = renderAvatarContent(u);
  });
}

function renderAuthenticatedShell(pathname, query) {
  const visibleMore = MORE_NAV.filter((item) => !item.roles || item.roles.includes(currentUser.role));
  const onMoreRoute = visibleMore.some((item) => pathname.startsWith(item.path));
  const showMore = moreToolsExpanded || onMoreRoute;
  const isMobileNativeRoute = (
    pathname === '/app' ||
    pathname === '/app/' ||
    pathname.startsWith('/app/meetings') ||
    pathname.startsWith('/app/library') ||
    pathname.startsWith('/app/chat') ||
    pathname.startsWith('/app/mail') ||
    pathname.startsWith('/app/profile')
  );
  const isChatFull = pathname.startsWith('/app/chat') || pathname.startsWith('/app/mail');
  const isBookmarkedView = pathname.startsWith('/app/library') && query?.get('bookmarked') === '1';

  const renderNavBtn = (item) => {
    const active = item.path === '/app'
      ? (pathname === '/app' || pathname === '/app/')
      : item.path === '/app/chat'
        ? (pathname.startsWith('/app/chat') || pathname.startsWith('/app/mail'))
        : (pathname === item.path || pathname.startsWith(item.path + '/'));
    return `
      <button type="button" class="nav-item ${active ? 'active' : ''}" data-sb-nav="${esc(item.path)}">
        ${renderIcon(item.icon, 17)}
        <span>${esc(item.label)}</span>
      </button>
    `;
  };

  root.innerHTML = `
    <div id="offline-strip" class="offline-banner" style="display:${navigator.onLine ? 'none' : 'block'};">
      You are offline. Changes will pause until your connection returns.
    </div>
    <div id="sidebar-backdrop" class="sidebar-backdrop"></div>
    <div class="app-shell" data-mobile-native="${isMobileNativeRoute ? '1' : '0'}" data-chat-full="${isChatFull ? '1' : '0'}">
      <aside class="sidebar" id="app-sidebar" aria-label="Workspace navigation">
        <div class="sidebar-brand">
          <a href="/" id="sb-home-link" style="text-decoration:none;">${renderLogo({ darkBg: false })}</a>
          <button type="button" class="mobile-menu-btn" id="sb-close-btn" aria-label="Close navigation">✕</button>
        </div>
        <nav>
          <div class="sidebar-group-label">Workspace</div>
          ${PRIMARY_NAV.map(renderNavBtn).join('')}

          <button type="button" class="sb-more-toggle" id="sb-more-toggle" aria-expanded="${showMore ? 'true' : 'false'}">
            <span>More Tools</span>
            <span>${showMore ? '▴' : '▾'}</span>
          </button>
          <div id="sb-more-list" style="display:${showMore ? 'flex' : 'none'};flex-direction:column;gap:4px;">
            ${visibleMore.map(renderNavBtn).join('')}
          </div>

          ${currentUser.role === 'admin' ? `
            <div class="sidebar-group-label" style="margin-top:16px;">Admin</div>
            ${renderNavBtn({ path: '/app/admin', label: 'Admin Console', icon: 'admin' })}
          ` : ''}
        </nav>
        <div class="sidebar-footer">
          <div style="padding:6px 10px;">
            <strong style="display:block;font-size:13px;color:var(--cm-text);">${esc(currentUser.name)}</strong>
            <span style="font-size:11px;color:var(--cm-text-muted);">${esc(currentUser.role[0].toUpperCase() + currentUser.role.slice(1))} · ${esc(currentUser.department)}</span>
          </div>
          <button type="button" class="nav-item" id="sb-logout-btn" style="color:var(--cm-red);">Sign Out</button>
        </div>
      </aside>

      <div class="app-main-col">
        <header class="topbar">
          <div class="topbar-left">
            <button type="button" class="mobile-menu-btn" id="sb-open-btn" aria-label="Open workspace navigation">☰ Menu</button>
            <span class="topbar-title"><span class="topbar-brand-prefix">Celestial Meet · </span><strong>${esc(currentUser.role[0].toUpperCase() + currentUser.role.slice(1))}</strong></span>
          </div>
          <div class="topbar-right">
            ${getPwaStatus().isStandalone ? '' : `<button type="button" class="btn btn-secondary btn-sm tb-install-pill" id="tb-install-btn">Get App</button>`}
            <button type="button" class="topbar-user-pill" id="tb-profile-btn" aria-label="Open My Profile" title="My Profile">
              <span class="topbar-avatar" style="background:${esc(currentUser.avatar_color || '#155EEF')};overflow:hidden;">${renderAvatarContent(currentUser)}</span>
            </button>
            ${renderThemeToggleBtn()}
          </div>
        </header>
        <main id="main-content" class="main-content"></main>
        <nav id="mobile-bottom-nav" class="mobile-bottom-nav" aria-label="Mobile quick tabs">
          ${[
            { id: 'home', path: '/app', label: 'Home', icon: 'dashboard', active: pathname === '/app' || pathname === '/app/' },
            { id: 'classes', path: '/app/meetings', label: 'Classes', icon: 'meetings', active: pathname.startsWith('/app/meetings') },
            { id: 'library', path: '/app/library', label: 'Library', icon: 'library', active: pathname.startsWith('/app/library') },
            { id: 'comm', path: '/app/chat', label: 'Chat & Mail', icon: 'chat', active: pathname.startsWith('/app/chat') || pathname.startsWith('/app/mail') },
            { id: 'profile', path: '/app/profile', label: 'Profile', icon: 'user', active: pathname.startsWith('/app/profile') },
          ].map((tab) => `
            <button type="button" class="mob-tab-btn ${tab.active ? 'active' : ''}" data-mob-nav="${esc(tab.path)}">
              ${renderIcon(tab.icon, 20)}
              <span>${esc(tab.label)}</span>
            </button>
          `).join('')}
        </nav>
      </div>
    </div>
  `;

  const sidebar = document.getElementById('app-sidebar');
  const sbBackdrop = document.getElementById('sidebar-backdrop');
  const closeSidebar = () => { sidebar.classList.remove('open'); sbBackdrop.classList.remove('open'); };
  const openSidebar = () => { sidebar.classList.add('open'); sbBackdrop.classList.add('open'); };
  document.getElementById('sb-open-btn')?.addEventListener('click', openSidebar);
  document.getElementById('tb-mobile-back')?.addEventListener('click', () => navigate('/app/profile'));
  document.getElementById('mob-tab-more')?.addEventListener('click', openSidebar);
  window.addEventListener('cm-open-drawer', openSidebar);
  document.getElementById('sb-close-btn')?.addEventListener('click', closeSidebar);
  sbBackdrop?.addEventListener('click', closeSidebar);
  document.getElementById('sb-home-link')?.addEventListener('click', (e) => { e.preventDefault(); navigate('/'); });
  document.getElementById('tb-landing-btn')?.addEventListener('click', () => navigate('/'));
  document.getElementById('tb-install-btn')?.addEventListener('click', openMobileInstallModal);
  document.getElementById('tb-profile-btn')?.addEventListener('click', () => navigate('/app/profile'));
  document.getElementById('sb-more-toggle')?.addEventListener('click', () => {
    moreToolsExpanded = !moreToolsExpanded;
    const list = document.getElementById('sb-more-list');
    const toggle = document.getElementById('sb-more-toggle');
    if (list) list.style.display = moreToolsExpanded ? 'flex' : 'none';
    if (toggle) {
      toggle.setAttribute('aria-expanded', moreToolsExpanded ? 'true' : 'false');
      const arrow = toggle.querySelector('span:last-child');
      if (arrow) arrow.textContent = moreToolsExpanded ? '▴' : '▾';
    }
  });
  root.querySelectorAll('[data-mob-nav]').forEach((b) => {
    b.addEventListener('click', () => { closeSidebar(); navigate(b.getAttribute('data-mob-nav')); });
  });

  document.getElementById('sb-logout-btn')?.addEventListener('click', async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST', json: {} });
    } catch { /* session may already be expired */ } finally {
      setCsrfToken(null);
      setUser(null);
      showToast('Signed out.');
      navigate('/');
    }
  });

  root.querySelectorAll('[data-sb-nav]').forEach((b) => {
    b.addEventListener('click', () => {
      closeSidebar();
      navigate(b.getAttribute('data-sb-nav'));
    });
  });

  return document.getElementById('main-content');
}

let activeNavSeq = 0;

async function renderRoute() {
  const navSeq = ++activeNavSeq;
  if (typeof window.__cmRoomCleanup === 'function') {
    try { window.__cmRoomCleanup(); } catch { /* ignore */ }
    window.__cmRoomCleanup = null;
  }
  if (typeof window.__cmPageUnmount === 'function') {
    try { window.__cmPageUnmount(); } catch { /* ignore */ }
    window.__cmPageUnmount = null;
  }
  document.getElementById('full-preview-modal')?.remove();
  document.querySelectorAll('.modal-backdrop').forEach((el) => el.remove());
  const url = new URL(window.location.href);
  const pathname = url.pathname;
  const query = url.searchParams;
  const ctx = { user: currentUser, navigate, setUser, query };

  try {
    if (pathname === '/' || pathname === '') {
      renderLandingPage(root, ctx);
      return;
    }

    if (pathname === '/signin') {
      renderAuthPage(root, ctx, 'signin');
      return;
    }

    if (pathname === '/admin-login') {
      renderAuthPage(root, ctx, 'admin');
      return;
    }

    if (pathname === '/register') {
      renderAuthPage(root, ctx, 'register');
      return;
    }

    const joinMatch = pathname.match(/^\/join\/([^/]+)$/);
    if (joinMatch) {
      await renderGuestInvitePage(root, ctx, decodeURIComponent(joinMatch[1]));
      return;
    }

    const guestRoomMatch = pathname.match(/^\/room\/([^/]+)$/);
    if (guestRoomMatch) {
      root.innerHTML = `<main id="main-content" class="zoom-room-root"></main>`;
      await renderMeetingRoomPage(document.getElementById('main-content'), ctx, decodeURIComponent(guestRoomMatch[1]));
      return;
    }

    if (pathname.startsWith('/app')) {
      if (!currentUser) {
        navigate(`/signin?next=${encodeURIComponent(pathname + url.search)}`);
        return;
      }

      // Exam workspace runs in clean distraction-free layout without sidebar
      const examTakeMatch = pathname.match(/^\/app\/exam-take\/([^/]+)$/);
      if (examTakeMatch) {
        root.innerHTML = `<main id="main-content"></main>`;
        await renderExamWorkspacePage(document.getElementById('main-content'), ctx, decodeURIComponent(examTakeMatch[1]));
        return;
      }

      // Meeting room runs in full-viewport Zoom-style layout without sidebar
      const appRoomMatch = pathname.match(/^\/app\/room\/([^/]+)$/);
      if (appRoomMatch) {
        root.innerHTML = `<main id="main-content" class="zoom-room-root"></main>`;
        await renderMeetingRoomPage(document.getElementById('main-content'), ctx, decodeURIComponent(appRoomMatch[1]));
        return;
      }

      const main = renderAuthenticatedShell(pathname, query);

      if (pathname === '/app' || pathname === '/app/') { await renderDashboardPage(main, ctx); return; }
      if (pathname === '/app/meetings') { await renderMeetingsPage(main, ctx); return; }
      if (pathname === '/app/exams') { await renderExamsPage(main, ctx); return; }
      if (pathname === '/app/attendance') { await renderAttendancePage(main, ctx); return; }
      if (pathname === '/app/calendar') { await renderCalendarPage(main, ctx); return; }
      if (pathname === '/app/library') { await renderLibraryPage(main, ctx); return; }
      if (pathname === '/app/chat') { await renderCommHubPage(main, { ...ctx, initialTab: query?.get('tab') === 'mail' ? 'mail' : 'chat' }); return; }
      if (pathname === '/app/mail') { await renderCommHubPage(main, { ...ctx, initialTab: 'mail' }); return; }
      if (pathname === '/app/scheduler') { navigate('/app/calendar'); return; }
      if (pathname === '/app/whiteboard') { navigate('/app/meetings'); return; }
      if (pathname === '/app/videos') { await renderVideosPage(main, ctx); return; }
      if (pathname === '/app/mobile') { renderMobileAppPage(main, ctx); return; }
      if (pathname === '/app/profile') { renderProfilePage(main, ctx); return; }
      if (pathname === '/app/visitors') { await renderVisitorsPage(main, ctx); return; }
      if (pathname === '/app/admin') { await renderAdminPage(main, ctx); return; }

      main.innerHTML = `<div class="card"><h2>Page Not Found</h2><button class="btn btn-primary" id="nf-dash">Go to Dashboard</button></div>`;
      document.getElementById('nf-dash')?.addEventListener('click', () => navigate('/app'));
      return;
    }

    root.innerHTML = `
      <header class="landing-header">
        <div class="landing-header-inner">
          <a href="/" id="nf-pub-logo" style="text-decoration:none;">${renderLogo({ darkBg: false })}</a>
        </div>
      </header>
      <main id="main-content" style="max-width:560px;margin:64px auto;padding:0 20px;">
        <section class="card" style="padding:32px;text-align:center;border-top:3px solid var(--cm-red);">
          <span class="badge badge-red">404 · PAGE NOT FOUND</span>
          <h1 style="margin:12px 0 8px;font-size:24px;">This page could not be found</h1>
          <p style="margin:0 0 20px;color:var(--cm-text-muted);font-size:14px;">The link you followed may have moved or is no longer available.</p>
          <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
            <button type="button" class="btn btn-primary" id="nf-pub-home">Return to Home</button>
            <button type="button" class="btn btn-secondary" id="nf-pub-auth">${currentUser ? 'Open Workspace' : 'Sign In'}</button>
          </div>
        </section>
      </main>
    `;
    document.getElementById('nf-pub-logo')?.addEventListener('click', (e) => { e.preventDefault(); navigate('/'); });
    document.getElementById('nf-pub-home')?.addEventListener('click', () => navigate('/'));
    document.getElementById('nf-pub-auth')?.addEventListener('click', () => navigate(currentUser ? '/app' : '/signin'));
  } catch (err) {
    if (err?.name === 'AbortError' || navSeq !== activeNavSeq) return;
    console.error(err);
    root.innerHTML = `
      <main id="main-content" style="max-width:540px;margin:60px auto;padding:0 20px;">
        <div class="card-soft-red">
          <h1 style="margin:0 0 8px;font-size:20px;">Unable to load view</h1>
          <p style="margin:0 0 14px;">${esc(err?.message || 'A network interruption occurred while loading this page.')}</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn-primary" id="fatal-retry">Retry</button>
            <button type="button" class="btn btn-secondary" id="fatal-home">Return Home</button>
          </div>
        </div>
      </main>
    `;
    document.getElementById('fatal-retry')?.addEventListener('click', () => renderRoute());
    document.getElementById('fatal-home')?.addEventListener('click', () => navigate('/'));
  }
}

window.addEventListener('popstate', renderRoute);
window.addEventListener('online', () => { const s = document.getElementById('offline-strip'); if (s) s.style.display = 'none'; });
window.addEventListener('offline', () => { const s = document.getElementById('offline-strip'); if (s) s.style.display = 'block'; });

initThemeSystem();
initAppSecurityAndViewport();
initPwaRuntime();
syncUserCallSocket();
renderRoute();
