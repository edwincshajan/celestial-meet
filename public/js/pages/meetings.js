import { apiFetch, esc, formatBytes, formatDateTime, showToast } from '../api.js';
import { renderIcon } from '../components/logo.js';

export async function renderMeetingsPage(container, ctx) {
  const { user, navigate, query } = ctx;
  const isStaff = user.role === 'instructor' || user.role === 'admin';
  container.innerHTML = `<div class="card"><div class="boot-spinner"></div><p>Loading meetings hub…</p></div>`;

  const [mtgData, recData, iceData] = await Promise.all([
    apiFetch('/api/meetings'),
    apiFetch('/api/recordings'),
    apiFetch('/api/meetings/ice-config'),
  ]);

  let activeTab = 'upcoming'; // 'upcoming' | 'previous' | 'recordings'
  let modalMode = query.get('create') === '1' && isStaff ? 'create' : null; // null | 'create' | 'schedule' | 'join'
  let searchQuery = '';
  let showQuickTools = false;
  let clockInterval = null;

  function stopClock() {
    if (clockInterval) {
      clearInterval(clockInterval);
      clockInterval = null;
    }
  }

  function toLocalInputVal(d) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  async function enterRoom(meetingIdOrCode) {
    const joined = await apiFetch(`/api/meetings/${encodeURIComponent(meetingIdOrCode)}/join`, { method: 'POST', json: {} });
    sessionStorage.setItem(`cm_ticket_${joined.meetingId}`, JSON.stringify(joined));
    stopClock();
    navigate(`/app/room/${encodeURIComponent(joined.meetingId)}`);
  }

  async function joinByCodeOrInvite(rawVal) {
    let val = String(rawVal || '').trim().split('#')[0].split('?')[0].replace(/\/+$/, '');
    if (!val) return false;
    if (val.includes('/join/')) {
      const tok = val.split('/join/').pop();
      stopClock();
      navigate(`/join/${encodeURIComponent(tok)}`);
      return true;
    }
    if (val.includes('/room/')) {
      val = val.split('/room/').pop();
    }
    await enterRoom(val.toUpperCase());
    return true;
  }

  function openModal(mode) {
    modalMode = mode;
    drawModal();
  }

  function closeModal() {
    modalMode = null;
    document.getElementById('mtg-studio-modal')?.remove();
  }

  function drawModal() {
    document.getElementById('mtg-studio-modal')?.remove();
    if (!modalMode) return;

    const backdrop = document.createElement('div');
    backdrop.id = 'mtg-studio-modal';
    backdrop.className = 'modal-backdrop';

    if (modalMode === 'join') {
      backdrop.innerHTML = `
        <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="mtg-join-title">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
            <div>
              <span class="badge badge-blue">Join Meeting</span>
              <h2 id="mtg-join-title" style="margin:6px 0 0;font-size:20px;">Enter Room Code or Invite Link</h2>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" id="close-mtg-modal" aria-label="Close">✕</button>
          </div>
          <form id="modal-join-form" class="form-grid">
            <div class="field">
              <label for="modal-join-input">Meeting Code or Invite URL</label>
              <input id="modal-join-input" class="input" required placeholder="e.g. CS30-LIVE or https://.../join/..." />
              <span class="hint">Supports 8-character room codes (CS30-LIVE) or shareable invite tokens.</span>
            </div>
            <div style="display:flex;gap:10px;justify-content:flex-end;">
              <button type="button" class="btn btn-secondary" id="cancel-mtg-modal">Cancel</button>
              <button type="submit" class="btn btn-primary">Join Room</button>
            </div>
          </form>
        </div>
      `;
      document.body.appendChild(backdrop);
      const close = () => { document.removeEventListener('keydown', onEsc); closeModal(); };
      const onEsc = (e) => { if (e.key === 'Escape') close(); };
      document.addEventListener('keydown', onEsc);
      backdrop.querySelector('#close-mtg-modal').addEventListener('click', close);
      backdrop.querySelector('#cancel-mtg-modal').addEventListener('click', close);
      backdrop.addEventListener('click', (ev) => { if (ev.target === backdrop) close(); });

      backdrop.querySelector('#modal-join-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const ok = await joinByCodeOrInvite(backdrop.querySelector('#modal-join-input').value);
          if (ok) close();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      return;
    }

    const isSchedule = modalMode === 'schedule';
    const defaultStart = new Date(Date.now() + 3600_000);
    defaultStart.setMinutes(0, 0, 0);
    const rawTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const localTz = rawTz === 'Asia/Calcutta' ? 'Asia/Kolkata' : rawTz;

    backdrop.innerHTML = `
      <div class="modal-card" style="max-width:660px;" role="dialog" aria-modal="true" aria-labelledby="mtg-create-title">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
          <div>
            <span class="badge ${isSchedule ? 'badge-blue' : 'badge-red'}">${isSchedule ? 'Schedule Session' : 'Instant Meeting Studio'}</span>
            <h2 id="mtg-create-title" style="margin:6px 0 0;font-size:20px;">${isSchedule ? 'Schedule a Celestial Meeting' : 'Start a New Meeting Room'}</h2>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="close-mtg-modal" aria-label="Close">✕</button>
        </div>

        <form id="modal-create-mtg-form" class="form-grid">
          <div class="field">
            <label for="cm-topic">Meeting Topic</label>
            <input id="cm-topic" class="input" required minlength="2" placeholder="e.g. CS 301 Live Lecture & Architecture Review" />
          </div>
          <div class="field">
            <label for="cm-desc">Agenda / Description</label>
            <textarea id="cm-desc" class="textarea" style="min-height:68px;" placeholder="Optional agenda, reading links, or session notes…"></textarea>
          </div>

          <div class="form-row">
            <div class="field">
              <label for="cm-mode">Launch Mode</label>
              <select id="cm-mode" class="select">
                <option value="instant" ${!isSchedule ? 'selected' : ''}>Start Immediately (Live Room)</option>
                <option value="scheduled" ${isSchedule ? 'selected' : ''}>Schedule for Later (+ Calendar Sync)</option>
              </select>
            </div>
            <div class="field">
              <label for="cm-dur">Duration</label>
              <select id="cm-dur" class="select">
                <option value="30">30 minutes</option>
                <option value="45">45 minutes</option>
                <option value="60" selected>60 minutes</option>
                <option value="90">90 minutes</option>
                <option value="120">2 hours</option>
              </select>
            </div>
          </div>

          <div id="cm-schedule-fields" class="form-row" style="display:${isSchedule ? 'grid' : 'none'};">
            <div class="field">
              <label for="cm-when">Start Date &amp; Time (${esc(localTz)})</label>
              <input id="cm-when" class="input" type="datetime-local" value="${toLocalInputVal(defaultStart)}" />
            </div>
            <div class="field" style="justify-content:end;padding-bottom:8px;">
              <label class="checkbox-row"><input type="checkbox" id="cm-sync-cal" checked /> Add to Academic Calendar</label>
            </div>
          </div>

          <div class="card" style="background:var(--cm-bg);padding:14px;">
            <strong style="font-size:13px;display:block;margin-bottom:10px;">Security &amp; Room Controls</strong>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;">
              <label class="checkbox-row"><input type="checkbox" id="cm-waiting" ${isSchedule ? 'checked' : ''} /> Waiting Room (Host Admits)</label>
              <label class="checkbox-row"><input type="checkbox" id="cm-guests" checked /> Allow Guest Invite Links</label>
              <label class="checkbox-row"><input type="checkbox" id="cm-consent" checked /> Recording Consent Prompt</label>
              <label class="checkbox-row"><input type="checkbox" id="cm-invite" checked /> Generate SHA-256 Invite Link</label>
            </div>
          </div>

          <div class="card-soft-blue" style="font-size:12.5px;">
            <strong>Transport Ready:</strong> ${esc(iceData.mediaStatus.notice)}
          </div>

          <div style="display:flex;justify-content:flex-end;gap:10px;padding-top:4px;">
            <button type="button" class="btn btn-secondary" id="cancel-mtg-modal">Cancel</button>
            <button type="submit" class="btn btn-primary">${isSchedule ? 'Schedule Meeting' : 'Launch Meeting Now'}</button>
          </div>
        </form>
      </div>
    `;

    document.body.appendChild(backdrop);
    const close = () => { document.removeEventListener('keydown', onEsc); closeModal(); };
    const onEsc = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onEsc);
    backdrop.querySelector('#close-mtg-modal').addEventListener('click', close);
    backdrop.querySelector('#cancel-mtg-modal').addEventListener('click', close);
    backdrop.addEventListener('click', (ev) => { if (ev.target === backdrop) close(); });

    const modeSel = backdrop.querySelector('#cm-mode');
    const schBox = backdrop.querySelector('#cm-schedule-fields');
    modeSel.addEventListener('change', () => {
      schBox.style.display = modeSel.value === 'scheduled' ? 'grid' : 'none';
    });

    backdrop.querySelector('#modal-create-mtg-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const isSched = modeSel.value === 'scheduled';
      const title = backdrop.querySelector('#cm-topic').value;
      const description = backdrop.querySelector('#cm-desc').value;
      const durationMins = Number(backdrop.querySelector('#cm-dur').value);
      const startIso = isSched ? new Date(backdrop.querySelector('#cm-when').value).toISOString() : undefined;
      const endIso = isSched ? new Date(Date.parse(startIso) + durationMins * 60_000).toISOString() : undefined;

      try {
        const res = await apiFetch('/api/meetings', {
          method: 'POST',
          json: {
            title,
            description,
            waitingRoomEnabled: backdrop.querySelector('#cm-waiting').checked,
            allowGuests: backdrop.querySelector('#cm-guests').checked,
            recordingConsentRequired: backdrop.querySelector('#cm-consent').checked,
            startImmediately: !isSched,
            scheduledStart: startIso,
            scheduledEnd: endIso,
            createInviteLink: backdrop.querySelector('#cm-invite').checked,
          },
        });

        if (isSched && backdrop.querySelector('#cm-sync-cal').checked) {
          await apiFetch('/api/calendar/events', {
            method: 'POST',
            json: {
              title,
              description,
              eventType: 'meeting',
              startTime: startIso,
              endTime: endIso,
              timezone: localTz === 'Asia/Calcutta' ? 'Asia/Kolkata' : localTz,
              linkedMeetingId: res.meeting.id,
              location: `Room ${res.meeting.room_code}`,
            },
          });
        }

        if (res.inviteToken) {
          sessionStorage.setItem(`cm_new_invite_${res.meeting.id}`, res.inviteToken);
        }
        close();

        if (!isSched) {
          showToast('Meeting room launched!');
          await enterRoom(res.meeting.id);
        } else {
          showToast(`Scheduled "${title}" (${res.meeting.room_code})!`);
          renderMeetingsPage(container, ctx);
        }
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  function draw() {
    stopClock();
    const matchMtg = (text) => !searchQuery.trim() || String(text || '').toLowerCase().includes(searchQuery.trim().toLowerCase());
    const activeMeetings = mtgData.meetings.filter((m) => m.status !== 'ended' && matchMtg(`${m.title} ${m.room_code} ${m.host_name}`));
    const endedMeetings = mtgData.meetings.filter((m) => m.status === 'ended' && matchMtg(`${m.title} ${m.room_code} ${m.host_name}`));
    const filteredRecordings = recData.recordings.filter((r) => matchMtg(`${r.title} ${r.meeting_title}`));
    const spotlight = activeMeetings[0] || null;

    const now = new Date();
    const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const dateStr = now.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });

    container.innerHTML = `
      <header class="cm-home-top" style="margin-bottom:14px;">
        <div style="display:flex;align-items:center;gap:10px;">
          <button type="button" class="cm-icon-circle-btn cm-mob-only-btn" id="mtg-back-home" aria-label="Back to Home">
            ${renderIcon('chevronLeft', 18)}
          </button>
          <div>
            <h1 style="margin:0;font-size:22px;font-weight:800;letter-spacing:-0.02em;">Classes &amp; Meetings</h1>
            <p style="margin:2px 0 0;font-size:13px;color:var(--cm-text-muted);" id="mtg-live-clock">${esc(timeStr)} · ${esc(dateStr)}</p>
          </div>
        </div>
        <div class="cm-home-actions">
          ${isStaff
            ? `<button type="button" class="btn btn-primary btn-sm cm-pill-btn" id="hub-new-meeting">+ New</button>`
            : `<button type="button" class="btn btn-primary btn-sm cm-pill-btn" id="hub-join-tile-primary">Join</button>`}
          <button type="button" class="cm-icon-circle-btn cm-mob-only-btn" id="mtg-mob-menu-btn" aria-label="All apps menu">
            <span style="font-size:16px;line-height:1;">☰</span>
          </button>
        </div>
      </header>

      <div class="cm-search-row">
        <button type="button" class="cm-filter-pill-btn ${showQuickTools ? 'active' : ''}" id="mtg-filters-toggle">
          ${renderIcon('sliders', 16)}
          <span>Filters</span>
        </button>
        <div class="cm-search-pill">
          <span class="cm-search-pill-icon">${renderIcon('search', 18)}</span>
          <input id="mtg-search-input" class="cm-pill-input" placeholder="Search classes, room codes, or hosts…" value="${esc(searchQuery)}" aria-label="Search meetings" />
          ${searchQuery ? `<button type="button" class="cm-search-clear-btn" id="mtg-search-clear" aria-label="Clear search">✕</button>` : ''}
        </div>
      </div>

      <div class="cm-chip-rail" role="tablist" aria-label="Meeting sections">
        <button type="button" role="tab" aria-selected="${activeTab === 'upcoming'}" class="cm-chip ${activeTab === 'upcoming' ? 'active' : ''}" data-mtg-tab="upcoming">
          Live &amp; Upcoming (${activeMeetings.length})
        </button>
        <button type="button" role="tab" aria-selected="${activeTab === 'previous'}" class="cm-chip ${activeTab === 'previous' ? 'active' : ''}" data-mtg-tab="previous">
          Previous (${endedMeetings.length})
        </button>
        <button type="button" role="tab" aria-selected="${activeTab === 'recordings'}" class="cm-chip ${activeTab === 'recordings' ? 'active' : ''}" data-mtg-tab="recordings">
          Recordings (${filteredRecordings.length})
        </button>
        ${isStaff ? `
          <button type="button" class="cm-chip" id="hub-schedule-meeting">Schedule Session</button>
          <button type="button" class="cm-chip" id="hub-join-meeting">Join by Code</button>
          <button type="button" class="cm-chip" id="hub-share-room">Share Screen</button>
        ` : `
          <button type="button" class="cm-chip" id="hub-open-videos">Video Channels</button>
          <button type="button" class="cm-chip" id="hub-open-calendar">My Schedule</button>
        `}
      </div>

      ${showQuickTools ? `
        <section class="card" style="border-radius:18px;margin-bottom:18px;padding:16px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
            <strong style="font-size:14px;">Quick Join by Code or Invite</strong>
            <span style="font-size:12px;color:var(--cm-text-muted);">${esc(iceData.mediaStatus.notice)}</span>
          </div>
          <form id="hub-quick-join-form" class="cm-search-row" style="margin-bottom:0;">
            <input id="hub-quick-join-input" class="cm-pill-input" style="height:42px;" placeholder="Enter room code (e.g. CS30-LIVE) or invite URL…" aria-label="Room code or invite" required />
            <button type="submit" class="btn btn-primary btn-sm cm-pill-btn" style="height:42px;padding:0 20px;">Join</button>
          </form>
        </section>
      ` : ''}

      <section aria-label="Meeting Directory">
        ${activeTab === 'upcoming' ? (
          activeMeetings.length === 0
            ? `<div class="empty-state">No active or upcoming rooms match. ${isStaff ? 'Tap "+ New Meeting" above to start one.' : 'Tap "Join Room" above.'}</div>`
            : `<div class="cm-visual-grid-2">
                ${activeMeetings.map((m) => {
                  const isLive = m.status === 'live';
                  const tone = isLive ? 'tone-red' : 'tone-blue';
                  return `
                    <article class="cm-visual-card" style="cursor:default;">
                      <div class="cm-visual-cover ${tone}" data-enter-room="${esc(m.id)}" style="cursor:pointer;">
                        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                          <span class="badge ${isLive ? 'badge-red' : 'badge-neutral'}" style="font-size:10px;background:rgba(255,255,255,0.2);color:#fff;">
                            ${isLive ? '<span class="pulse-dot" style="background:#fff;"></span> LIVE' : 'WAITING'}
                          </span>
                          <code style="background:rgba(11,11,15,0.45);color:#fff;padding:2px 7px;border-radius:999px;font-size:11px;">${esc(m.room_code)}</code>
                        </div>
                        <div>
                          <div style="font-size:12px;opacity:0.9;font-weight:600;">Host: ${esc(m.host_name)}</div>
                          <div style="font-size:11px;opacity:0.8;">${m.active_participants} inside · ${m.scheduled_start ? esc(formatDateTime(m.scheduled_start)) : 'Instant room'}</div>
                        </div>
                      </div>
                      <div class="cm-visual-bar">
                        <div style="min-width:0;flex:1;">
                          <div class="cm-visual-bar-title">${esc(m.title)}</div>
                        </div>
                        <div style="display:flex;gap:4px;flex-shrink:0;">
                          <button type="button" class="btn btn-ghost btn-sm" style="color:#CFD5E2;padding:3px 7px;font-size:11px;" data-copy-code="${esc(m.room_code)}" title="Copy room code">Code</button>
                          <button type="button" class="btn btn-primary btn-sm cm-pill-btn" style="padding:4px 10px;font-size:11.5px;" data-enter-room="${esc(m.id)}">Join</button>
                        </div>
                      </div>
                    </article>
                  `;
                }).join('')}
              </div>`
        ) : activeTab === 'previous' ? (
          endedMeetings.length === 0
            ? `<div class="empty-state">No ended meetings yet.</div>`
            : `<div class="list-stack">
                ${endedMeetings.map((m) => `
                  <article class="cm-row-card">
                    <div class="cm-row-thumb soft">
                      ${renderIcon('meetings', 20)}
                      <span>${esc(m.room_code)}</span>
                    </div>
                    <div class="cm-row-body">
                      <div class="cm-row-head">
                        <h3 class="cm-row-title">${esc(m.title)}</h3>
                        <span class="badge badge-neutral">ENDED</span>
                      </div>
                      <p class="cm-row-desc">Host: ${esc(m.host_name)} · Ended ${esc(formatDateTime(m.ended_at || m.created_at))}</p>
                    </div>
                  </article>
                `).join('')}
              </div>`
        ) : (
          filteredRecordings.length === 0
            ? `<div class="empty-state">No recordings saved yet. Hosts can record inside any live meeting room.</div>`
            : `<div class="list-stack">
                ${filteredRecordings.map((r) => `
                  <article class="cm-row-card">
                    <div class="cm-row-thumb">
                      ${renderIcon('videos', 20)}
                      <span>${r.duration_seconds}s</span>
                    </div>
                    <div class="cm-row-body">
                      <div class="cm-row-head">
                        <h3 class="cm-row-title">${esc(r.title)}</h3>
                        <span class="badge badge-neutral">${r.capture_mode === 'browser_fallback' ? 'Capture' : 'SFU'}</span>
                      </div>
                      <p class="cm-row-desc">${esc(r.meeting_title)} · ${formatBytes(r.size_bytes)} · ${esc(formatDateTime(r.created_at))}</p>
                      <div class="cm-row-meta">
                        <div style="display:flex;gap:6px;flex-wrap:wrap;">
                          ${r.status === 'ready' ? `
                            <button type="button" class="btn btn-primary btn-sm cm-pill-btn" style="padding:5px 12px;" data-play-rec="${esc(r.id)}" data-rec-title="${esc(r.title)}">Watch</button>
                            <a class="btn btn-secondary btn-sm cm-pill-btn" style="padding:5px 12px;" href="/api/recordings/${encodeURIComponent(r.id)}/stream?download=1">Download</a>
                          ` : `<span class="badge badge-neutral">${esc(r.status)}</span>`}
                          ${(isStaff || r.created_by === user.id) ? `<button type="button" class="btn btn-ghost btn-sm" style="color:var(--cm-red);" data-del-rec="${esc(r.id)}">Delete</button>` : ''}
                        </div>
                      </div>
                    </div>
                  </article>
                `).join('')}
              </div>`
        )}
      </section>
    `;

    clockInterval = setInterval(() => {
      const el = document.getElementById('mtg-live-clock');
      if (!el) { stopClock(); return; }
      const d = new Date();
      el.textContent = `${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}`;
    }, 15_000);

    document.getElementById('mtg-back-home')?.addEventListener('click', () => { stopClock(); navigate('/app'); });
    document.getElementById('mtg-mob-menu-btn')?.addEventListener('click', () => window.dispatchEvent(new CustomEvent('cm-open-drawer')));
    document.getElementById('mtg-filters-toggle')?.addEventListener('click', () => {
      showQuickTools = !showQuickTools;
      draw();
    });
    const mtgSearchInput = document.getElementById('mtg-search-input');
    mtgSearchInput?.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      const pos = e.target.selectionStart;
      draw();
      const restored = document.getElementById('mtg-search-input');
      if (restored) {
        restored.focus();
        if (pos !== null) restored.setSelectionRange(pos, pos);
      }
    });
    document.getElementById('mtg-search-clear')?.addEventListener('click', () => {
      searchQuery = '';
      draw();
    });

    document.getElementById('hub-new-meeting')?.addEventListener('click', () => openModal('create'));
    document.getElementById('hub-schedule-meeting')?.addEventListener('click', () => openModal('schedule'));
    document.getElementById('hub-join-meeting')?.addEventListener('click', () => openModal('join'));
    document.getElementById('hub-join-tile-primary')?.addEventListener('click', () => openModal('join'));
    document.getElementById('hub-open-videos')?.addEventListener('click', () => { stopClock(); navigate('/app/videos'); });
    document.getElementById('hub-open-calendar')?.addEventListener('click', () => { stopClock(); navigate('/app/calendar'); });
    document.getElementById('hub-open-recordings')?.addEventListener('click', () => { activeTab = 'recordings'; draw(); });
    document.getElementById('hub-quick-join-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await joinByCodeOrInvite(document.getElementById('hub-quick-join-input').value);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('hub-share-room')?.addEventListener('click', async () => {
      try {
        const res = await apiFetch('/api/meetings', {
          method: 'POST',
          json: {
            title: `${user.name}'s Instant Share & Whiteboard Session`,
            description: 'Live collaboration room',
            waitingRoomEnabled: false,
            allowGuests: true,
            startImmediately: true,
            createInviteLink: true,
          },
        });
        if (res.inviteToken) sessionStorage.setItem(`cm_new_invite_${res.meeting.id}`, res.inviteToken);
        sessionStorage.setItem(`cm_open_wb_${res.meeting.id}`, '1');
        await enterRoom(res.meeting.id);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    container.querySelectorAll('[data-mtg-tab]').forEach((b) => {
      b.addEventListener('click', () => { activeTab = b.getAttribute('data-mtg-tab'); draw(); });
    });

    container.querySelectorAll('[data-copy-code]').forEach((b) => {
      b.addEventListener('click', () => {
        const code = b.getAttribute('data-copy-code');
        navigator.clipboard?.writeText(code);
        showToast(`Room code ${code} copied.`);
      });
    });

    container.querySelectorAll('[data-enter-room]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await enterRoom(btn.getAttribute('data-enter-room'));
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelectorAll('[data-play-rec]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rId = btn.getAttribute('data-play-rec');
        const rTitle = btn.getAttribute('data-rec-title');
        const backdrop = document.createElement('div');
        backdrop.className = 'modal-backdrop';
        backdrop.innerHTML = `
          <div class="modal-card" style="max-width:760px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
              <h2 style="margin:0;font-size:18px;">${esc(rTitle)}</h2>
              <button type="button" class="btn btn-ghost btn-sm" id="close-rec-modal">✕</button>
            </div>
            <video controls autoplay style="width:100%;border-radius:8px;background:#0B0B0F;" src="/api/recordings/${encodeURIComponent(rId)}/stream"></video>
          </div>
        `;
        document.body.appendChild(backdrop);
        backdrop.querySelector('#close-rec-modal').addEventListener('click', () => backdrop.remove());
        backdrop.addEventListener('click', (ev) => { if (ev.target === backdrop) backdrop.remove(); });
      });
    });

    container.querySelectorAll('[data-del-rec]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const rId = btn.getAttribute('data-del-rec');
        try {
          await apiFetch(`/api/recordings/${encodeURIComponent(rId)}`, { method: 'DELETE' });
          showToast('Recording deleted from private storage.');
          renderMeetingsPage(container, ctx);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    if (modalMode) drawModal();
  }

  draw();
}
