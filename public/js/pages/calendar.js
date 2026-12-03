import { apiFetch, esc, formatDateTime, showToast } from '../api.js';
import { renderIcon } from '../components/logo.js';

function humanizeType(s) {
  return String(s || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export async function renderCalendarPage(container, ctx) {
  const { user, navigate } = ctx;
  const isStaff = user.role === 'instructor' || user.role === 'admin';
  container.innerHTML = `<div class="card"><div class="boot-spinner"></div><p>Loading calendar…</p></div>`;

  const [calData, mtgData, examData] = await Promise.all([
    apiFetch('/api/calendar/events'),
    apiFetch('/api/meetings'),
    apiFetch('/api/exams'),
  ]);

  let viewMode = 'month'; // 'month' | 'week' | 'agenda'
  let cursorDate = new Date();
  let rawTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  let selectedTimezone = rawTz === 'Asia/Calcutta' ? 'Asia/Kolkata' : rawTz;
  let filterType = 'all'; // 'all' | 'meeting' | 'exam' | 'class' | 'study_session' | 'reminder'
  let editingEvent = null;
  let showModal = false;
  let prefillDayKey = null;

  const tzOptions = ['UTC', 'America/New_York', 'America/Los_Angeles', 'Europe/London', 'Asia/Kolkata', 'Asia/Tokyo'];
  if (!tzOptions.includes(selectedTimezone)) tzOptions.unshift(selectedTimezone);

  function toTzDayKey(dateOrIso, tz) {
    const d = typeof dateOrIso === 'string' ? new Date(dateOrIso) : dateOrIso;
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
    } catch {
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
  }

  function toLocalDayKey(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  let selectedDayKey = toTzDayKey(new Date(), selectedTimezone);

  function toLocalInputVal(iso, fallbackDayKey = null) {
    if (iso) {
      const d = new Date(iso);
      const pad = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
    if (fallbackDayKey) {
      return `${fallbackDayKey}T10:00`;
    }
    const d = new Date(Date.now() + 3600_000);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function closeModal() {
    showModal = false;
    editingEvent = null;
    prefillDayKey = null;
    document.getElementById('cal-event-modal')?.remove();
  }

  function drawModal() {
    document.getElementById('cal-event-modal')?.remove();
    if (!showModal) return;

    const ev = editingEvent;
    const defaultStartStr = toLocalInputVal(ev?.start_time, prefillDayKey);
    const defaultEndStr = ev?.end_time
      ? toLocalInputVal(ev.end_time)
      : toLocalInputVal(new Date(Date.parse(defaultStartStr) + 3600_000).toISOString());

    const backdrop = document.createElement('div');
    backdrop.id = 'cal-event-modal';
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `
      <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="cal-modal-title">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
          <div>
            <span class="badge badge-blue">${ev ? 'Update Schedule' : 'Schedule Event'}</span>
            <h2 id="cal-modal-title" style="margin:6px 0 0;font-size:20px;">${ev ? 'Edit Calendar Event' : 'New Calendar Event'}</h2>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="close-cal-modal" aria-label="Close">✕</button>
        </div>
        <form id="cal-event-form" class="form-grid">
          <div class="field">
            <label for="ev-title">Title</label>
            <input id="ev-title" class="input" required value="${esc(ev?.title || '')}" placeholder="e.g. Algorithms Study Block" />
          </div>
          <div class="form-row">
            <div class="field">
              <label for="ev-type">Category</label>
              <select id="ev-type" class="select">
                ${(isStaff ? ['class', 'meeting', 'exam', 'study_session', 'reminder'] : ['study_session', 'reminder', 'meeting']).map((t) =>
                  `<option value="${t}" ${ev?.event_type === t ? 'selected' : ''}>${esc(humanizeType(t))}</option>`
                ).join('')}
              </select>
            </div>
            <div class="field">
              <label for="ev-loc">Location / Room</label>
              <input id="ev-loc" class="input" value="${esc(ev?.location || 'Celestial Virtual Room')}" />
            </div>
          </div>
          <div class="form-row">
            <div class="field">
              <label for="ev-start">Start Time</label>
              <input id="ev-start" class="input" type="datetime-local" required value="${defaultStartStr}" />
            </div>
            <div class="field">
              <label for="ev-end">End Time</label>
              <input id="ev-end" class="input" type="datetime-local" required value="${defaultEndStr}" />
            </div>
          </div>
          <div class="form-row">
            <div class="field">
              <label for="ev-rec">Recurrence</label>
              <select id="ev-rec" class="select">
                ${['none', 'daily', 'weekly', 'monthly'].map((r) => `<option value="${r}" ${ev?.recurrence === r ? 'selected' : ''}>${r[0].toUpperCase() + r.slice(1)}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label for="ev-rem">Reminder (minutes before)</label>
              <input id="ev-rem" class="input" type="number" min="0" max="1440" value="${ev?.reminder_minutes ?? 15}" />
            </div>
          </div>
          ${!ev ? `
            <div class="form-row">
              <div class="field">
                <label for="ev-link-mtg">Link Meeting Room (optional)</label>
                <select id="ev-link-mtg" class="select">
                  <option value="">None</option>
                  ${mtgData.meetings.map((m) => `<option value="${esc(m.id)}">${esc(m.title)} (${esc(m.room_code)})</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label for="ev-link-ex">Link Exam (optional)</label>
                <select id="ev-link-ex" class="select">
                  <option value="">None</option>
                  ${examData.exams.map((ex) => `<option value="${esc(ex.id)}">${esc(ex.title)} (${esc(ex.exam_code)})</option>`).join('')}
                </select>
              </div>
            </div>
          ` : ''}
          <div class="field">
            <label for="ev-desc">Notes</label>
            <textarea id="ev-desc" class="textarea">${esc(ev?.description || '')}</textarea>
          </div>
          <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <div style="display:flex;gap:8px;">
              <button type="submit" class="btn btn-primary">${ev ? 'Save Changes' : 'Create Event'}</button>
              <button type="button" class="btn btn-secondary" id="cancel-cal-modal">Cancel</button>
            </div>
            ${ev ? `<button type="button" class="btn btn-danger" id="delete-cal-evt">Delete Event</button>` : ''}
          </div>
        </form>
      </div>
    `;
    document.body.appendChild(backdrop);

    const close = () => { document.removeEventListener('keydown', onEsc); closeModal(); };
    const onEsc = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onEsc);
    backdrop.querySelector('#close-cal-modal').addEventListener('click', close);
    backdrop.querySelector('#cancel-cal-modal').addEventListener('click', close);
    backdrop.addEventListener('click', (evClick) => { if (evClick.target === backdrop) close(); });

    backdrop.querySelector('#delete-cal-evt')?.addEventListener('click', async () => {
      await apiFetch(`/api/calendar/events/${encodeURIComponent(ev.id)}`, { method: 'DELETE' });
      close();
      showToast('Calendar event deleted.');
      renderCalendarPage(container, ctx);
    });

    backdrop.querySelector('#cal-event-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const payload = {
          title: document.getElementById('ev-title').value,
          eventType: document.getElementById('ev-type').value,
          location: document.getElementById('ev-loc').value,
          startTime: new Date(document.getElementById('ev-start').value).toISOString(),
          endTime: new Date(document.getElementById('ev-end').value).toISOString(),
          timezone: selectedTimezone,
          recurrence: document.getElementById('ev-rec').value,
          reminderMinutes: Number(document.getElementById('ev-rem').value),
          description: document.getElementById('ev-desc').value,
          linkedMeetingId: document.getElementById('ev-link-mtg')?.value || undefined,
          linkedExamId: document.getElementById('ev-link-ex')?.value || undefined,
        };
        if (ev) {
          await apiFetch(`/api/calendar/events/${encodeURIComponent(ev.id)}`, { method: 'PUT', json: payload });
          showToast('Calendar event updated.');
        } else {
          await apiFetch('/api/calendar/events', { method: 'POST', json: payload });
          showToast('Calendar event created.');
        }
        close();
        renderCalendarPage(container, ctx);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  function draw() {
    const todayKey = toTzDayKey(new Date(), selectedTimezone);
    const filteredOccurrences = calData.occurrences.filter((o) => filterType === 'all' || o.event_type === filterType);
    const nowMs = Date.now();
    const nextEvent = filteredOccurrences.find((o) => Date.parse(String(o.occurrence_end)) >= nowMs) || null;

    const year = cursorDate.getFullYear();
    const month = cursorDate.getMonth();
    const monthTitle = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(cursorDate);
    const selectedDayEvents = filteredOccurrences.filter((o) => toTzDayKey(o.occurrence_start, selectedTimezone) === selectedDayKey);

    const fmtShortTime = (iso) => {
      try {
        return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: selectedTimezone });
      } catch {
        return '';
      }
    };

    const typeCls = (t) => (
      t === 'all' ? ''
        : t === 'exam' ? 'exam'
          : t === 'study_session' ? 'study'
            : t === 'reminder' ? 'reminder'
              : t === 'class' ? 'class'
                : 'meeting'
    );

    const buildMonthCells = (y, m) => {
      const firstDay = new Date(y, m, 1);
      const startDow = firstDay.getDay();
      const daysInMonth = new Date(y, m + 1, 0).getDate();
      const cells = [];
      for (let i = startDow - 1; i >= 0; i--) {
        cells.push({ date: new Date(y, m, -i), outside: true });
      }
      for (let d = 1; d <= daysInMonth; d++) {
        cells.push({ date: new Date(y, m, d), outside: false });
      }
      let nextDay = 1;
      while (cells.length % 7 !== 0) {
        cells.push({ date: new Date(y, m + 1, nextDay++), outside: true });
      }
      return cells;
    };

    const cells = buildMonthCells(year, month);

    let mainStageHtml = '';
    if (viewMode === 'month') {
      mainStageHtml = `
        <div class="cal-pro-grid-card">
          <div class="calendar-month-grid">
            ${['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'].map((w) => `<div class="cal-weekday">${w}</div>`).join('')}
            ${cells.map(({ date: cellDate, outside }) => {
              const dayKey = toLocalDayKey(cellDate);
              const dayOcc = filteredOccurrences.filter((o) => toTzDayKey(o.occurrence_start, selectedTimezone) === dayKey);
              const isToday = dayKey === todayKey;
              const isSelected = dayKey === selectedDayKey;
              return `
                <div class="cal-cell ${outside ? 'muted' : ''} ${isSelected ? 'selected' : ''} ${isToday ? 'is-today-cell' : ''}" data-select-day="${dayKey}">
                  <div class="cal-cell-head">
                    <span class="cal-day-num ${isToday ? 'today' : ''}">${cellDate.getDate()}</span>
                    ${dayOcc.length > 0 ? `<span class="cal-cell-count">${dayOcc.length}</span>` : ''}
                  </div>
                  <div class="cal-cell-events">
                    ${dayOcc.slice(0, 3).map((o) => `
                      <button type="button" class="cal-chip ${typeCls(o.event_type)}" data-open-evt="${esc(o.id)}" title="${esc(fmtShortTime(o.occurrence_start) + ' ' + o.title)}">
                        <span class="cal-chip-time">${esc(fmtShortTime(o.occurrence_start))}</span>
                        <span class="cal-chip-title">${esc(o.title)}</span>
                      </button>
                    `).join('')}
                    ${dayOcc.length > 3 ? `<span class="cal-more-link">+${dayOcc.length - 3} more</span>` : ''}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    } else if (viewMode === 'week') {
      const startOfWeek = new Date(cursorDate);
      startOfWeek.setDate(cursorDate.getDate() - cursorDate.getDay());
      const days = Array.from({ length: 7 }, (_, i) => {
        const d = new Date(startOfWeek);
        d.setDate(startOfWeek.getDate() + i);
        return d;
      });
      mainStageHtml = `
        <div class="cal-week-grid">
          ${days.map((d) => {
            const key = toLocalDayKey(d);
            const dayOcc = filteredOccurrences.filter((o) => toTzDayKey(o.occurrence_start, selectedTimezone) === key);
            const isToday = key === todayKey;
            const isSelected = key === selectedDayKey;
            return `
              <div class="cal-week-col ${isToday ? 'today' : ''} ${isSelected ? 'selected' : ''}" data-select-day="${key}">
                <div class="cal-week-head">
                  <span class="cal-week-dow">${d.toLocaleDateString(undefined, { weekday: 'short' })}</span>
                  <span class="cal-day-num ${isToday ? 'today' : ''}">${d.getDate()}</span>
                </div>
                <div class="cal-week-list">
                  ${dayOcc.length === 0 ? `<div class="cal-week-empty">No events</div>` : dayOcc.map((o) => `
                    <button type="button" class="cal-week-event ${typeCls(o.event_type)}" data-open-evt="${esc(o.id)}">
                      <span class="cal-week-time">${esc(fmtShortTime(o.occurrence_start))}</span>
                      <strong>${esc(o.title)}</strong>
                      <span class="cal-week-loc">${esc(o.location)}</span>
                    </button>
                  `).join('')}
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;
    } else {
      const grouped = new Map();
      for (const o of filteredOccurrences) {
        const k = toTzDayKey(o.occurrence_start, selectedTimezone);
        if (!grouped.has(k)) grouped.set(k, []);
        grouped.get(k).push(o);
      }
      mainStageHtml = filteredOccurrences.length === 0
        ? `<div class="empty-state">No scheduled events match this filter. Click "+ New Event" to create one.</div>`
        : `<div class="cal-agenda-list">
            ${[...grouped.entries()].map(([dayKey, items]) => {
              const dObj = new Date(`${dayKey}T12:00:00`);
              const label = Number.isNaN(dObj.getTime())
                ? dayKey
                : dObj.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' });
              const isToday = dayKey === todayKey;
              return `
                <section class="cal-agenda-group">
                  <header class="cal-agenda-day-head">
                    <strong>${esc(label)}</strong>
                    ${isToday ? `<span class="badge badge-blue">Today</span>` : ''}
                  </header>
                  <div class="cal-agenda-rows">
                    ${items.map((o) => `
                      <div class="cal-agenda-row ${typeCls(o.event_type)}">
                        <div class="cal-agenda-time-col">
                          <strong>${esc(fmtShortTime(o.occurrence_start))}</strong>
                          <span>${esc(fmtShortTime(o.occurrence_end))}</span>
                        </div>
                        <div style="flex:1;min-width:190px;">
                          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                            <span class="badge ${o.event_type === 'exam' ? 'badge-red' : 'badge-blue'}">${esc(humanizeType(o.event_type))}</span>
                            ${o.recurrence !== 'none' ? `<span class="badge badge-neutral">Repeats ${esc(o.recurrence)}</span>` : ''}
                            <span style="font-size:12px;color:var(--cm-text-muted);">${o.reminder_minutes}m reminder</span>
                          </div>
                          <strong style="display:block;margin-top:4px;font-size:14.5px;color:var(--cm-text);">${esc(o.title)}</strong>
                          <div style="font-size:12.5px;color:var(--cm-text-muted);margin-top:2px;">${esc(o.location)}</div>
                        </div>
                        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                          ${o.linked_meeting_id ? `<button type="button" class="btn btn-primary btn-sm" data-launch-mtg="${esc(o.linked_meeting_id)}">Join Room</button>` : ''}
                          ${o.linked_exam_id ? `<button type="button" class="btn btn-danger btn-sm" data-launch-ex="${esc(o.linked_exam_code || o.linked_exam_id)}">Open Exam</button>` : ''}
                          ${(o.user_id === user.id || user.role === 'admin') ? `<button type="button" class="btn btn-secondary btn-sm" data-open-evt="${esc(o.id)}">Edit</button>` : ''}
                        </div>
                      </div>
                    `).join('')}
                  </div>
                </section>
              `;
            }).join('')}
          </div>`;
    }

    const selectedDateObj = new Date(`${selectedDayKey}T12:00:00`);
    const selectedHeading = Number.isNaN(selectedDateObj.getTime())
      ? selectedDayKey
      : selectedDateObj.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });

    container.innerHTML = `
      <header class="cal-pro-header" aria-label="Calendar Command Bar">
        <div class="cal-pro-title-wrap">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="badge badge-blue">ACADEMIC CALENDAR</span>
            <select id="cal-tz" class="cal-tz-select" aria-label="Time Zone">
              ${tzOptions.map((tz) => `<option value="${esc(tz)}" ${tz === selectedTimezone ? 'selected' : ''}>${esc(tz)}</option>`).join('')}
            </select>
          </div>
          <div class="cal-pro-nav-row">
            <h1 class="cal-pro-month-title">${esc(monthTitle)}</h1>
            <div class="cal-nav-arrows">
              <button type="button" class="btn btn-dark btn-sm" style="border-color:#2D3245;padding:5px 10px;" id="cal-prev" aria-label="Previous">←</button>
              <button type="button" class="btn btn-dark btn-sm" style="border-color:#2D3245;" id="cal-today">Today</button>
              <button type="button" class="btn btn-dark btn-sm" style="border-color:#2D3245;padding:5px 10px;" id="cal-next" aria-label="Next">→</button>
            </div>
          </div>
        </div>

        <div class="cal-pro-actions">
          <div class="cal-view-seg" role="tablist" aria-label="Calendar view mode">
            <button type="button" role="tab" aria-selected="${viewMode === 'month'}" class="cal-seg-btn ${viewMode === 'month' ? 'active' : ''}" data-view="month">Month</button>
            <button type="button" role="tab" aria-selected="${viewMode === 'week'}" class="cal-seg-btn ${viewMode === 'week' ? 'active' : ''}" data-view="week">Week</button>
            <button type="button" role="tab" aria-selected="${viewMode === 'agenda'}" class="cal-seg-btn ${viewMode === 'agenda' ? 'active' : ''}" data-view="agenda">Agenda</button>
          </div>
          <button type="button" class="btn btn-dark btn-sm" style="border-color:#303445;" id="cal-open-scheduler">Scheduler</button>
          <button type="button" class="btn btn-primary btn-sm" id="cal-add-btn">+ New Event</button>
        </div>
      </header>

      <div class="cal-subbar">
        <div class="cal-filter-row" role="group" aria-label="Filter by category">
          ${['all', 'meeting', 'exam', 'class', 'study_session', 'reminder'].map((f) => `
            <button type="button" class="cal-filter-pill ${filterType === f ? `active ${typeCls(f)}`.trim() : ''}" data-cal-filter="${f}">
              ${f !== 'all' ? `<span class="cal-dot ${typeCls(f)}"></span>` : ''}
              <span>${f === 'all' ? 'All Events' : esc(humanizeType(f))}</span>
            </button>
          `).join('')}
        </div>
        ${nextEvent ? `
          <div class="cal-upnext-pill">
            <span class="cal-upnext-tag ${nextEvent.event_type === 'exam' ? 'exam' : ''}">Up Next</span>
            <strong class="cal-upnext-name" title="${esc(nextEvent.title)}">${esc(nextEvent.title)}</strong>
            <span class="cal-upnext-time">${esc(fmtShortTime(nextEvent.occurrence_start))}</span>
            ${nextEvent.linked_meeting_id ? `<button type="button" class="btn btn-primary btn-sm" style="padding:3px 9px;font-size:11.5px;" data-launch-mtg="${esc(nextEvent.linked_meeting_id)}">Join</button>` : ''}
            ${nextEvent.linked_exam_id ? `<button type="button" class="btn btn-danger btn-sm" style="padding:3px 9px;font-size:11.5px;" data-launch-ex="${esc(nextEvent.linked_exam_code || nextEvent.linked_exam_id)}">Open Exam</button>` : ''}
          </div>
        ` : ''}
      </div>

      <div class="cal-workspace-grid">
        <div style="min-width:0;">${mainStageHtml}</div>
        <aside class="cal-inspector" aria-label="Selected Day Schedule">
          <div class="card cal-day-panel">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:12px;">
              <div>
                <span style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--cm-text-muted);">Selected Day</span>
                <h2 style="margin:2px 0 0;font-size:16px;">${esc(selectedHeading)}</h2>
              </div>
              <button type="button" class="btn btn-primary btn-sm" id="add-on-day-btn">+ Add</button>
            </div>
            ${selectedDayEvents.length === 0 ? `
              <div class="empty-state" style="padding:20px 12px;font-size:13px;">
                No events scheduled. Click <strong>+ Add</strong> to block time on this date.
              </div>
            ` : `
              <div class="list-stack" style="gap:8px;">
                ${selectedDayEvents.map((o) => `
                  <div class="cal-inspector-item ${typeCls(o.event_type)}">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                      <span class="badge ${o.event_type === 'exam' ? 'badge-red' : 'badge-blue'}">${esc(humanizeType(o.event_type))}</span>
                      <span style="font-size:11.5px;font-weight:600;color:var(--cm-text-muted);">${esc(fmtShortTime(o.occurrence_start))} – ${esc(fmtShortTime(o.occurrence_end))}</span>
                    </div>
                    <strong style="display:block;margin-top:6px;font-size:13.5px;">${esc(o.title)}</strong>
                    <div style="font-size:12px;color:var(--cm-text-muted);margin-top:2px;">
                      ${esc(o.location)}${o.recurrence !== 'none' ? ` · Repeats ${esc(o.recurrence)}` : ''}
                    </div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">
                      ${o.linked_meeting_id ? `<button type="button" class="btn btn-primary btn-sm" data-launch-mtg="${esc(o.linked_meeting_id)}">Join Room</button>` : ''}
                      ${o.linked_exam_id ? `<button type="button" class="btn btn-danger btn-sm" data-launch-ex="${esc(o.linked_exam_code || o.linked_exam_id)}">Open Exam</button>` : ''}
                      ${(o.user_id === user.id || user.role === 'admin') ? `<button type="button" class="btn btn-secondary btn-sm" data-open-evt="${esc(o.id)}">Edit</button>` : ''}
                    </div>
                  </div>
                `).join('')}
              </div>
            `}
          </div>
        </aside>
      </div>
    `;

    document.getElementById('cal-tz')?.addEventListener('change', (e) => { selectedTimezone = e.target.value; draw(); });
    document.getElementById('cal-add-btn')?.addEventListener('click', () => { editingEvent = null; prefillDayKey = selectedDayKey; showModal = true; drawModal(); });
    document.getElementById('add-on-day-btn')?.addEventListener('click', () => { editingEvent = null; prefillDayKey = selectedDayKey; showModal = true; drawModal(); });
    document.getElementById('cal-open-scheduler')?.addEventListener('click', () => navigate('/app/scheduler'));

    const jumpToday = () => { cursorDate = new Date(); selectedDayKey = toTzDayKey(new Date(), selectedTimezone); draw(); };
    document.getElementById('cal-today')?.addEventListener('click', jumpToday);

    document.getElementById('cal-prev')?.addEventListener('click', () => {
      if (viewMode === 'week') cursorDate.setDate(cursorDate.getDate() - 7);
      else cursorDate.setMonth(cursorDate.getMonth() - 1);
      draw();
    });
    document.getElementById('cal-next')?.addEventListener('click', () => {
      if (viewMode === 'week') cursorDate.setDate(cursorDate.getDate() + 7);
      else cursorDate.setMonth(cursorDate.getMonth() + 1);
      draw();
    });

    container.querySelectorAll('[data-view]').forEach((b) => {
      b.addEventListener('click', () => { viewMode = b.getAttribute('data-view'); draw(); });
    });

    container.querySelectorAll('[data-cal-filter]').forEach((b) => {
      b.addEventListener('click', () => { filterType = b.getAttribute('data-cal-filter'); draw(); });
    });

    container.querySelectorAll('[data-select-day]').forEach((cell) => {
      cell.addEventListener('click', (e) => {
        if (e.target.closest('[data-open-evt]')) return;
        const picked = cell.getAttribute('data-select-day');
        selectedDayKey = picked;
        const pickedDate = new Date(`${picked}T12:00:00`);
        if (!Number.isNaN(pickedDate.getTime()) && (pickedDate.getMonth() !== cursorDate.getMonth() || pickedDate.getFullYear() !== cursorDate.getFullYear())) {
          cursorDate = pickedDate;
        }
        draw();
      });
    });

    container.querySelectorAll('[data-open-evt]').forEach((b) => {
      b.addEventListener('click', () => {
        const id = b.getAttribute('data-open-evt');
        const found = calData.events.find((e) => e.id === id);
        if (!found) return;
        if (found.user_id === user.id || user.role === 'admin') {
          editingEvent = found;
          showModal = true;
          drawModal();
        } else if (found.linked_meeting_id) {
          navigate(`/app/room/${encodeURIComponent(found.linked_meeting_id)}`);
        } else if (found.linked_exam_id) {
          navigate('/app/exams');
        } else {
          showToast(`${found.title} — ${found.location}`);
        }
      });
    });

    container.querySelectorAll('[data-launch-mtg]').forEach((b) => {
      b.addEventListener('click', async () => {
        const mId = b.getAttribute('data-launch-mtg');
        try {
          const joined = await apiFetch(`/api/meetings/${encodeURIComponent(mId)}/join`, { method: 'POST', json: {} });
          sessionStorage.setItem(`cm_ticket_${mId}`, JSON.stringify(joined));
          navigate(`/app/room/${encodeURIComponent(mId)}`);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelectorAll('[data-launch-ex]').forEach((b) => {
      b.addEventListener('click', () => navigate(`/app/exams?code=${encodeURIComponent(b.getAttribute('data-launch-ex'))}`));
    });

    if (showModal) drawModal();
  }

  draw();
}
