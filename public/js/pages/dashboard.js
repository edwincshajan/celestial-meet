import { apiFetch, esc, formatDateTime, showToast } from '../api.js';
import { renderIcon } from '../components/logo.js';
import { openMobileInstallModal } from '../components/pwaInstall.js';

function humanizeType(s) {
  return String(s || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function getGreeting() {
  const hr = new Date().getHours();
  if (hr < 12) return 'Good morning';
  if (hr < 17) return 'Good afternoon';
  return 'Good evening';
}

function getGreetingName(fullName) {
  const parts = String(fullName || 'User').trim().split(/\s+/).filter(Boolean);
  if (parts.length > 1 && /\.$/.test(parts[0])) {
    return `${parts[0]} ${parts[1]}`;
  }
  return parts[0] || 'User';
}

export async function renderDashboardPage(container, ctx) {
  const { user, navigate } = ctx;
  container.innerHTML = `<div class="card"><div class="boot-spinner"></div><p>Loading workspace…</p></div>`;

  const data = await apiFetch('/api/dashboard');
  const isStaff = user.role === 'instructor' || user.role === 'admin';
  const greetingName = getGreetingName(user.name);
  const initials = (user.name || 'U').split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  const liveCount = data.liveMeetings.filter((m) => m.status === 'live').length;
  const spotlight = data.liveMeetings[0] || null;
  const roleLabel = user.role ? user.role[0].toUpperCase() + user.role.slice(1) : 'Member';
  const todayLabel = new Date().toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });

  let searchQuery = '';
  let activeFilter = 'all'; // 'all' | 'meetings' | 'exams' | 'calendar' | 'library'

  const matchesSearch = (text) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return String(text || '').toLowerCase().includes(q);
  };

  function draw() {
    const filteredMeetings = data.liveMeetings.filter((m) =>
      matchesSearch(`${m.title} ${m.room_code} ${m.host_name}`),
    );
    const filteredExams = data.publishedExams.filter((ex) =>
      matchesSearch(`${ex.title} ${ex.exam_code}`),
    );
    const filteredEvents = data.upcomingEvents.filter((ev) =>
      matchesSearch(`${ev.title} ${ev.location} ${ev.event_type}`),
    );
    const filteredBookmarks = data.bookmarks.filter((b) =>
      matchesSearch(`${b.title} ${b.subject} ${b.category}`),
    );

    const quickSpaces = [
      {
        title: isStaff ? 'Start New Meeting' : 'Live Classrooms',
        sub: `${data.liveMeetings.length} active · ${liveCount} live now`,
        icon: 'meetings',
        tone: 'tone-blue',
        badge: liveCount > 0 ? `${liveCount} LIVE` : 'ROOMS',
        badgeCls: liveCount > 0 ? 'badge-red' : 'badge-neutral',
        action: isStaff ? 'new-meeting' : 'route:/app/meetings',
      },
      {
        title: 'Team Chat',
        sub: 'Channels & direct messages',
        icon: 'chat',
        tone: 'tone-black',
        badge: 'CHAT',
        badgeCls: 'badge-blue',
        action: 'route:/app/chat',
      },
      {
        title: 'Online Exams',
        sub: `${data.publishedExams.length} open assessments`,
        icon: 'exams',
        tone: 'tone-red',
        badge: 'EXAMS',
        badgeCls: 'badge-red',
        action: 'route:/app/exams',
      },
      {
        title: 'Digital Library',
        sub: `${data.bookmarks.length} saved notes & guides`,
        icon: 'library',
        tone: 'tone-soft',
        badge: 'NOTES',
        badgeCls: 'badge-blue',
        action: 'route:/app/library',
      },
    ].filter((card) => matchesSearch(`${card.title} ${card.sub}`));

    const showSection = (key) => activeFilter === 'all' || activeFilter === key;

    container.innerHTML = `
      <header class="cm-home-top" aria-label="Workspace Home Header">
        <div class="cm-home-user">
          <button type="button" class="cm-home-avatar" id="dash-avatar-profile" style="background:${esc(user.avatar_color || '#155EEF')};" title="Open My Profile">
            ${esc(initials)}
          </button>
          <div class="cm-home-greet">
            <h1>${esc(getGreeting())}, ${esc(greetingName)}</h1>
            <p>${esc(roleLabel)}${user.department ? ` · ${esc(user.department)}` : ''} · ${esc(todayLabel)}</p>
          </div>
        </div>
        <div class="cm-home-actions">
          <button type="button" class="btn btn-secondary btn-sm cm-pill-btn" style="padding:7px 14px;" id="dash-share-btn">
            Share Link
          </button>
          ${user.role === 'admin' ? `
            <button type="button" class="btn btn-dark btn-sm cm-pill-btn" style="padding:7px 14px;" id="dash-admin-diag">Admin</button>
          ` : ''}
          <button type="button" class="cm-icon-circle-btn" data-goto="/app/mail" aria-label="Notifications and Inbox" title="Inbox (${data.unreadMailCount} unread)">
            ${renderIcon('bell', 18)}
            ${data.unreadMailCount > 0 ? `<span class="cm-notif-dot"></span>` : ''}
          </button>
        </div>
      </header>

      <section class="cm-home-hero" aria-label="Workspace Command Overview">
        <div class="cm-home-hero-left">
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
              <span class="badge ${liveCount > 0 ? 'badge-red' : 'badge-blue'}" style="font-size:10.5px;">
                ${liveCount > 0 ? `<span class="pulse-dot"></span> ${liveCount} LIVE NOW` : 'WORKSPACE READY'}
              </span>
              <span style="font-size:11.5px;font-weight:600;color:#86EFAC;">Auto-Attendance Active</span>
            </div>
            <h2 style="margin:0;font-size:20px;font-weight:700;letter-spacing:-0.02em;color:#FFFFFF;">
              Your Connected Academic Hub
            </h2>
            <p style="margin:4px 0 0;font-size:13px;color:#AEB6C4;">
              Launch Zoom-style rooms, track live attendance, review exams, and read protected notes from one command bar.
            </p>
          </div>

          <div class="cm-home-kpis">
            <button type="button" class="cm-home-kpi" data-goto="/app/meetings">
              <span class="cm-home-kpi-val">${data.liveMeetings.length}</span>
              <span class="cm-home-kpi-lbl">Active Rooms</span>
            </button>
            <button type="button" class="cm-home-kpi" data-goto="/app/calendar">
              <span class="cm-home-kpi-val">${data.upcomingEvents.length}</span>
              <span class="cm-home-kpi-lbl">Scheduled</span>
            </button>
            <button type="button" class="cm-home-kpi" data-goto="/app/exams">
              <span class="cm-home-kpi-val">${data.publishedExams.length}</span>
              <span class="cm-home-kpi-lbl">Open Exams</span>
            </button>
            <button type="button" class="cm-home-kpi" data-goto="/app/library">
              <span class="cm-home-kpi-val">${data.bookmarks.length}</span>
              <span class="cm-home-kpi-lbl">Saved Notes</span>
            </button>
          </div>

          <div class="cm-home-quick-actions">
            ${isStaff
              ? `<button type="button" class="btn btn-primary btn-sm cm-pill-btn" id="hero-dash-new-mtg">${renderIcon('meetings', 14)} Schedule Meeting</button>`
              : `<button type="button" class="btn btn-primary btn-sm cm-pill-btn" data-goto="/app/meetings">${renderIcon('meetings', 14)} Open Meetings</button>`}
            <button type="button" class="btn btn-ghost btn-sm cm-pill-btn" style="color:#E5E9F0;border:1px solid rgba(255,255,255,0.16);" data-goto="/app/attendance">${renderIcon('attendance', 14)} Attendance</button>
            <button type="button" class="btn btn-ghost btn-sm cm-pill-btn" style="color:#E5E9F0;border:1px solid rgba(255,255,255,0.16);" data-goto="/app/chat">${renderIcon('chat', 14)} Team Chat</button>
            <button type="button" class="btn btn-ghost btn-sm cm-pill-btn" style="color:#E5E9F0;border:1px solid rgba(255,255,255,0.16);" data-goto="/app/calendar">${renderIcon('calendar', 14)} Calendar</button>
          </div>
        </div>

        <div class="cm-home-spotlight">
          ${spotlight ? `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <span class="badge ${spotlight.status === 'live' ? 'badge-red' : 'badge-blue'}" style="font-size:10.5px;">
                ${spotlight.status === 'live' ? '<span class="pulse-dot"></span> FEATURED LIVE' : 'NEXT UP'}
              </span>
              <span style="font-family:var(--cm-mono);font-size:11px;color:#AEB6C4;background:#0B0B0F;padding:3px 8px;border-radius:6px;border:1px solid #262A3A;">
                ${esc(spotlight.room_code)}
              </span>
            </div>
            <div>
              <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#9CA4B5;">Spotlight Session</div>
              <div style="font-size:16px;font-weight:700;color:#FFFFFF;margin-top:3px;line-height:1.3;">${esc(spotlight.title)}</div>
              <div style="font-size:12.5px;color:#AEB6C4;margin-top:6px;">
                Host: ${esc(spotlight.host_name)} · ${spotlight.active_participants ?? 0} inside room${spotlight.waiting_room_enabled ? ' · Waiting Room' : ''}
              </div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
              <button type="button" class="btn btn-primary btn-sm cm-pill-btn" style="flex:1;" data-join-meeting="${esc(spotlight.id)}">
                ${spotlight.status === 'live' ? 'Join Live Room' : 'Enter Room'}
              </button>
              <button type="button" class="btn btn-ghost btn-sm cm-pill-btn" style="color:#D2D6E0;border:1px solid rgba(255,255,255,0.14);" data-goto="/app/meetings">
                All Rooms
              </button>
            </div>
          ` : `
            <div>
              <span class="badge badge-blue" style="font-size:10.5px;">NO ACTIVE SESSIONS</span>
              <div style="font-size:16px;font-weight:700;color:#FFFFFF;margin-top:10px;">Quiet Workspace</div>
              <div style="font-size:12.5px;color:#AEB6C4;margin-top:4px;">Start a new Zoom-style room or review upcoming calendar items anytime.</div>
            </div>
            <button type="button" class="btn btn-primary btn-sm cm-pill-btn" data-goto="/app/meetings">Open Meetings Studio</button>
          `}
        </div>
      </section>

      <div class="cm-search-row">
        <div class="cm-search-pill">
          <span class="cm-search-pill-icon">${renderIcon('search', 18)}</span>
          <input id="dash-search-input" class="cm-pill-input" placeholder="Search classes, exams, notes, or tools…" value="${esc(searchQuery)}" aria-label="Search workspace" />
          ${searchQuery ? `<button type="button" class="cm-search-clear-btn" id="dash-search-clear" aria-label="Clear search">✕</button>` : ''}
        </div>
      </div>

      <div class="cm-chip-rail cm-chip-wrap" role="tablist" aria-label="Workspace filter">
        ${[
          { id: 'all', label: 'All' },
          { id: 'meetings', label: `Meetings (${data.liveMeetings.length})` },
          { id: 'exams', label: `Exams (${data.publishedExams.length})` },
          { id: 'calendar', label: `Schedule (${data.upcomingEvents.length})` },
          { id: 'library', label: `Library (${data.bookmarks.length})` },
        ].map((chip) => `
          <button type="button" class="cm-chip ${activeFilter === chip.id ? 'active' : ''}" data-dash-filter="${chip.id}">
            ${esc(chip.label)}
          </button>
        `).join('')}
        ${isStaff
          ? `<button type="button" class="cm-chip active-blue" id="dash-new-meeting">+ New Meeting</button>`
          : ''}
        <button type="button" class="cm-chip" id="dash-exam-btn" style="border-color:#F7C2C2;color:var(--cm-red);">Take Exam</button>
      </div>

      ${activeFilter === 'all' ? `
        <section aria-label="Quick Spaces">
          <div class="cm-sec-head">
            <h2>Quick Launchers</h2>
            <button type="button" class="cm-see-all" data-goto="/app/meetings">Meetings Studio →</button>
          </div>
          <div class="cm-visual-grid-2">
            ${quickSpaces.map((card) => `
              <button type="button" class="cm-visual-card" data-space-action="${esc(card.action)}">
                <div class="cm-visual-cover ${card.tone}">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                    <span style="width:36px;height:36px;border-radius:10px;background:rgba(255,255,255,0.16);display:inline-flex;align-items:center;justify-content:center;color:${card.tone === 'tone-soft' ? 'var(--cm-blue)' : '#fff'};">
                      ${renderIcon(card.icon, 19)}
                    </span>
                    <span class="badge ${card.badgeCls}" style="font-size:10.5px;">${esc(card.badge)}</span>
                  </div>
                  <div style="font-size:12px;opacity:0.9;font-weight:500;">${esc(card.sub)}</div>
                </div>
                <div class="cm-visual-bar">
                  <span class="cm-visual-bar-title">${esc(card.title)}</span>
                  <span aria-hidden="true">${renderIcon('chevronRight', 16)}</span>
                </div>
              </button>
            `).join('')}
          </div>
        </section>
      ` : ''}

      <div class="grid-2" style="align-items:start;">
        <div class="list-stack" style="gap:18px;">
          ${showSection('meetings') ? `
            <section class="cm-home-panel">
              <div class="cm-sec-head" style="margin-bottom:12px;">
                <h2>Live &amp; Featured Classes</h2>
                <button type="button" class="cm-see-all" data-goto="/app/meetings">See All</button>
              </div>
              ${filteredMeetings.length === 0 ? `<div class="empty-state">No matching active classrooms right now.</div>` : `
                <div class="list-stack">
                  ${filteredMeetings.map((m) => `
                    <article class="cm-row-card">
                      <div class="cm-row-thumb ${m.status === 'live' ? 'red' : 'blue'}">
                        ${renderIcon('meetings', 22)}
                        <span>${esc(m.room_code)}</span>
                      </div>
                      <div class="cm-row-body">
                        <div class="cm-row-head">
                          <h3 class="cm-row-title">${esc(m.title)}</h3>
                          <span class="badge ${m.status === 'live' ? 'badge-red' : 'badge-blue'}" style="font-size:11px;">
                            ${m.status === 'live' ? '● LIVE' : 'WAITING'}
                          </span>
                        </div>
                        <p class="cm-row-desc">Host: ${esc(m.host_name)} · ${m.active_participants ?? 0} participant(s) inside room</p>
                        <div class="cm-row-meta">
                          <span style="font-size:12px;font-weight:600;color:var(--cm-text-muted);">Auto-attendance enabled</span>
                          <button type="button" class="btn btn-primary btn-sm cm-pill-btn" style="padding:6px 14px;" data-join-meeting="${esc(m.id)}">Enter Room</button>
                        </div>
                      </div>
                    </article>
                  `).join('')}
                </div>
              `}
            </section>
          ` : ''}

          ${showSection('calendar') ? `
            <section class="cm-home-panel">
              <div class="cm-sec-head" style="margin-bottom:12px;">
                <h2>Upcoming Schedule</h2>
                <button type="button" class="cm-see-all" data-goto="/app/calendar">See All</button>
              </div>
              ${filteredEvents.length === 0 ? `<div class="empty-state">No upcoming scheduled sessions.</div>` : `
                <div class="list-stack">
                  ${filteredEvents.map((ev) => `
                    <article class="cm-row-card">
                      <div class="cm-row-thumb ${ev.event_type === 'exam' ? 'red' : ''}">
                        ${renderIcon('calendar', 20)}
                        <span>${esc(humanizeType(ev.event_type))}</span>
                      </div>
                      <div class="cm-row-body">
                        <div class="cm-row-head">
                          <h3 class="cm-row-title">${esc(ev.title)}</h3>
                          <span class="badge ${ev.event_type === 'exam' ? 'badge-red' : 'badge-blue'}" style="font-size:11px;">${esc(humanizeType(ev.event_type))}</span>
                        </div>
                        <p class="cm-row-desc">${esc(formatDateTime(ev.start_time, ev.timezone))} · ${esc(ev.location)}</p>
                        <div class="cm-row-meta">
                          <span></span>
                          ${ev.linked_meeting_id ? `<button type="button" class="btn btn-primary btn-sm cm-pill-btn" style="padding:6px 14px;" data-join-meeting="${esc(ev.linked_meeting_id)}">Join Room</button>` : ''}
                          ${ev.linked_exam_id ? `<button type="button" class="btn btn-danger btn-sm cm-pill-btn" style="padding:6px 14px;" data-goto="/app/exams?code=${encodeURIComponent(ev.linked_exam_code || '')}">Open Exam</button>` : ''}
                        </div>
                      </div>
                    </article>
                  `).join('')}
                </div>
              `}
            </section>
          ` : ''}
        </div>

        <div class="list-stack" style="gap:18px;">
          ${showSection('exams') ? `
            <section class="cm-home-panel">
              <div class="cm-sec-head" style="margin-bottom:12px;">
                <h2>Online Exams</h2>
                <button type="button" class="cm-see-all" data-goto="/app/exams">See All</button>
              </div>
              <form id="dash-quick-exam-form" class="cm-search-row" style="margin-bottom:12px;">
                <input id="dash-quick-exam-code" class="cm-pill-input" style="height:42px;text-transform:uppercase;" placeholder="Enter exam key (e.g. CM-401SEC)" aria-label="Exam key" required />
                <button type="submit" class="btn btn-dark btn-sm cm-pill-btn" style="height:42px;padding:0 18px;">Launch</button>
              </form>
              ${filteredExams.length === 0 ? `<div class="empty-state">No published exams available.</div>` : `
                <div class="list-stack">
                  ${filteredExams.map((ex) => `
                    <article class="cm-row-card">
                      <div class="cm-row-thumb red">
                        ${renderIcon('exams', 20)}
                        <span>${esc(ex.exam_code)}</span>
                      </div>
                      <div class="cm-row-body">
                        <div class="cm-row-head">
                          <h3 class="cm-row-title">${esc(ex.title)}</h3>
                          <span class="badge badge-red" style="font-size:11px;">${ex.duration_minutes}m</span>
                        </div>
                        <p class="cm-row-desc">Attempts: ${ex.my_attempts}/${ex.max_attempts}</p>
                        <div class="cm-row-meta">
                          <span style="font-size:12px;color:var(--cm-text-muted);">Server-timed</span>
                          <button type="button" class="btn btn-secondary btn-sm cm-pill-btn" style="padding:6px 14px;" data-goto="/app/exams?code=${encodeURIComponent(ex.exam_code)}">Open</button>
                        </div>
                      </div>
                    </article>
                  `).join('')}
                </div>
              `}
            </section>
          ` : ''}

          ${showSection('library') ? `
            <section class="cm-home-panel">
              <div class="cm-sec-head" style="margin-bottom:12px;">
                <h2>Saved Library Notes</h2>
                <button type="button" class="cm-see-all" data-goto="/app/library">See All</button>
              </div>
              ${filteredBookmarks.length === 0 ? `
                <div class="empty-state">
                  No bookmarked resources yet.
                  <div style="margin-top:10px;">
                    <button type="button" class="btn btn-primary btn-sm cm-pill-btn" data-goto="/app/library?category=protected_notes">Browse Digital Library</button>
                  </div>
                </div>
              ` : `
                <div class="list-stack">
                  ${filteredBookmarks.map((b) => `
                    <article class="cm-row-card">
                      <div class="cm-row-thumb soft">
                        ${renderIcon('library', 20)}
                        <span>${esc(humanizeType(b.category))}</span>
                      </div>
                      <div class="cm-row-body">
                        <div class="cm-row-head">
                          <h3 class="cm-row-title">${esc(b.title)}</h3>
                          <span style="color:var(--cm-blue);" aria-hidden="true">${renderIcon('heartFilled', 17)}</span>
                        </div>
                        <p class="cm-row-desc">${esc(b.subject)} · ${b.progress_percent}% complete</p>
                        <div class="cm-row-meta">
                          <div class="dash-progress-track" style="flex:1;"><div class="dash-progress-fill" style="width:${b.progress_percent}%;"></div></div>
                          <button type="button" class="btn btn-secondary btn-sm cm-pill-btn" style="padding:5px 12px;" data-goto="/app/library">Read</button>
                        </div>
                      </div>
                    </article>
                  `).join('')}
                </div>
              `}
            </section>
          ` : ''}
        </div>
      </div>
    `;

    const searchInput = document.getElementById('dash-search-input');
    searchInput?.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      const pos = e.target.selectionStart;
      draw();
      const restored = document.getElementById('dash-search-input');
      if (restored) {
        restored.focus();
        if (pos !== null) restored.setSelectionRange(pos, pos);
      }
    });
    document.getElementById('dash-search-clear')?.addEventListener('click', () => {
      searchQuery = '';
      draw();
    });
    document.getElementById('dash-avatar-profile')?.addEventListener('click', () => navigate('/app/profile'));
    document.getElementById('dash-new-meeting')?.addEventListener('click', () => navigate('/app/meetings?create=1'));
    document.getElementById('hero-dash-new-mtg')?.addEventListener('click', () => navigate('/app/meetings?create=1'));
    document.getElementById('dash-exam-btn')?.addEventListener('click', () => navigate('/app/exams'));
    document.getElementById('dash-admin-diag')?.addEventListener('click', () => navigate('/app/admin'));
    document.getElementById('dash-share-btn')?.addEventListener('click', openMobileInstallModal);

    container.querySelectorAll('[data-dash-filter]').forEach((chip) => {
      chip.addEventListener('click', () => {
        activeFilter = chip.getAttribute('data-dash-filter');
        draw();
      });
    });

    container.querySelectorAll('[data-space-action]').forEach((card) => {
      card.addEventListener('click', () => {
        const act = card.getAttribute('data-space-action');
        if (act === 'new-meeting') navigate('/app/meetings?create=1');
        else if (act.startsWith('route:')) navigate(act.slice(6));
      });
    });

    document.getElementById('dash-quick-exam-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const code = document.getElementById('dash-quick-exam-code').value.trim().toUpperCase();
      if (code) navigate(`/app/exams?code=${encodeURIComponent(code)}`);
    });

    container.querySelectorAll('[data-goto]').forEach((el) => {
      el.addEventListener('click', () => navigate(el.getAttribute('data-goto')));
    });

    container.querySelectorAll('[data-join-meeting]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const mId = btn.getAttribute('data-join-meeting');
        try {
          const joined = await apiFetch(`/api/meetings/${encodeURIComponent(mId)}/join`, { method: 'POST', json: {} });
          sessionStorage.setItem(`cm_ticket_${mId}`, JSON.stringify(joined));
          navigate(`/app/room/${encodeURIComponent(mId)}`);
        } catch (err) {
          showToast(err.message, 'error');
          navigate('/app/meetings');
        }
      });
    });
  }

  draw();
}
