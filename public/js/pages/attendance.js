import { apiFetch, esc, formatDateTime, showToast } from '../api.js';

const STATUS_META = {
  present: { label: 'Present', badge: 'badge-green' },
  late: { label: 'Late', badge: 'badge-blue' },
  excused: { label: 'Excused', badge: 'badge-neutral' },
  absent: { label: 'Absent', badge: 'badge-red' },
};

const SOURCE_LABELS = {
  auto: 'Auto-Join',
  manual: 'Manual',
  self_checkin: 'Check-In',
};

export async function renderAttendancePage(container, ctx) {
  const { user, navigate, query } = ctx;
  const isStaff = user.role === 'instructor' || user.role === 'admin';
  container.innerHTML = `<div class="card"><div class="boot-spinner"></div><p>Loading online attendance tracker…</p></div>`;

  let selectedMeetingId = query.get('meetingId') || '';
  let statusFilter = 'all';
  let searchQuery = '';

  async function loadAndDraw() {
    const qs = selectedMeetingId ? `?meetingId=${encodeURIComponent(selectedMeetingId)}` : '';
    const data = await apiFetch(`/api/attendance${qs}`);
    if (data.selectedMeetingId) selectedMeetingId = data.selectedMeetingId;

    const summary = data.summary || { total: 0, present: 0, late: 0, absent: 0, excused: 0, attended: 0, attendanceRate: 0, totalMinutes: 0 };
    const filteredRecords = (data.records || []).filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (searchQuery) {
        const hay = `${r.attendee_name || ''} ${r.attendee_email || ''} ${r.meeting_title || ''} ${r.room_code || ''} ${r.notes || ''}`.toLowerCase();
        if (!hay.includes(searchQuery.toLowerCase())) return false;
      }
      return true;
    });

    if (!isStaff) {
      const checkedInIds = new Set((data.records || []).filter((r) => r.status === 'present' || r.status === 'late').map((r) => r.meeting_id));
      container.innerHTML = `
        <div class="dash-banner" style="padding:18px 22px;margin-bottom:18px;border-top:3px solid var(--cm-blue);">
          <div>
            <span class="badge badge-blue">LEARNER ATTENDANCE RECORD</span>
            <h1 style="margin:8px 0 4px;">My Online Attendance</h1>
            <p style="margin:0;color:#AEB6C4;font-size:13.5px;">Automatic meeting join check-ins, live session check-in, and participation duration history.</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <button type="button" class="btn btn-primary btn-sm" id="att-go-meetings">Open Meetings Hub</button>
          </div>
        </div>

        <div class="stats-grid" style="margin-bottom:18px;">
          <div class="stat-card">
            <div class="stat-label">Attendance Rate</div>
            <div class="stat-value" style="color:var(--cm-blue);">${summary.attendanceRate}%</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">Present / On Time</div>
            <div class="stat-value" style="color:var(--cm-green);">${summary.present}</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">Late / Excused</div>
            <div class="stat-value">${summary.late + summary.excused}</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">Tracked Minutes</div>
            <div class="stat-value">${summary.totalMinutes}m</div>
          </div>
        </div>

        ${(data.meetings || []).length > 0 ? `
          <section class="card" style="margin-bottom:18px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
              <h2 style="margin:0;font-size:17px;">Live Sessions Check-In</h2>
              <span class="badge badge-red"><span class="pulse-dot"></span> ${data.meetings.length} Live</span>
            </div>
            <div class="list-stack">
              ${data.meetings.map((m) => {
                const isChecked = checkedInIds.has(m.id);
                return `
                  <div class="list-row">
                    <div>
                      <strong>${esc(m.title)}</strong>
                      <div style="font-size:12.5px;color:var(--cm-text-muted);">Code: <code>${esc(m.room_code)}</code> · Host: ${esc(m.host_name)}</div>
                    </div>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                      <button type="button" class="btn ${isChecked ? 'btn-secondary' : 'btn-primary'} btn-sm" data-self-checkin="${esc(m.id)}">
                        ${isChecked ? '✓ Checked In' : 'Check In Now'}
                      </button>
                      <button type="button" class="btn btn-dark btn-sm" data-enter-room="${esc(m.id)}">Enter Room</button>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </section>
        ` : ''}

        <section class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
            <h2 style="margin:0;font-size:17px;">Session Attendance History (${filteredRecords.length})</h2>
            <input id="att-search-input" class="input" style="max-width:240px;" placeholder="Filter by session or code…" value="${esc(searchQuery)}" />
          </div>
          ${filteredRecords.length === 0 ? `<div class="empty-state">No attendance records logged yet. Join or check in to a live meeting.</div>` : `
            <div class="table-scroll-wrap">
              <table class="table">
                <thead>
                  <tr>
                    <th>Session</th>
                    <th>Room Code</th>
                    <th>Status</th>
                    <th>Check-In Time</th>
                    <th>Duration</th>
                    <th>Method</th>
                  </tr>
                </thead>
                <tbody>
                  ${filteredRecords.map((r) => {
                    const meta = STATUS_META[r.status] || STATUS_META.present;
                    return `
                      <tr>
                        <td><strong>${esc(r.meeting_title || 'Meeting')}</strong></td>
                        <td><code>${esc(r.room_code || '—')}</code></td>
                        <td><span class="badge ${meta.badge}">${meta.label}</span></td>
                        <td>${r.check_in_at ? esc(formatDateTime(r.check_in_at)) : '—'}</td>
                        <td>${Number(r.duration_minutes || 0)} min</td>
                        <td><span class="badge badge-neutral">${esc(SOURCE_LABELS[r.source] || r.source)}</span></td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          `}
        </section>
      `;

      document.getElementById('att-go-meetings')?.addEventListener('click', () => navigate('/app/meetings'));
      document.getElementById('att-search-input')?.addEventListener('input', (ev) => {
        searchQuery = ev.target.value;
        loadAndDraw();
      });
      container.querySelectorAll('[data-enter-room]').forEach((b) => {
        b.addEventListener('click', () => navigate(`/app/room/${encodeURIComponent(b.getAttribute('data-enter-room'))}`));
      });
      container.querySelectorAll('[data-self-checkin]').forEach((b) => {
        b.addEventListener('click', async () => {
          try {
            await apiFetch('/api/attendance/checkin', {
              method: 'POST',
              json: { meetingId: b.getAttribute('data-self-checkin') },
            });
            showToast('Attendance checked in!');
            await loadAndDraw();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });
      return;
    }

    const activeMeeting = (data.meetings || []).find((m) => String(m.id) === String(selectedMeetingId));
    container.innerHTML = `
      <div class="dash-banner" style="padding:18px 22px;margin-bottom:18px;border-top:3px solid var(--cm-blue);">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:14px;flex-wrap:wrap;width:100%;">
          <div>
            <span class="badge badge-blue">LIVE ROLL CALL &amp; DURATION LOGS</span>
            <h1 style="margin:8px 0 4px;">Online Attendance Tracker</h1>
            <p style="margin:0;color:#AEB6C4;font-size:13.5px;">Automatic WebRTC room join/leave tracking with instant roll-call overrides and CSV reports.</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            ${activeMeeting ? `<a class="btn btn-secondary btn-sm" id="att-export-csv-btn" href="/api/attendance/export?meetingId=${encodeURIComponent(activeMeeting.id)}">Export CSV</a>` : ''}
            ${activeMeeting ? `<button type="button" class="btn btn-primary btn-sm" id="att-sync-roster-btn">Sync Class Roster</button>` : ''}
          </div>
        </div>
      </div>

      <div class="stats-grid" style="margin-bottom:18px;">
        <div class="stat-card">
          <div class="stat-label">Attendance Rate</div>
          <div class="stat-value" style="color:var(--cm-blue);">${summary.attendanceRate}%</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Present</div>
          <div class="stat-value" style="color:var(--cm-green);">${summary.present}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Late / Excused</div>
          <div class="stat-value">${summary.late + summary.excused}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Absent</div>
          <div class="stat-value" style="color:var(--cm-red);">${summary.absent}</div>
        </div>
      </div>

      <section class="card" style="margin-bottom:18px;">
        <div style="display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap;">
          <div class="field" style="flex:1;min-width:220px;">
            <label for="att-meeting-select">Session</label>
            <select id="att-meeting-select" class="select">
              ${(data.meetings || []).map((m) => `
                <option value="${esc(m.id)}" ${String(m.id) === String(selectedMeetingId) ? 'selected' : ''}>
                  ${esc(m.title)} (${esc(m.room_code)} · ${esc(m.status.toUpperCase())})
                </option>
              `).join('')}
            </select>
          </div>
          <div class="field" style="flex:1;min-width:200px;">
            <label for="att-search-input">Search Attendee</label>
            <input id="att-search-input" class="input" placeholder="Search name, email, or note…" value="${esc(searchQuery)}" />
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;" role="tablist" aria-label="Attendance status filter">
            ${[
              ['all', `All (${summary.total})`],
              ['present', `Present (${summary.present})`],
              ['late', `Late (${summary.late})`],
              ['absent', `Absent (${summary.absent})`],
              ['excused', `Excused (${summary.excused})`],
            ].map(([val, lbl]) => `
              <button type="button" class="btn ${statusFilter === val ? 'btn-primary' : 'btn-secondary'} btn-sm" data-att-filter="${val}">${lbl}</button>
            `).join('')}
          </div>
        </div>

        <form id="att-mark-form" class="form-row" style="align-items:end;margin-top:16px;padding-top:14px;border-top:1px solid var(--cm-border);">
          <div class="field"><label for="att-add-name">Attendee Name</label><input id="att-add-name" class="input" required placeholder="e.g. Jordan Lee" /></div>
          <div class="field"><label for="att-add-email">Email (optional)</label><input id="att-add-email" class="input" type="email" placeholder="jordan@celestialmeet.edu" /></div>
          <div class="field">
            <label for="att-add-status">Status</label>
            <select id="att-add-status" class="select">
              <option value="present">Present</option>
              <option value="late">Late</option>
              <option value="excused">Excused</option>
              <option value="absent">Absent</option>
            </select>
          </div>
          <div class="field"><label for="att-add-notes">Note</label><input id="att-add-notes" class="input" placeholder="Optional roll-call note" /></div>
          <button type="submit" class="btn btn-primary" style="justify-self:start;">Save Entry</button>
        </form>
      </section>

      <section class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
          <h2 style="margin:0;font-size:17px;">Session Roster (${filteredRecords.length})</h2>
          ${activeMeeting ? `<button type="button" class="btn btn-dark btn-sm" id="att-open-room-btn">Open Room (${esc(activeMeeting.room_code)})</button>` : ''}
        </div>
        ${filteredRecords.length === 0 ? `<div class="empty-state">No attendance rows match this filter. Click Sync Class Roster or add an attendee above.</div>` : `
          <div class="table-scroll-wrap">
            <table class="table">
              <thead>
                <tr>
                  <th>Attendee</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th>Quick Mark</th>
                  <th>Check-In</th>
                  <th>Duration</th>
                  <th>Source</th>
                </tr>
              </thead>
              <tbody>
                ${filteredRecords.map((r) => {
                  const meta = STATUS_META[r.status] || STATUS_META.present;
                  return `
                    <tr>
                      <td>
                        <strong>${esc(r.attendee_name)}</strong>
                        ${r.attendee_email ? `<div style="font-size:12px;color:var(--cm-text-muted);">${esc(r.attendee_email)}</div>` : ''}
                        ${r.notes ? `<div style="font-size:11.5px;color:var(--cm-blue);">${esc(r.notes)}</div>` : ''}
                      </td>
                      <td><span class="badge badge-neutral">${esc(r.attendee_role)}</span></td>
                      <td><span class="badge ${meta.badge}">${meta.label}</span></td>
                      <td>
                        <div style="display:flex;gap:4px;flex-wrap:nowrap;">
                          ${['present', 'late', 'absent', 'excused'].map((st) => `
                            <button
                              type="button"
                              class="btn ${r.status === st ? 'btn-primary' : 'btn-secondary'} btn-sm"
                              style="padding:3px 7px;font-size:11px;"
                              data-quick-mark="${st}"
                              data-att-name="${esc(r.attendee_name)}"
                              data-att-email="${esc(r.attendee_email || '')}"
                              data-att-role="${esc(r.attendee_role || 'learner')}"
                              data-att-uid="${esc(r.user_id || '')}"
                            >${STATUS_META[st].label}</button>
                          `).join('')}
                        </div>
                      </td>
                      <td>${r.check_in_at ? esc(formatDateTime(r.check_in_at)) : '—'}</td>
                      <td>${Number(r.duration_minutes || 0)} min</td>
                      <td><span class="badge badge-neutral">${esc(SOURCE_LABELS[r.source] || r.source)}</span></td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        `}
      </section>
    `;

    document.getElementById('att-meeting-select')?.addEventListener('change', async (ev) => {
      selectedMeetingId = ev.target.value;
      await loadAndDraw();
    });
    document.getElementById('att-search-input')?.addEventListener('input', (ev) => {
      searchQuery = ev.target.value;
      loadAndDraw();
    });
    document.getElementById('att-open-room-btn')?.addEventListener('click', () => {
      if (selectedMeetingId) navigate(`/app/room/${encodeURIComponent(selectedMeetingId)}`);
    });
    container.querySelectorAll('[data-att-filter]').forEach((b) => {
      b.addEventListener('click', () => {
        statusFilter = b.getAttribute('data-att-filter');
        loadAndDraw();
      });
    });

    document.getElementById('att-sync-roster-btn')?.addEventListener('click', async () => {
      try {
        const res = await apiFetch('/api/attendance/sync-roster', {
          method: 'POST',
          json: { meetingId: selectedMeetingId },
        });
        showToast(res.added > 0 ? `Added ${res.added} learner(s) to session roll.` : 'All learners are already on the session roll.');
        await loadAndDraw();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('att-mark-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try {
        await apiFetch('/api/attendance/mark', {
          method: 'POST',
          json: {
            meetingId: selectedMeetingId,
            attendeeName: document.getElementById('att-add-name').value.trim(),
            attendeeEmail: document.getElementById('att-add-email').value.trim(),
            status: document.getElementById('att-add-status').value,
            notes: document.getElementById('att-add-notes').value.trim(),
          },
        });
        showToast('Attendance entry saved.');
        await loadAndDraw();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    container.querySelectorAll('[data-quick-mark]').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          await apiFetch('/api/attendance/mark', {
            method: 'POST',
            json: {
              meetingId: selectedMeetingId,
              userId: b.getAttribute('data-att-uid') || undefined,
              attendeeName: b.getAttribute('data-att-name'),
              attendeeEmail: b.getAttribute('data-att-email') || '',
              attendeeRole: b.getAttribute('data-att-role') || 'learner',
              status: b.getAttribute('data-quick-mark'),
            },
          });
          showToast(`Marked ${b.getAttribute('data-att-name')} as ${b.getAttribute('data-quick-mark')}.`);
          await loadAndDraw();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  await loadAndDraw();
}
