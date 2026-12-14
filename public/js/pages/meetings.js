import { apiFetch, esc, formatBytes, formatDateTime, renderThemeToggleBtn, showToast } from '../api.js';
import { renderIcon } from '../components/logo.js';

export async function renderMeetingsPage(container, ctx) {
  const { user, navigate, query } = ctx;
  const isStaff = user.role === 'instructor' || user.role === 'admin';
  container.innerHTML = `<div class="card"><div class="boot-spinner"></div><p>Loading meetings hub…</p></div>`;

  let [mtgData, recData, iceData] = await Promise.all([
    apiFetch('/api/meetings'),
    apiFetch('/api/recordings'),
    apiFetch('/api/meetings/ice-config'),
  ]);

  let activeTab = 'upcoming'; // 'upcoming' | 'previous' | 'recordings'
  let modalMode = query.get('create') === '1' && isStaff ? 'create' : null; // null | 'create' | 'schedule' | 'join' | 'invite' | 'edit' | 'passcode'
  let modalPayload = null;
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

  function formatZoomId(code) {
    const clean = String(code || '').replace(/[^A-Za-z0-9]/g, '');
    if (/^\d{9,11}$/.test(clean)) {
      return `${clean.slice(0, 3)} ${clean.slice(3, 6)} ${clean.slice(6)}`;
    }
    return String(code || '—');
  }

  function buildZoomInvitationText(m, inviteUrl) {
    const when = m.scheduled_start ? formatDateTime(m.scheduled_start) : 'Instant / Live Session';
    const lines = [
      `${m.host_name || user.name} is inviting you to a scheduled Celestial Meet (Zoom) meeting.`,
      '',
      `Topic: ${m.title}`,
      `Time: ${when}`,
      '',
      'Join Celestial Meet Meeting',
      inviteUrl,
      '',
      `Meeting ID: ${formatZoomId(m.room_code)}`,
    ];
    if (m.passcode) lines.push(`Passcode: ${m.passcode}`);
    return lines.join('\n');
  }

  async function enterRoom(meetingIdOrCode, passcode = '') {
    try {
      const joined = await apiFetch(`/api/meetings/${encodeURIComponent(meetingIdOrCode)}/join`, {
        method: 'POST',
        json: passcode ? { passcode } : {},
      });
      sessionStorage.setItem(`cm_ticket_${joined.meetingId}`, JSON.stringify(joined));
      stopClock();
      navigate(`/app/room/${encodeURIComponent(joined.meetingId)}`);
    } catch (err) {
      if (String(err.message || '').toLowerCase().includes('passcode')) {
        modalMode = 'passcode';
        modalPayload = { meetingIdOrCode };
        drawModal();
        showToast(err.message, 'error');
        return;
      }
      throw err;
    }
  }

  async function joinByCodeOrInvite(rawVal, passcode = '') {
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
    await enterRoom(val.toUpperCase(), passcode);
    return true;
  }

  function openModal(mode, payload = null) {
    modalMode = mode;
    modalPayload = payload;
    drawModal();
  }

  function closeModal() {
    modalMode = null;
    modalPayload = null;
    document.getElementById('mtg-studio-modal')?.remove();
  }

  async function refreshAllMeetings() {
    [mtgData, recData] = await Promise.all([
      apiFetch('/api/meetings'),
      apiFetch('/api/recordings'),
    ]);
    draw();
  }

  function drawModal() {
    document.getElementById('mtg-studio-modal')?.remove();
    if (!modalMode) return;

    const backdrop = document.createElement('div');
    backdrop.id = 'mtg-studio-modal';
    backdrop.className = 'modal-backdrop';

    const bindModalClose = () => {
      const close = () => { document.removeEventListener('keydown', onEsc); closeModal(); };
      const onEsc = (e) => { if (e.key === 'Escape') close(); };
      document.addEventListener('keydown', onEsc);
      backdrop.querySelector('#close-mtg-modal')?.addEventListener('click', close);
      backdrop.querySelector('#cancel-mtg-modal')?.addEventListener('click', close);
      backdrop.addEventListener('click', (ev) => { if (ev.target === backdrop) close(); });
      return close;
    };

    if (modalMode === 'passcode' && modalPayload) {
      backdrop.innerHTML = `
        <div class="modal-card" style="max-width:440px;" role="dialog" aria-modal="true" aria-labelledby="mtg-pass-title">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
            <div>
              <span class="badge badge-blue">Security Verification</span>
              <h2 id="mtg-pass-title" style="margin:6px 0 0;font-size:20px;">Enter Meeting Passcode</h2>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" id="close-mtg-modal" aria-label="Close">✕</button>
          </div>
          <form id="modal-passcode-form" class="form-grid">
            <div class="field">
              <label for="modal-passcode-inp">Passcode</label>
              <input id="modal-passcode-inp" class="input" required placeholder="Enter meeting passcode" />
            </div>
            <div style="display:flex;gap:10px;justify-content:flex-end;">
              <button type="button" class="btn btn-secondary" id="cancel-mtg-modal">Cancel</button>
              <button type="submit" class="btn btn-primary">Join Meeting</button>
            </div>
          </form>
        </div>
      `;
      document.body.appendChild(backdrop);
      const close = bindModalClose();
      backdrop.querySelector('#modal-passcode-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const pass = backdrop.querySelector('#modal-passcode-inp').value.trim();
          close();
          await enterRoom(modalPayload.meetingIdOrCode, pass);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      return;
    }

    if (modalMode === 'join') {
      backdrop.innerHTML = `
        <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="mtg-join-title">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
            <div>
              <span class="badge badge-blue">Join Meeting</span>
              <h2 id="mtg-join-title" style="margin:6px 0 0;font-size:20px;">Meeting ID or Personal Link</h2>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" id="close-mtg-modal" aria-label="Close">✕</button>
          </div>
          <form id="modal-join-form" class="form-grid">
            <div class="field">
              <label for="modal-join-input">Meeting ID or Invite Link</label>
              <input id="modal-join-input" class="input" required placeholder="e.g. 842 910 3472, CS30-LIVE, or https://.../join/..." />
              <span class="hint">Enter the 10-digit Meeting ID (with or without spaces), room code, or invite URL.</span>
            </div>
            <div class="field">
              <label for="modal-join-passcode">Meeting Passcode</label>
              <input id="modal-join-passcode" class="input" placeholder="6-digit passcode (if required by host)" />
            </div>
            <div style="display:flex;gap:10px;justify-content:flex-end;">
              <button type="button" class="btn btn-secondary" id="cancel-mtg-modal">Cancel</button>
              <button type="submit" class="btn btn-primary">Join</button>
            </div>
          </form>
        </div>
      `;
      document.body.appendChild(backdrop);
      const close = bindModalClose();
      backdrop.querySelector('#modal-join-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const codeOrLink = backdrop.querySelector('#modal-join-input').value;
          const pass = backdrop.querySelector('#modal-join-passcode').value.trim();
          close();
          await joinByCodeOrInvite(codeOrLink, pass);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      return;
    }

    if (modalMode === 'invite' && modalPayload) {
      const { meeting, inviteToken } = modalPayload;
      let storedTok = inviteToken || sessionStorage.getItem(`cm_new_invite_${meeting.id}`) || '';
      let inviteUrl = storedTok
        ? `${window.location.origin}/join/${encodeURIComponent(storedTok)}`
        : `${window.location.origin}/app/room/${encodeURIComponent(meeting.id)}`;
      let fullInvite = buildZoomInvitationText(meeting, inviteUrl);

      backdrop.innerHTML = `
        <div class="modal-card" style="max-width:580px;" role="dialog" aria-modal="true" aria-labelledby="mtg-inv-title">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
            <div>
              <span class="badge badge-blue">Zoom-Style Meeting Invite</span>
              <h2 id="mtg-inv-title" style="margin:6px 0 0;font-size:20px;">Copy Invitation &amp; Ring Participants</h2>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" id="close-mtg-modal" aria-label="Close">✕</button>
          </div>
          <div class="card" style="background:var(--cm-bg);padding:14px;margin-bottom:14px;">
            <pre id="inv-preview-text" style="margin:0;white-space:pre-wrap;font-family:var(--cm-font);font-size:13px;line-height:1.5;color:var(--cm-text);">${esc(fullInvite)}</pre>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:space-between;align-items:center;margin-bottom:14px;">
            <button type="button" class="btn btn-secondary btn-sm" id="inv-gen-fresh-btn">+ Generate Fresh Invite Link</button>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn btn-secondary btn-sm" id="inv-copy-link-btn">Copy Join Link</button>
              <button type="button" class="btn btn-primary btn-sm" id="inv-copy-full-btn">Copy Full Invitation</button>
            </div>
          </div>
          <div class="card" style="padding:12px;border:1px solid var(--cm-border);background:var(--cm-bg-soft, var(--cm-bg));">
            <div style="font-size:12.5px;font-weight:700;margin-bottom:8px;">Call / Ring Someone Directly (Zoom Ringtone)</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
              <select id="inv-ring-user" class="input" style="flex:1;min-width:180px;">
                <option value="">Loading directory…</option>
              </select>
              <button type="button" class="btn btn-secondary btn-sm" id="inv-ring-audio-btn">Ring Audio</button>
              <button type="button" class="btn btn-primary btn-sm" id="inv-ring-video-btn">Ring Video</button>
            </div>
          </div>
        </div>
      `;
      document.body.appendChild(backdrop);
      bindModalClose();

      const updateInviteDisplay = (tok) => {
        storedTok = tok;
        sessionStorage.setItem(`cm_new_invite_${meeting.id}`, tok);
        inviteUrl = `${window.location.origin}/join/${encodeURIComponent(tok)}`;
        fullInvite = buildZoomInvitationText(meeting, inviteUrl);
        const pre = backdrop.querySelector('#inv-preview-text');
        if (pre) pre.textContent = fullInvite;
      };

      if (!storedTok && isStaff && meeting.status !== 'ended') {
        apiFetch(`/api/meetings/${encodeURIComponent(meeting.id)}/invites`, {
          method: 'POST',
          json: { label: 'Zoom Invite Link', expiresInHours: 72, allowGuests: Boolean(meeting.allow_guests) },
        }).then((invRes) => {
          if (invRes?.token && backdrop.isConnected) updateInviteDisplay(invRes.token);
        }).catch(() => {});
      }

      apiFetch('/api/auth/users-directory').then((uRes) => {
        const sel = backdrop.querySelector('#inv-ring-user');
        if (!sel) return;
        const others = (uRes?.users || []).filter((u) => u.id !== user.id);
        sel.innerHTML = others.length
          ? others.map((u) => `<option value="${esc(u.id)}">${esc(u.name)} (${esc(u.role)})</option>`).join('')
          : '<option value="">No other active users</option>';
      }).catch(() => {});

      const sendRing = async (callMode) => {
        const targetId = backdrop.querySelector('#inv-ring-user')?.value;
        if (!targetId) { showToast('Select a user to ring.', 'error'); return; }
        try {
          await apiFetch(`/api/meetings/${encodeURIComponent(meeting.id)}/ring`, {
            method: 'POST',
            json: { targetUserId: targetId, callMode },
          });
          showToast(`Ringing participant (${callMode} call)…`);
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
      backdrop.querySelector('#inv-ring-audio-btn')?.addEventListener('click', () => sendRing('audio'));
      backdrop.querySelector('#inv-ring-video-btn')?.addEventListener('click', () => sendRing('video'));

      backdrop.querySelector('#inv-copy-link-btn').addEventListener('click', () => {
        navigator.clipboard?.writeText(inviteUrl);
        showToast('Join link copied to clipboard.');
      });
      backdrop.querySelector('#inv-copy-full-btn').addEventListener('click', () => {
        navigator.clipboard?.writeText(fullInvite);
        showToast('Full meeting invitation copied.');
      });
      backdrop.querySelector('#inv-gen-fresh-btn').addEventListener('click', async () => {
        try {
          const invRes = await apiFetch(`/api/meetings/${encodeURIComponent(meeting.id)}/invites`, {
            method: 'POST',
            json: { label: 'Room Invite Link', expiresInHours: 72, allowGuests: Boolean(meeting.allow_guests) },
          });
          updateInviteDisplay(invRes.token);
          showToast('New hashed invite link generated.');
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      return;
    }

    if (modalMode === 'edit' && modalPayload) {
      const m = modalPayload;
      backdrop.innerHTML = `
        <div class="modal-card" style="max-width:620px;" role="dialog" aria-modal="true" aria-labelledby="mtg-edit-title">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
            <div>
              <span class="badge badge-blue">Zoom Room Settings · ${esc(m.room_code)}</span>
              <h2 id="mtg-edit-title" style="margin:6px 0 0;font-size:20px;">${esc(m.title)}</h2>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" id="close-mtg-modal" aria-label="Close">✕</button>
          </div>
          <form id="modal-edit-mtg-form" class="form-grid">
            <div class="form-row">
              <div class="field">
                <label for="ed-passcode">Passcode (blank = none)</label>
                <input id="ed-passcode" class="input" value="${esc(m.passcode || '')}" placeholder="e.g. 849201" maxlength="24" />
              </div>
              <div class="field">
                <label for="ed-audio">Audio Options</label>
                <select id="ed-audio" class="select">
                  <option value="both" ${(m.audio_mode || 'both') === 'both' ? 'selected' : ''}>Computer &amp; Phone Audio</option>
                  <option value="computer" ${m.audio_mode === 'computer' ? 'selected' : ''}>Computer Audio Only</option>
                  <option value="phone" ${m.audio_mode === 'phone' ? 'selected' : ''}>Telephone / Dial-In</option>
                </select>
              </div>
            </div>
            <div class="form-row">
              <div class="field">
                <label for="ed-autorec">Auto-Recording</label>
                <select id="ed-autorec" class="select">
                  <option value="none" ${(m.auto_record_mode || 'none') === 'none' ? 'selected' : ''}>Off</option>
                  <option value="local" ${m.auto_record_mode === 'local' ? 'selected' : ''}>On the local computer</option>
                  <option value="cloud" ${m.auto_record_mode === 'cloud' ? 'selected' : ''}>In Celestial Cloud</option>
                </select>
              </div>
              <div class="field" style="justify-content:end;padding-bottom:6px;">
                <label class="checkbox-row"><input type="checkbox" id="ed-waiting" ${m.waiting_room_enabled ? 'checked' : ''} /> Waiting Room</label>
              </div>
            </div>
            <div class="card" style="background:var(--cm-bg);padding:12px;">
              <strong style="font-size:12.5px;display:block;margin-bottom:8px;">Participant Controls &amp; Host/Co-Host Privileges</strong>
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:8px;font-size:13px;">
                <label class="checkbox-row"><input type="checkbox" id="ed-host-vid" ${Number(m.host_video_on ?? 1) ? 'checked' : ''} /> Host Video On</label>
                <label class="checkbox-row"><input type="checkbox" id="ed-part-vid" ${Number(m.participant_video_on ?? 1) ? 'checked' : ''} /> Participant Video On</label>
                <label class="checkbox-row"><input type="checkbox" id="ed-mute-entry" ${Number(m.mute_upon_entry ?? 1) ? 'checked' : ''} /> Mute Upon Entry</label>
                <label class="checkbox-row"><input type="checkbox" id="ed-jbh" ${Number(m.allow_join_before_host) ? 'checked' : ''} /> Allow Join Before Host</label>
                <label class="checkbox-row"><input type="checkbox" id="ed-guests" ${m.allow_guests ? 'checked' : ''} /> Allow Guest Links</label>
                <label class="checkbox-row"><input type="checkbox" id="ed-perm-share" ${Number(m.allow_participant_share) ? 'checked' : ''} /> Allow Participants Share</label>
                <label class="checkbox-row"><input type="checkbox" id="ed-perm-rec" ${Number(m.allow_participant_record) ? 'checked' : ''} /> Allow Participants Record</label>
                <label class="checkbox-row"><input type="checkbox" id="ed-perm-wb" ${Number(m.allow_participant_whiteboard) ? 'checked' : ''} /> Allow Whiteboard Annotate</label>
              </div>
            </div>
            <div style="display:flex;justify-content:flex-end;gap:10px;">
              <button type="button" class="btn btn-secondary" id="cancel-mtg-modal">Cancel</button>
              <button type="submit" class="btn btn-primary">Save Settings</button>
            </div>
          </form>
        </div>
      `;
      document.body.appendChild(backdrop);
      const close = bindModalClose();
      backdrop.querySelector('#modal-edit-mtg-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await apiFetch(`/api/meetings/${encodeURIComponent(m.id)}/settings`, {
            method: 'PATCH',
            json: {
              passcode: backdrop.querySelector('#ed-passcode').value.trim(),
              audioMode: backdrop.querySelector('#ed-audio').value,
              autoRecordMode: backdrop.querySelector('#ed-autorec').value,
              waitingRoomEnabled: backdrop.querySelector('#ed-waiting').checked,
              hostVideoOn: backdrop.querySelector('#ed-host-vid').checked,
              participantVideoOn: backdrop.querySelector('#ed-part-vid').checked,
              muteUponEntry: backdrop.querySelector('#ed-mute-entry').checked,
              allowJoinBeforeHost: backdrop.querySelector('#ed-jbh').checked,
              allowGuests: backdrop.querySelector('#ed-guests').checked,
              allowParticipantShare: backdrop.querySelector('#ed-perm-share').checked,
              allowParticipantRecord: backdrop.querySelector('#ed-perm-rec').checked,
              allowParticipantWhiteboard: backdrop.querySelector('#ed-perm-wb').checked,
            },
          });
          close();
          showToast('Meeting settings updated.');
          await refreshAllMeetings();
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
    const defaultPasscode = String(Math.floor(100000 + Math.random() * 900000));

    backdrop.innerHTML = `
      <div class="modal-card" style="max-width:700px;" role="dialog" aria-modal="true" aria-labelledby="mtg-create-title">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
          <div>
            <span class="badge ${isSchedule ? 'badge-blue' : 'badge-red'}">${isSchedule ? 'Schedule Meeting' : 'New Meeting'}</span>
            <h2 id="mtg-create-title" style="margin:6px 0 0;font-size:20px;">${isSchedule ? 'Schedule a Meeting' : 'Start a New Meeting'}</h2>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="close-mtg-modal" aria-label="Close">✕</button>
        </div>

        <form id="modal-create-mtg-form" class="form-grid">
          <div class="form-row">
            <div class="field">
              <label for="cm-topic">Meeting Topic</label>
              <input id="cm-topic" class="input" required minlength="2" placeholder="e.g. CS 301 Live Lecture &amp; Review" />
            </div>
            <div class="field">
              <label for="cm-mode">Launch Mode</label>
              <select id="cm-mode" class="select">
                <option value="instant" ${!isSchedule ? 'selected' : ''}>Start Immediately</option>
                <option value="scheduled" ${isSchedule ? 'selected' : ''}>Schedule for Later (+ Calendar)</option>
              </select>
            </div>
          </div>

          <div class="field">
            <label for="cm-desc">Description / Agenda</label>
            <input id="cm-desc" class="input" placeholder="Optional agenda or meeting notes…" />
          </div>

          <div id="cm-schedule-fields" class="form-row" style="display:${isSchedule ? 'grid' : 'none'};">
            <div class="field">
              <label for="cm-when">Start Date &amp; Time (${esc(localTz)})</label>
              <input id="cm-when" class="input" type="datetime-local" value="${toLocalInputVal(defaultStart)}" />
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
            <div class="field" style="justify-content:end;padding-bottom:6px;">
              <label class="checkbox-row"><input type="checkbox" id="cm-sync-cal" checked /> Sync to Calendar</label>
            </div>
          </div>

          <div class="card" style="background:var(--cm-bg);padding:14px;">
            <strong style="font-size:13px;display:block;margin-bottom:10px;">Security &amp; Passcode (Zoom Model)</strong>
            <div class="form-row" style="align-items:center;">
              <label class="checkbox-row"><input type="checkbox" id="cm-use-passcode" checked /> Require Passcode</label>
              <div class="field">
                <input id="cm-passcode" class="input" value="${defaultPasscode}" placeholder="Passcode (6 digits)" maxlength="24" />
              </div>
            </div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px;margin-top:10px;font-size:13px;">
              <label class="checkbox-row"><input type="checkbox" id="cm-waiting" ${isSchedule ? 'checked' : ''} /> Waiting Room</label>
              <label class="checkbox-row"><input type="checkbox" id="cm-guests" checked /> Allow Guest Invite Links</label>
              <label class="checkbox-row"><input type="checkbox" id="cm-invite" checked /> Generate Join Link</label>
            </div>
          </div>

          <div class="form-row">
            <div class="card" style="background:var(--cm-bg);padding:12px;">
              <strong style="font-size:12.5px;display:block;margin-bottom:8px;">Video &amp; Audio</strong>
              <div style="display:flex;flex-direction:column;gap:8px;font-size:13px;">
                <label class="checkbox-row"><input type="checkbox" id="cm-host-vid" checked /> Host Video: On</label>
                <label class="checkbox-row"><input type="checkbox" id="cm-part-vid" checked /> Participant Video: On</label>
                <div class="field" style="margin-top:4px;">
                  <label for="cm-audio-mode">Audio</label>
                  <select id="cm-audio-mode" class="select">
                    <option value="both" selected>Telephone &amp; Computer Audio</option>
                    <option value="computer">Computer Audio</option>
                    <option value="phone">Telephone Only</option>
                  </select>
                </div>
              </div>
            </div>

            <div class="card" style="background:var(--cm-bg);padding:12px;">
              <strong style="font-size:12.5px;display:block;margin-bottom:8px;">Options &amp; Host Privileges</strong>
              <div style="display:flex;flex-direction:column;gap:8px;font-size:13px;">
                <label class="checkbox-row"><input type="checkbox" id="cm-jbh" /> Allow participants to join anytime</label>
                <label class="checkbox-row"><input type="checkbox" id="cm-mute-entry" checked /> Mute participants upon entry</label>
                <label class="checkbox-row"><input type="checkbox" id="cm-consent" checked /> Recording Consent Prompt</label>
                <div class="field" style="margin-top:2px;">
                  <label for="cm-auto-rec">Auto-Record Meeting</label>
                  <select id="cm-auto-rec" class="select">
                    <option value="none" selected>Off</option>
                    <option value="local">On the local computer</option>
                    <option value="cloud">In Celestial Cloud</option>
                  </select>
                </div>
              </div>
            </div>
          </div>

          <div class="card" style="background:var(--cm-bg);padding:12px;">
            <strong style="font-size:12.5px;display:block;margin-bottom:8px;">Participant Permissions (Default: Host &amp; Co-Host Only)</strong>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:8px;font-size:13px;">
              <label class="checkbox-row"><input type="checkbox" id="cm-perm-share" /> Allow Screen Share</label>
              <label class="checkbox-row"><input type="checkbox" id="cm-perm-rec" /> Allow Recording</label>
              <label class="checkbox-row"><input type="checkbox" id="cm-perm-wb" /> Allow Whiteboard Annotate</label>
            </div>
          </div>

          <div class="card-soft-blue" style="font-size:12.5px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <span><strong>✓ Automatic Attendance Preserved:</strong> Join &amp; departure timestamps log automatically to Attendance Tracker.</span>
          </div>

          <div style="display:flex;justify-content:flex-end;gap:10px;padding-top:4px;">
            <button type="button" class="btn btn-secondary" id="cancel-mtg-modal">Cancel</button>
            <button type="submit" class="btn btn-primary">${isSchedule ? 'Save &amp; Generate Invite' : 'Start Meeting'}</button>
          </div>
        </form>
      </div>
    `;

    document.body.appendChild(backdrop);
    const close = bindModalClose();

    const modeSel = backdrop.querySelector('#cm-mode');
    const schBox = backdrop.querySelector('#cm-schedule-fields');
    modeSel.addEventListener('change', () => {
      schBox.style.display = modeSel.value === 'scheduled' ? 'grid' : 'none';
    });

    const usePassCb = backdrop.querySelector('#cm-use-passcode');
    const passInp = backdrop.querySelector('#cm-passcode');
    usePassCb.addEventListener('change', () => {
      passInp.disabled = !usePassCb.checked;
      if (usePassCb.checked && !passInp.value.trim()) {
        passInp.value = String(Math.floor(100000 + Math.random() * 900000));
      }
    });

    backdrop.querySelector('#modal-create-mtg-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const isSched = modeSel.value === 'scheduled';
      const title = backdrop.querySelector('#cm-topic').value;
      const description = backdrop.querySelector('#cm-desc').value;
      const durationMins = Number(backdrop.querySelector('#cm-dur')?.value || 60);
      const startIso = isSched ? new Date(backdrop.querySelector('#cm-when').value).toISOString() : undefined;
      const endIso = isSched ? new Date(Date.parse(startIso) + durationMins * 60_000).toISOString() : undefined;
      const requirePasscode = usePassCb.checked;
      const passcodeVal = requirePasscode ? passInp.value.trim() : '';

      try {
        const res = await apiFetch('/api/meetings', {
          method: 'POST',
          json: {
            title,
            description,
            waitingRoomEnabled: backdrop.querySelector('#cm-waiting').checked,
            allowGuests: backdrop.querySelector('#cm-guests').checked,
            recordingConsentRequired: backdrop.querySelector('#cm-consent').checked,
            requirePasscode,
            passcode: passcodeVal,
            hostVideoOn: backdrop.querySelector('#cm-host-vid').checked,
            participantVideoOn: backdrop.querySelector('#cm-part-vid').checked,
            audioMode: backdrop.querySelector('#cm-audio-mode').value,
            allowJoinBeforeHost: backdrop.querySelector('#cm-jbh').checked,
            muteUponEntry: backdrop.querySelector('#cm-mute-entry').checked,
            autoRecordMode: backdrop.querySelector('#cm-auto-rec').value,
            allowParticipantShare: backdrop.querySelector('#cm-perm-share').checked,
            allowParticipantRecord: backdrop.querySelector('#cm-perm-rec').checked,
            allowParticipantWhiteboard: backdrop.querySelector('#cm-perm-wb').checked,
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
          await refreshAllMeetings();
          openModal('invite', { meeting: { ...res.meeting, host_name: user.name }, inviteToken: res.inviteToken });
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

    const now = new Date();
    const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const dateStr = now.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });

    container.innerHTML = `
      <header class="cm-home-top" style="margin-bottom:14px;">
        <div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1;">
          <button type="button" class="cm-icon-circle-btn cm-mob-only-btn" id="mtg-back-home" aria-label="Back to Home">
            ${renderIcon('chevronLeft', 18)}
          </button>
          <div style="min-width:0;">
            <h1 style="margin:0;font-size:21px;font-weight:800;letter-spacing:-0.02em;">Meetings</h1>
            <p style="margin:2px 0 0;font-size:12.5px;color:var(--cm-text-muted);" id="mtg-live-clock">${esc(timeStr)} · ${esc(dateStr)} · Auto-Attendance</p>
          </div>
        </div>
        <div class="cm-home-actions">
          ${isStaff
            ? `<button type="button" class="btn btn-primary btn-sm cm-pill-btn" id="hub-new-meeting">+ New Meeting</button>`
            : `<button type="button" class="btn btn-primary btn-sm cm-pill-btn" id="hub-join-tile-primary">Join Room</button>`}
          ${renderThemeToggleBtn({ extraClass: 'cm-mob-only-btn' })}
        </div>
      </header>

      ${isStaff ? `
        <div class="cm-chip-rail cm-chip-wrap" style="margin-bottom:12px;" aria-label="Meeting quick actions">
          <button type="button" class="cm-chip active-blue" id="hub-quick-new-shortcut">New Meeting</button>
          <button type="button" class="cm-chip" id="hub-join-meeting">Join with Code</button>
          <button type="button" class="cm-chip" id="hub-schedule-meeting">Schedule Meeting</button>
          <button type="button" class="cm-chip" id="hub-share-room">Share Screen</button>
        </div>
      ` : ''}

      <div class="cm-search-row">
        <button type="button" class="cm-filter-pill-btn ${showQuickTools ? 'active' : ''}" id="mtg-filters-toggle">
          ${renderIcon('sliders', 16)}
          <span>${isStaff ? 'Join / Filters' : 'Join with ID'}</span>
        </button>
        <div class="cm-search-pill">
          <span class="cm-search-pill-icon">${renderIcon('search', 18)}</span>
          <input id="mtg-search-input" class="cm-pill-input" placeholder="Search classes, room IDs, or hosts…" value="${esc(searchQuery)}" aria-label="Search meetings" />
          ${searchQuery ? `<button type="button" class="cm-search-clear-btn" id="mtg-search-clear" aria-label="Clear search">✕</button>` : ''}
        </div>
      </div>

      <div class="mtg-section-tabs" role="tablist" aria-label="Meeting sections">
        <button type="button" role="tab" aria-selected="${activeTab === 'upcoming'}" class="cm-chip ${activeTab === 'upcoming' ? 'active' : ''}" data-mtg-tab="upcoming">
          Live &amp; Upcoming (${activeMeetings.length})
        </button>
        <button type="button" role="tab" aria-selected="${activeTab === 'previous'}" class="cm-chip ${activeTab === 'previous' ? 'active' : ''}" data-mtg-tab="previous">
          Previous (${endedMeetings.length})
        </button>
        <button type="button" role="tab" aria-selected="${activeTab === 'recordings'}" class="cm-chip ${activeTab === 'recordings' ? 'active' : ''}" data-mtg-tab="recordings">
          Recordings (${filteredRecordings.length})
        </button>
      </div>

      ${showQuickTools ? `
        <section class="card" style="border-radius:18px;margin-bottom:18px;padding:16px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
            <strong style="font-size:14px;">Quick Join by Meeting ID, Room Code or Invite URL</strong>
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
            ? `<div class="empty-state">No active or upcoming rooms match. ${isStaff ? 'Tap "+ New Meeting" or "Schedule Meeting" above.' : 'Tap "Join Room" above.'}</div>`
            : `<div class="cm-visual-grid-2">
                ${activeMeetings.map((m) => {
                  const isLive = m.status === 'live';
                  const tone = isLive ? 'tone-red' : 'tone-blue';
                  const canManage = isStaff && (user.role === 'admin' || m.host_id === user.id);
                  return `
                    <article class="cm-visual-card" style="cursor:default;">
                      <div class="cm-visual-cover ${tone}" data-enter-room="${esc(m.id)}" style="cursor:pointer;">
                        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                          <span class="badge ${isLive ? 'badge-red' : 'badge-neutral'}" style="font-size:10px;background:rgba(255,255,255,0.2);color:#fff;">
                            ${isLive ? '<span class="pulse-dot" style="background:#fff;"></span> LIVE' : 'SCHEDULED'}
                          </span>
                          <code style="background:rgba(11,11,15,0.45);color:#fff;padding:2px 7px;border-radius:999px;font-size:11px;">${esc(m.room_code)}</code>
                        </div>
                        <div>
                          <div style="font-size:12px;opacity:0.95;font-weight:600;">Host: ${esc(m.host_name)}</div>
                          <div style="font-size:11px;opacity:0.85;">
                            ${m.active_participants} inside · ${m.waiting_room_enabled ? 'Waiting Room' : 'Direct'}${m.passcode ? ' · Passcode' : ''}
                          </div>
                        </div>
                      </div>
                      <div class="cm-visual-bar" style="flex-direction:column;align-items:stretch;gap:8px;">
                        <div class="cm-visual-bar-title">${esc(m.title)}</div>
                        <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;flex-wrap:wrap;">
                          <div style="display:flex;gap:4px;">
                            <button type="button" class="btn btn-ghost btn-sm" style="color:var(--cm-text-muted);padding:3px 7px;font-size:11px;" data-copy-code="${esc(m.room_code)}">Code</button>
                            ${canManage ? `<button type="button" class="btn btn-ghost btn-sm" style="color:var(--cm-blue);padding:3px 7px;font-size:11px;" data-copy-invite="${esc(m.id)}">Invite</button>` : ''}
                            ${canManage ? `<button type="button" class="btn btn-ghost btn-sm" style="color:var(--cm-text-muted);padding:3px 7px;font-size:11px;" data-edit-mtg="${esc(m.id)}">Settings</button>` : ''}
                          </div>
                          <button type="button" class="btn btn-primary btn-sm cm-pill-btn" style="padding:4px 12px;font-size:11.5px;" data-enter-room="${esc(m.id)}">${isLive ? 'Join' : 'Start'}</button>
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
      el.textContent = `${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} · Auto-Attendance Active`;
    }, 15_000);

    document.getElementById('mtg-back-home')?.addEventListener('click', () => { stopClock(); navigate('/app'); });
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
    document.getElementById('hub-quick-new-shortcut')?.addEventListener('click', () => openModal('create'));
    document.getElementById('hub-schedule-meeting')?.addEventListener('click', () => openModal('schedule'));
    document.getElementById('hub-join-meeting')?.addEventListener('click', () => openModal('join'));
    document.getElementById('hub-join-tile-primary')?.addEventListener('click', () => openModal('join'));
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

    container.querySelectorAll('[data-copy-invite]').forEach((b) => {
      b.addEventListener('click', () => {
        const mId = b.getAttribute('data-copy-invite');
        const meeting = mtgData.meetings.find((x) => x.id === mId);
        if (meeting) openModal('invite', { meeting });
      });
    });

    container.querySelectorAll('[data-edit-mtg]').forEach((b) => {
      b.addEventListener('click', () => {
        const mId = b.getAttribute('data-edit-mtg');
        const meeting = mtgData.meetings.find((x) => x.id === mId);
        if (meeting) openModal('edit', meeting);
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
          await refreshAllMeetings();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    if (modalMode) drawModal();
  }

  draw();
}
