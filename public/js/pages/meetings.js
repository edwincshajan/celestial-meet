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
    const activeMeetings = mtgData.meetings.filter((m) => m.status !== 'ended');
    const endedMeetings = mtgData.meetings.filter((m) => m.status === 'ended');
    const spotlight = activeMeetings[0] || null;

    const now = new Date();
    const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const dateStr = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

    container.innerHTML = `
      <div class="dash-banner" style="padding:18px 22px;margin-bottom:18px;border-top:3px solid var(--cm-blue);">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
          <div>
            <span class="badge badge-blue">LIVE VIRTUAL CLASSROOMS</span>
            <h1 style="margin:8px 0 4px;">Meetings &amp; Live Classrooms</h1>
            <p style="margin:0;color:#AEB6C4;font-size:13.5px;">Launch instant WebRTC rooms, schedule sessions, join by code, or manage private recordings.</p>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <span class="badge ${iceData.mediaStatus.turnConfigured ? 'badge-blue' : 'badge-neutral'}" style="${iceData.mediaStatus.turnConfigured ? '' : 'background:#1B1E2B;color:#CFD5E2;border:1px solid #303445;'}">TURN: ${iceData.mediaStatus.turnConfigured ? 'Configured' : 'Off'}</span>
            <span class="badge ${iceData.mediaStatus.sfuConfigured ? 'badge-blue' : 'badge-neutral'}" style="${iceData.mediaStatus.sfuConfigured ? '' : 'background:#1B1E2B;color:#CFD5E2;border:1px solid #303445;'}">SFU: ${iceData.mediaStatus.sfuConfigured ? esc(iceData.mediaStatus.sfuProvider) : 'P2P Mesh (≤6)'}</span>
          </div>
        </div>
      </div>

      <section class="mtg-hub-grid" aria-label="Meeting Launchpad">
        <div class="mtg-action-grid">
          ${isStaff ? `
            <button type="button" class="mtg-tile-btn primary-tile" id="hub-new-meeting">
              <span class="mtg-tile-icon">${renderIcon('meetings', 22)}</span>
              <div>
                <span class="mtg-tile-title">New Meeting</span>
                <span class="mtg-tile-sub">Start an instant live room with video &amp; invite link</span>
              </div>
            </button>
          ` : `
            <button type="button" class="mtg-tile-btn primary-tile" id="hub-join-tile-primary">
              <span class="mtg-tile-icon">${renderIcon('meetings', 22)}</span>
              <div>
                <span class="mtg-tile-title">Join Meeting</span>
                <span class="mtg-tile-sub">Enter a room code (e.g. CS30-LIVE) or invite link</span>
              </div>
            </button>
          `}

          ${isStaff ? `
            <button type="button" class="mtg-tile-btn dark-accent" id="hub-join-meeting">
              <span class="mtg-tile-icon">${renderIcon('rooms', 22)}</span>
              <div>
                <span class="mtg-tile-title">Join</span>
                <span class="mtg-tile-sub">Enter room code or invite link from another host</span>
              </div>
            </button>
          ` : `
            <button type="button" class="mtg-tile-btn dark-accent" id="hub-open-videos">
              <span class="mtg-tile-icon">${renderIcon('videos', 22)}</span>
              <div>
                <span class="mtg-tile-title">Video Channels</span>
                <span class="mtg-tile-sub">Browse curated lecture recordings &amp; replays</span>
              </div>
            </button>
          `}

          ${isStaff ? `
            <button type="button" class="mtg-tile-btn" id="hub-schedule-meeting">
              <span class="mtg-tile-icon">${renderIcon('calendar', 22)}</span>
              <div>
                <span class="mtg-tile-title">Schedule</span>
                <span class="mtg-tile-sub">Plan a future class &amp; sync automatically to Calendar</span>
              </div>
            </button>
          ` : `
            <button type="button" class="mtg-tile-btn" id="hub-open-calendar">
              <span class="mtg-tile-icon">${renderIcon('calendar', 22)}</span>
              <div>
                <span class="mtg-tile-title">My Schedule</span>
                <span class="mtg-tile-sub">View upcoming live classes and exam windows</span>
              </div>
            </button>
          `}

          <button type="button" class="mtg-tile-btn red-accent" id="${isStaff ? 'hub-share-room' : 'hub-open-recordings'}">
            <span class="mtg-tile-icon">${renderIcon(isStaff ? 'whiteboard' : 'videos', 22)}</span>
            <div>
              <span class="mtg-tile-title">${isStaff ? 'Share Screen' : 'Recordings'}</span>
              <span class="mtg-tile-sub">${isStaff ? 'Start live collaboration with screen share &amp; board' : 'Watch and review private session recordings'}</span>
            </div>
          </button>
        </div>

        <aside class="mtg-spotlight-card" aria-label="Next meeting spotlight">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;">
            <div>
              <div class="mtg-clock-time" id="mtg-live-clock">${esc(timeStr)}</div>
              <div class="mtg-clock-date">${esc(dateStr)}</div>
            </div>
            <span class="badge ${spotlight?.status === 'live' ? 'badge-red' : 'badge-blue'}">
              ${spotlight ? (spotlight.status === 'live' ? '<span class="pulse-dot"></span> LIVE NOW' : 'UPCOMING') : 'NO ACTIVE ROOMS'}
            </span>
          </div>

          ${spotlight ? `
            <div class="mtg-spotlight-next">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                <code style="background:#232634;color:#fff;padding:3px 8px;border-radius:6px;font-size:12px;">${esc(spotlight.room_code)}</code>
                <span style="font-size:12px;color:#9CA4B5;">${spotlight.active_participants} active · Host: ${esc(spotlight.host_name)}</span>
              </div>
              <strong style="font-size:16px;color:#fff;">${esc(spotlight.title)}</strong>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button type="button" class="btn btn-primary btn-sm" data-enter-room="${esc(spotlight.id)}">
                  ${spotlight.status === 'live' ? 'Join Live Room' : 'Enter Room'}
                </button>
                <button type="button" class="btn btn-dark btn-sm" style="border-color:#303445;" data-copy-code="${esc(spotlight.room_code)}">Copy Code</button>
              </div>
            </div>
          ` : `
            <div class="mtg-spotlight-next">
              <strong style="font-size:15px;">Your calendar is clear</strong>
              <span style="font-size:13px;color:#9CA4B5;">Enter a room code below or open Rooms to begin collaborating.</span>
            </div>
          `}

          <form id="hub-quick-join-form" style="display:flex;gap:8px;align-items:center;padding-top:10px;border-top:1px solid var(--cm-black-border);">
            <input id="hub-quick-join-input" class="lib-dark-input" style="min-width:0;padding:8px 10px;font-size:13px;" placeholder="Room code (e.g. CS30-LIVE) or invite…" aria-label="Room code or invite" required />
            <button type="submit" class="btn btn-primary btn-sm" style="flex-shrink:0;">Join</button>
          </form>
        </aside>
      </section>

      <section class="card">
        <div class="mtg-tabs-bar">
          <div class="mtg-tab-group" role="tablist" aria-label="Meeting sections">
            <button type="button" role="tab" aria-selected="${activeTab === 'upcoming'}" class="mtg-tab-btn ${activeTab === 'upcoming' ? 'active' : ''}" data-mtg-tab="upcoming">
              Live &amp; Upcoming (${activeMeetings.length})
            </button>
            <button type="button" role="tab" aria-selected="${activeTab === 'previous'}" class="mtg-tab-btn ${activeTab === 'previous' ? 'active' : ''}" data-mtg-tab="previous">
              Previous (${endedMeetings.length})
            </button>
            <button type="button" role="tab" aria-selected="${activeTab === 'recordings'}" class="mtg-tab-btn ${activeTab === 'recordings' ? 'active' : ''}" data-mtg-tab="recordings">
              Recordings (${recData.recordings.length})
            </button>
          </div>
          <span style="font-size:12.5px;color:var(--cm-text-muted);">${esc(iceData.mediaStatus.notice)}</span>
        </div>

        ${activeTab === 'upcoming' ? (
          activeMeetings.length === 0
            ? `<div class="empty-state">No active or upcoming rooms. ${isStaff ? 'Click "New Meeting" or "Schedule" above to create one.' : 'Use "Join with Code" above.'}</div>`
            : `<div class="list-stack">
                ${activeMeetings.map((m) => `
                  <div class="list-row">
                    <div style="min-width:220px;flex:1;">
                      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <span class="badge ${m.status === 'live' ? 'badge-red' : 'badge-blue'}">${m.status === 'live' ? '● LIVE' : 'WAITING'}</span>
                        <code>${esc(m.room_code)}</code>
                        ${m.is_recording ? `<span class="badge badge-red"><span class="pulse-dot"></span> REC</span>` : ''}
                        ${m.scheduled_start ? `<span style="font-size:12px;color:var(--cm-text-muted);">${esc(formatDateTime(m.scheduled_start))}</span>` : ''}
                      </div>
                      <strong style="display:block;margin-top:6px;font-size:15.5px;">${esc(m.title)}</strong>
                      <span style="font-size:12.5px;color:var(--cm-text-muted);">Host: ${esc(m.host_name)} · Active participants: ${m.active_participants}</span>
                    </div>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                      <button type="button" class="btn btn-secondary btn-sm" data-copy-code="${esc(m.room_code)}">Copy Code</button>
                      <button type="button" class="btn btn-primary btn-sm" data-enter-room="${esc(m.id)}">${m.status === 'live' ? 'Join Room' : 'Enter Room'}</button>
                    </div>
                  </div>
                `).join('')}
              </div>`
        ) : activeTab === 'previous' ? (
          endedMeetings.length === 0
            ? `<div class="empty-state">No ended meetings yet.</div>`
            : `<div class="list-stack">
                ${endedMeetings.map((m) => `
                  <div class="list-row">
                    <div>
                      <div style="display:flex;align-items:center;gap:8px;">
                        <span class="badge badge-neutral">ENDED</span>
                        <code>${esc(m.room_code)}</code>
                      </div>
                      <strong style="display:block;margin-top:4px;">${esc(m.title)}</strong>
                      <span style="font-size:12.5px;color:var(--cm-text-muted);">Host: ${esc(m.host_name)} · Ended: ${esc(formatDateTime(m.ended_at || m.created_at))}</span>
                    </div>
                  </div>
                `).join('')}
              </div>`
        ) : (
          recData.recordings.length === 0
            ? `<div class="empty-state">No recordings saved yet. Hosts can record inside any live meeting room.</div>`
            : `<div class="list-stack">
                ${recData.recordings.map((r) => `
                  <div class="list-row">
                    <div style="min-width:190px;flex:1;">
                      <strong>${esc(r.title)}</strong>
                      <div style="font-size:12.5px;color:var(--cm-text-muted);">
                        ${esc(r.meeting_title)} · ${formatBytes(r.size_bytes)} · ${r.duration_seconds}s ·
                        <span class="badge badge-neutral">${r.capture_mode === 'browser_fallback' ? 'Browser Capture' : 'Server SFU'}</span>
                      </div>
                      <div style="font-size:12px;color:var(--cm-text-muted);">${esc(formatDateTime(r.created_at))}</div>
                    </div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                      ${r.status === 'ready' ? `
                        <button type="button" class="btn btn-secondary btn-sm" data-play-rec="${esc(r.id)}" data-rec-title="${esc(r.title)}">Watch</button>
                        <a class="btn btn-secondary btn-sm" href="/api/recordings/${encodeURIComponent(r.id)}/stream?download=1">Download</a>
                      ` : `<span class="badge badge-neutral">${esc(r.status)}</span>`}
                      ${(isStaff || r.created_by === user.id) ? `<button type="button" class="btn btn-ghost btn-sm" style="color:var(--cm-red);" data-del-rec="${esc(r.id)}">Delete</button>` : ''}
                    </div>
                  </div>
                `).join('')}
              </div>`
        )}
      </section>
    `;

    clockInterval = setInterval(() => {
      const el = document.getElementById('mtg-live-clock');
      if (!el) { stopClock(); return; }
      el.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }, 15_000);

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
