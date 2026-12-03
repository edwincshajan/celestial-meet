import { apiFetch, esc, formatDateTime, showToast } from '../api.js';
import { renderIcon } from '../components/logo.js';
import { openMobileInstallModal } from '../components/pwaInstall.js';

function humanizeType(s) {
  return String(s || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export async function renderDashboardPage(container, ctx) {
  const { user, navigate } = ctx;
  container.innerHTML = `<div class="card"><div class="boot-spinner"></div><p>Loading workspace overview…</p></div>`;

  const data = await apiFetch('/api/dashboard');
  const isStaff = user.role === 'instructor' || user.role === 'admin';
  const todayStr = new Date().toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' });
  const liveCount = data.liveMeetings.filter((m) => m.status === 'live').length;

  container.innerHTML = `
    <section class="dash-hero-grid" aria-label="Workspace Command Center">
      <div class="dash-banner">
        <div>
          <div class="dash-banner-top">
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <span class="badge badge-blue">${esc(user.role.toUpperCase())}</span>
              <span style="font-size:12.5px;color:#9CA4B5;">${esc(user.department)}</span>
            </div>
            <span style="font-size:12.5px;color:#9CA4B5;">${esc(todayStr)}</span>
          </div>
          <h1>Welcome back, ${esc(user.name)}</h1>
          <p style="margin:0;color:#AEB6C4;font-size:14px;">
            Connect. Learn. Achieve. Manage your live classes, secure exams, schedule, and protected digital notes in one workspace.
          </p>
        </div>

        <div class="dash-banner-actions dash-hero-actions">
          ${isStaff
            ? `<button type="button" class="btn btn-primary" id="dash-new-meeting">+ New Meeting</button>`
            : `<button type="button" class="btn btn-primary" data-goto="/app/meetings">Join Meeting</button>`}
          <button type="button" class="btn btn-danger" id="dash-exam-btn">Enter Exam Code</button>
          <button type="button" class="btn btn-secondary" data-goto="/app/calendar">Schedule Event</button>
          <button type="button" class="btn btn-secondary" data-goto="/app/library?category=protected_notes">Protected Notes</button>
        </div>

        <div class="dash-status-strip">
          <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap;">
            <span>
              <strong style="color:#fff;">Media:</strong>
              ${esc(data.iceStatus.sfuConfigured ? `SFU (${data.iceStatus.sfuProvider})` : 'WebRTC P2P Mesh')}
              · TURN ${data.iceStatus.turnConfigured ? 'On' : 'Off'}
            </span>
            <button type="button" class="btn btn-ghost btn-sm" style="color:#CFD5E2;padding:2px 8px;border:1px solid var(--cm-black-border);" data-goto="/app/mail">
              Inbox: ${data.unreadMailCount} unread
            </button>
            <button type="button" class="btn btn-ghost btn-sm" style="color:#93C5FD;padding:2px 8px;border:1px solid var(--cm-black-border);" id="dash-share-btn">
              Share App &amp; Link
            </button>
          </div>
          ${user.role === 'admin'
            ? `<button type="button" class="btn btn-ghost btn-sm" style="color:#93C5FD;padding:2px 6px;" id="dash-admin-diag">Infrastructure Diagnostics →</button>`
            : `<span>Session secured</span>`}
        </div>
      </div>

      <div class="dash-kpi-grid" aria-label="Workspace metrics">
        <button type="button" class="dash-kpi-card" data-goto="/app/meetings">
          <div class="dash-kpi-head">
            <span class="dash-kpi-icon">${renderIcon('meetings', 18)}</span>
            ${liveCount > 0 ? `<span class="badge badge-red"><span class="pulse-dot"></span> ${liveCount} Live</span>` : `<span class="badge badge-neutral">Rooms</span>`}
          </div>
          <div>
            <div class="dash-kpi-num">${data.liveMeetings.length}</div>
            <div class="dash-kpi-label">Active &amp; Waiting Rooms</div>
          </div>
          <div class="dash-kpi-foot">Open Meetings Hub →</div>
        </button>

        <button type="button" class="dash-kpi-card" data-goto="/app/calendar">
          <div class="dash-kpi-head">
            <span class="dash-kpi-icon dark">${renderIcon('calendar', 18)}</span>
            <span class="badge badge-neutral">Schedule</span>
          </div>
          <div>
            <div class="dash-kpi-num">${data.upcomingEvents.length}</div>
            <div class="dash-kpi-label">Upcoming Events</div>
          </div>
          <div class="dash-kpi-foot">Open Calendar →</div>
        </button>

        <button type="button" class="dash-kpi-card" data-goto="/app/exams">
          <div class="dash-kpi-head">
            <span class="dash-kpi-icon red">${renderIcon('exams', 18)}</span>
            <span class="badge badge-red">Assessments</span>
          </div>
          <div>
            <div class="dash-kpi-num">${data.publishedExams.length}</div>
            <div class="dash-kpi-label">Open Exams</div>
          </div>
          <div class="dash-kpi-foot">Go to Exam Portal →</div>
        </button>

        <button type="button" class="dash-kpi-card" data-goto="/app/library">
          <div class="dash-kpi-head">
            <span class="dash-kpi-icon">${renderIcon('library', 18)}</span>
            <span class="badge badge-blue">Library</span>
          </div>
          <div>
            <div class="dash-kpi-num">${data.bookmarks.length}</div>
            <div class="dash-kpi-label">Saved Library Items</div>
          </div>
          <div class="dash-kpi-foot">Browse Digital Library →</div>
        </button>
      </div>
    </section>

    <div class="grid-2" style="align-items:start;">
      <div class="list-stack" style="gap:18px;">
        <section class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
            <div>
              <h2 style="margin:0;font-size:17px;">Live &amp; Scheduled Meetings</h2>
              <span style="font-size:12.5px;color:var(--cm-text-muted);">One-click entry to active WebRTC classrooms</span>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" data-goto="/app/meetings">All Meetings →</button>
          </div>
          ${data.liveMeetings.length === 0 ? `<div class="empty-state">No active meetings right now.</div>` : `
            <div class="list-stack">
              ${data.liveMeetings.map((m) => `
                <div class="list-row">
                  <div style="min-width:190px;flex:1;">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      <span class="badge ${m.status === 'live' ? 'badge-red' : 'badge-blue'}">${m.status === 'live' ? '● LIVE' : 'WAITING'}</span>
                      <code>${esc(m.room_code)}</code>
                    </div>
                    <strong style="display:block;margin-top:6px;">${esc(m.title)}</strong>
                    <span style="font-size:12.5px;color:var(--cm-text-muted);">Host: ${esc(m.host_name)} · Active: ${m.active_participants ?? 0}</span>
                  </div>
                  <button type="button" class="btn btn-primary btn-sm" data-join-meeting="${esc(m.id)}">Enter Room</button>
                </div>
              `).join('')}
            </div>
          `}
        </section>

        <section class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
            <div>
              <h2 style="margin:0;font-size:17px;">Upcoming Calendar</h2>
              <span style="font-size:12.5px;color:var(--cm-text-muted);">Classes, exams, and scheduled sessions</span>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" data-goto="/app/calendar">Full Calendar →</button>
          </div>
          ${data.upcomingEvents.length === 0 ? `<div class="empty-state">No upcoming scheduled events.</div>` : `
            <div class="list-stack">
              ${data.upcomingEvents.map((ev) => `
                <div class="list-row">
                  <div class="dash-timeline-row ${ev.event_type === 'exam' ? 'exam' : ''}" style="min-width:190px;flex:1;">
                    <span class="badge ${ev.event_type === 'exam' ? 'badge-red' : 'badge-blue'}">${esc(humanizeType(ev.event_type))}</span>
                    <strong style="display:block;margin-top:4px;">${esc(ev.title)}</strong>
                    <span style="font-size:12.5px;color:var(--cm-text-muted);">${esc(formatDateTime(ev.start_time, ev.timezone))} · ${esc(ev.location)}</span>
                  </div>
                  ${ev.linked_meeting_id ? `<button type="button" class="btn btn-primary btn-sm" data-join-meeting="${esc(ev.linked_meeting_id)}">Join Room</button>` : ''}
                  ${ev.linked_exam_id ? `<button type="button" class="btn btn-danger btn-sm" data-goto="/app/exams?code=${encodeURIComponent(ev.linked_exam_code || '')}">Open Exam</button>` : ''}
                </div>
              `).join('')}
            </div>
          `}
        </section>
      </div>

      <div class="list-stack" style="gap:18px;">
        <section class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
            <div>
              <h2 style="margin:0;font-size:17px;">Online Exams</h2>
              <span style="font-size:12.5px;color:var(--cm-text-muted);">Launch directly or enter an exam key</span>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" data-goto="/app/exams">Exam Portal →</button>
          </div>
          <form id="dash-quick-exam-form" style="display:flex;gap:8px;margin-bottom:14px;">
            <input id="dash-quick-exam-code" class="input" style="text-transform:uppercase;" placeholder="Exam key (e.g. CM-401SEC)" aria-label="Exam key" required />
            <button type="submit" class="btn btn-dark btn-sm">Launch</button>
          </form>
          ${data.publishedExams.length === 0 ? `<div class="empty-state">No published exams available.</div>` : `
            <div class="list-stack">
              ${data.publishedExams.map((ex) => `
                <div class="list-row">
                  <div style="min-width:190px;flex:1;">
                    <div style="display:flex;align-items:center;gap:8px;">
                      <span class="badge badge-red">${esc(ex.exam_code)}</span>
                      <span style="font-size:12px;color:var(--cm-text-muted);">${ex.duration_minutes} mins</span>
                    </div>
                    <strong style="display:block;margin-top:6px;">${esc(ex.title)}</strong>
                    <span style="font-size:12.5px;color:var(--cm-text-muted);">Attempts: ${ex.my_attempts}/${ex.max_attempts}</span>
                  </div>
                  <button type="button" class="btn btn-secondary btn-sm" data-goto="/app/exams?code=${encodeURIComponent(ex.exam_code)}">Open</button>
                </div>
              `).join('')}
            </div>
          `}
        </section>

        <section class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
            <div>
              <h2 style="margin:0;font-size:17px;">Bookmarked Library &amp; Notes</h2>
              <span style="font-size:12.5px;color:var(--cm-text-muted);">Resume readings or open protected study notes</span>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" data-goto="/app/library">Library →</button>
          </div>
          ${data.bookmarks.length === 0 ? `
            <div class="empty-state">
              No bookmarked resources yet.
              <div style="margin-top:10px;">
                <button type="button" class="btn btn-primary btn-sm" data-goto="/app/library?category=protected_notes">Explore Protected Digital Notes</button>
              </div>
            </div>
          ` : `
            <div class="list-stack">
              ${data.bookmarks.map((b) => `
                <div class="list-row" style="flex-direction:column;align-items:stretch;gap:6px;">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                    <strong>${esc(b.title)}</strong>
                    ${b.is_sample ? `<span class="badge badge-neutral">Sample</span>` : ''}
                  </div>
                  <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--cm-text-muted);">
                    <span>${esc(humanizeType(b.category))} · ${esc(b.subject)}</span>
                    <span>${b.progress_percent}% complete</span>
                  </div>
                  <div class="dash-progress-track"><div class="dash-progress-fill" style="width:${b.progress_percent}%;"></div></div>
                </div>
              `).join('')}
            </div>
          `}
        </section>
      </div>
    </div>
  `;

  document.getElementById('dash-new-meeting')?.addEventListener('click', () => navigate('/app/meetings?create=1'));
  document.getElementById('dash-exam-btn')?.addEventListener('click', () => navigate('/app/exams'));
  document.getElementById('dash-admin-diag')?.addEventListener('click', () => navigate('/app/admin'));
  document.getElementById('dash-share-btn')?.addEventListener('click', openMobileInstallModal);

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
