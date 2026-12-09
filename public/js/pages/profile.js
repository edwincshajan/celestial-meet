import { apiFetch, esc, getTheme, renderThemeToggleBtn, setCsrfToken, showToast, toggleTheme } from '../api.js';
import { renderIcon } from '../components/logo.js';
import { openMobileInstallModal } from '../components/pwaInstall.js';

function getProfileGreetingName(fullName) {
  const parts = String(fullName || 'User').trim().split(/\s+/).filter(Boolean);
  if (parts.length > 1 && /\.$/.test(parts[0])) {
    return `${parts[0]} ${parts[1]}`;
  }
  return parts[0] || 'User';
}

export function renderProfilePage(container, ctx) {
  const { user, navigate, setUser, query } = ctx;
  const firstName = getProfileGreetingName(user.name);
  const initials = (user.name || 'U').split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  const savedLang = localStorage.getItem('cm_pref_lang') || 'English';
  const isStaff = user.role === 'instructor' || user.role === 'admin';
  let settingsExpanded = query?.get('settings') === '1';

  const ALL_WORKSPACE_TOOLS = [
    { path: '/app', label: 'Home Workspace', sub: 'Search, live summary & cards', icon: 'dashboard', tone: 'blue' },
    { path: '/app/meetings', label: 'Meetings & Classes', sub: 'Live video rooms & recordings', icon: 'meetings', tone: 'blue' },
    { path: '/app/chat', label: 'Team Chat', sub: 'WhatsApp-style group & direct chat', icon: 'chat', tone: 'blue' },
    { path: '/app/calendar', label: 'Academic Calendar', sub: 'Classes, exams & schedules', icon: 'calendar', tone: 'black' },
    { path: '/app/exams', label: 'Online Exams', sub: 'Timed tests & instant grades', icon: 'exams', tone: 'red' },
    { path: '/app/attendance', label: 'Attendance Tracker', sub: 'Live check-ins & roll call', icon: 'attendance', tone: 'blue' },
    { path: '/app/library', label: 'Digital Library', sub: 'Books, guides & protected notes', icon: 'library', tone: 'blue' },
    { path: '/app/mail', label: 'Inbox & Mail', sub: 'Course notices & announcements', icon: 'mail', tone: 'black' },
    { path: '/app/scheduler', label: 'Schedule', sub: '1:1 appointments & office hours', icon: 'scheduler', tone: 'blue' },
    { path: '/app/videos', label: 'Video Channels', sub: 'Curated lecture replays', icon: 'videos', tone: 'black' },
    ...(isStaff ? [{ path: '/app/visitors', label: 'Visitor Passes', sub: 'Campus guest pass check-ins', icon: 'visitors', tone: 'black' }] : []),
    ...(user.role === 'admin' ? [{ path: '/app/admin', label: 'Admin Console', sub: 'Users, SSO setup & diagnostics', icon: 'admin', tone: 'red' }] : []),
    { path: '/app/mobile', label: 'Phone App & QR', sub: 'Install on iOS & Android', icon: 'mobile', tone: 'blue' },
  ];

  function openPreferencesModal() {
    document.getElementById('cm-profile-modal')?.remove();
    const backdrop = document.createElement('div');
    backdrop.id = 'cm-profile-modal';
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `
      <div class="modal-card" style="max-width:460px;border-radius:20px;" role="dialog" aria-modal="true" aria-labelledby="prof-modal-title">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
          <h2 id="prof-modal-title" style="margin:0;font-size:19px;">Account &amp; Preferences</h2>
          <button type="button" class="btn btn-ghost btn-sm" id="close-prof-modal" aria-label="Close">✕</button>
        </div>
        <div class="form-grid">
          <div class="field">
            <label>Full Name</label>
            <input class="cm-pill-input" value="${esc(user.name)}" disabled />
          </div>
          <div class="field">
            <label>Email Address</label>
            <input class="cm-pill-input" value="${esc(user.email)}" disabled />
          </div>
          <div class="form-row">
            <div class="field">
              <label>Role</label>
              <input class="cm-pill-input" value="${esc(user.role[0].toUpperCase() + user.role.slice(1))}" disabled />
            </div>
            <div class="field">
              <label>Department</label>
              <input class="cm-pill-input" value="${esc(user.department)}" disabled />
            </div>
          </div>
          <div class="field">
            <label for="prof-lang-select">Preferred Language</label>
            <select id="prof-lang-select" class="select" style="border-radius:999px;padding:10px 16px;">
              ${['English', 'Malayalam', 'Hindi', 'Spanish'].map((lang) => `
                <option value="${lang}" ${savedLang === lang ? 'selected' : ''}>${lang}</option>
              `).join('')}
            </select>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:6px;">
            <button type="button" class="btn btn-secondary cm-pill-btn" id="cancel-prof-modal">Cancel</button>
            <button type="button" class="btn btn-primary cm-pill-btn" id="save-prof-modal">Save Preferences</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);
    const close = () => backdrop.remove();
    backdrop.querySelector('#close-prof-modal').addEventListener('click', close);
    backdrop.querySelector('#cancel-prof-modal').addEventListener('click', close);
    backdrop.addEventListener('click', (ev) => { if (ev.target === backdrop) close(); });
    backdrop.querySelector('#save-prof-modal').addEventListener('click', () => {
      const lang = backdrop.querySelector('#prof-lang-select').value;
      localStorage.setItem('cm_pref_lang', lang);
      close();
      showToast(`Preferences saved (${lang}).`);
      renderProfilePage(container, ctx);
    });
  }

  function draw() {
    const isDark = getTheme() === 'dark';
    const roleLabel = user.role ? user.role[0].toUpperCase() + user.role.slice(1) : 'Member';

    container.innerHTML = `
      <section class="cm-profile-wrap" aria-label="${settingsExpanded ? 'Settings' : 'My Profile'}">
        <div class="cm-profile-topbar">
          <button type="button" class="cm-icon-circle-btn" id="prof-back-btn" aria-label="${settingsExpanded ? 'Back to My Profile' : 'Back to Home'}">
            ${renderIcon('chevronLeft', 18)}
          </button>
          <h1>${settingsExpanded ? 'Settings' : 'My Profile'}</h1>
          <div style="display:flex;align-items:center;gap:8px;">
            ${renderThemeToggleBtn({ extraClass: 'cm-mob-only-btn' })}
            <button type="button" class="cm-icon-circle-btn ${settingsExpanded ? 'active' : ''}" id="prof-settings-btn" style="${settingsExpanded ? 'background:var(--cm-blue);color:#fff;border-color:var(--cm-blue);' : ''}" aria-label="${settingsExpanded ? 'Close Settings' : 'Open Settings'}">
              ${renderIcon('settings', 18)}
            </button>
          </div>
        </div>

        ${settingsExpanded ? `
          <div class="cm-profile-section-lbl">Preferences &amp; Account</div>
          <div class="cm-profile-group" id="prof-settings-drawer" aria-label="Settings and preferences">
            <button type="button" class="cm-profile-row" id="prof-theme-row">
              <span class="cm-profile-row-left">
                <span class="cm-settings-tile-icon">${renderIcon('settings', 17)}</span>
                <span>
                  <strong style="display:block;font-size:14.5px;">Appearance</strong>
                  <span class="cm-profile-row-sub">${isDark ? 'Full Dark Theme active' : 'Light White &amp; Blue active'}</span>
                </span>
              </span>
              <span class="badge badge-blue" style="font-size:11.5px;">${isDark ? 'Dark' : 'Light'}</span>
            </button>

            <button type="button" class="cm-profile-row" id="prof-lang-btn">
              <span class="cm-profile-row-left">
                <span class="cm-settings-tile-icon">${renderIcon('globe', 17)}</span>
                <span>
                  <strong style="display:block;font-size:14.5px;">Account &amp; Language</strong>
                  <span class="cm-profile-row-sub">${esc(savedLang)} · ${esc(roleLabel)} · ${esc(user.department || 'General')}</span>
                </span>
              </span>
              ${renderIcon('chevronRight', 18)}
            </button>

            <button type="button" class="cm-profile-row" id="prof-favorites-btn">
              <span class="cm-profile-row-left">
                <span class="cm-settings-tile-icon red">${renderIcon('heart', 17)}</span>
                <span>
                  <strong style="display:block;font-size:14.5px;">Favorites</strong>
                  <span class="cm-profile-row-sub">Bookmarked library guides &amp; notes</span>
                </span>
              </span>
              ${renderIcon('chevronRight', 18)}
            </button>

            <button type="button" class="cm-profile-row" id="prof-downloads-btn">
              <span class="cm-profile-row-left">
                <span class="cm-settings-tile-icon">${renderIcon('download', 17)}</span>
                <span>
                  <strong style="display:block;font-size:14.5px;">Downloads &amp; Mobile App</strong>
                  <span class="cm-profile-row-sub">Install iOS, Android &amp; QR quick access</span>
                </span>
              </span>
              ${renderIcon('chevronRight', 18)}
            </button>

            <button type="button" class="cm-profile-row" id="prof-clear-cache-btn">
              <span class="cm-profile-row-left">
                <span class="cm-settings-tile-icon black">${renderIcon('trash', 17)}</span>
                <span>
                  <strong style="display:block;font-size:14.5px;">Clear Cache</strong>
                  <span class="cm-profile-row-sub">Refresh offline storage &amp; app assets</span>
                </span>
              </span>
              ${renderIcon('chevronRight', 18)}
            </button>
          </div>

          <div class="cm-profile-section-lbl" style="margin-top:16px;">All Application Tools</div>
          <div class="cm-settings-drawer" style="margin-top:0;">
            <div class="cm-settings-grid">
              ${ALL_WORKSPACE_TOOLS.map((item) => `
                <button type="button" class="cm-settings-tile" data-prof-nav="${esc(item.path)}">
                  <span class="cm-settings-tile-icon ${esc(item.tone)}">${renderIcon(item.icon, 17)}</span>
                  <span style="min-width:0;">
                    <strong style="display:block;font-size:13.5px;color:var(--cm-black);">${esc(item.label)}</strong>
                    <span style="display:block;font-size:11.5px;color:var(--cm-text-muted);">${esc(item.sub)}</span>
                  </span>
                </button>
              `).join('')}
            </div>
          </div>
        ` : `
          <div class="cm-profile-hero">
            <div class="cm-profile-av-box">
              <div class="cm-profile-av" style="background:${esc(user.avatar_color || '#155EEF')};">${esc(initials)}</div>
              <span class="cm-profile-cam" aria-hidden="true">${renderIcon('camera', 13)}</span>
            </div>
            <div style="min-width:0;flex:1;">
              <h2 style="margin:0 0 2px;font-size:21px;font-weight:800;color:var(--cm-black);">Hi, ${esc(firstName)}</h2>
              <div style="font-size:13px;color:var(--cm-text-muted);margin-bottom:4px;overflow:hidden;text-overflow:ellipsis;">${esc(user.email)}</div>
              <div style="font-size:12px;color:var(--cm-blue);font-weight:600;margin-bottom:10px;">${esc(roleLabel)} · ${esc(user.department || 'Academic Workspace')}</div>
              <button type="button" class="btn btn-primary btn-sm cm-pill-btn" id="prof-edit-btn">Edit Profile</button>
            </div>
          </div>

          <div class="cm-profile-group">
            <button type="button" class="cm-profile-row" id="prof-settings-toggle">
              <span class="cm-profile-row-left">
                <span class="cm-settings-tile-icon">${renderIcon('settings', 18)}</span>
                <span>
                  <strong style="display:block;font-size:15px;">Settings</strong>
                  <span class="cm-profile-row-sub">Preferences, theme, favorites &amp; all app tools</span>
                </span>
              </span>
              ${renderIcon('chevronRight', 18)}
            </button>

            <button type="button" class="cm-profile-row danger" id="prof-logout-btn">
              <span class="cm-profile-row-left">
                <span class="cm-settings-tile-icon red">${renderIcon('logout', 18)}</span>
                <span><strong>Log Out</strong></span>
              </span>
              ${renderIcon('chevronRight', 18)}
            </button>
          </div>

          <div class="cm-profile-ver">Celestial Meet · Version 1.2</div>
        `}
      </section>
    `;

    document.getElementById('prof-back-btn')?.addEventListener('click', () => {
      if (settingsExpanded) {
        settingsExpanded = false;
        draw();
      } else {
        navigate('/app');
      }
    });
    const toggleSettings = () => {
      settingsExpanded = !settingsExpanded;
      draw();
    };
    document.getElementById('prof-settings-btn')?.addEventListener('click', toggleSettings);
    document.getElementById('prof-settings-toggle')?.addEventListener('click', toggleSettings);
    document.getElementById('prof-theme-row')?.addEventListener('click', () => {
      toggleTheme();
      draw();
    });
    document.getElementById('prof-edit-btn')?.addEventListener('click', openPreferencesModal);
    document.getElementById('prof-lang-btn')?.addEventListener('click', openPreferencesModal);
    document.getElementById('prof-favorites-btn')?.addEventListener('click', () => navigate('/app/library?bookmarked=1'));
    document.getElementById('prof-downloads-btn')?.addEventListener('click', openMobileInstallModal);

    container.querySelectorAll('[data-prof-nav]').forEach((btn) => {
      btn.addEventListener('click', () => navigate(btn.getAttribute('data-prof-nav')));
    });

    document.getElementById('prof-clear-cache-btn')?.addEventListener('click', async () => {
      try {
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map((k) => caches.delete(k)));
        }
        showToast('App cache cleared cleanly.');
      } catch {
        showToast('App cache refreshed.');
      }
    });

    document.getElementById('prof-logout-btn')?.addEventListener('click', async () => {
      try {
        await apiFetch('/api/auth/logout', { method: 'POST', json: {} });
      } catch { /* ignore */ } finally {
        setCsrfToken(null);
        setUser(null);
        showToast('Signed out.');
        navigate('/');
      }
    });
  }

  draw();
}
