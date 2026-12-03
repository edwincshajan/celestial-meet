import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { recordAuditEvent, requireAuth, requireRole } from '../security/auth.ts';
import { newId } from '../security/crypto.ts';
import { HttpError, optionalString, requireEnum, requireInt, requireString } from '../security/validate.ts';
import { getClientIp, readJsonBody, sendJson } from './httpUtils.ts';

export type AttendanceStatus = 'present' | 'late' | 'absent' | 'excused';

const VALID_STATUSES: readonly AttendanceStatus[] = ['present', 'late', 'absent', 'excused'];

/** Escapes CSV cells safely, neutralizing spreadsheet formula prefixes. */
function escapeCsvCell(value: unknown): string {
  let str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

/** Records or refreshes automatic attendance check-in when a participant joins a session. */
export function recordAutoAttendanceCheckin(
  db: DatabaseSync,
  opts: {
    meetingId: string;
    participantId?: string | null;
    userId?: string | null;
    attendeeName: string;
    attendeeEmail?: string;
    attendeeRole?: string;
    source?: 'auto' | 'self_checkin';
  }
): void {
  const nowIso = new Date().toISOString();
  const cleanEmail = (opts.attendeeEmail || '').trim().toLowerCase();
  const cleanName = opts.attendeeName.trim() || 'Participant';
  const cleanRole = opts.attendeeRole || 'learner';
  const src = opts.source || 'auto';

  const existing = db.prepare(`
    SELECT id, status, check_in_at, source FROM attendance_records
    WHERE meeting_id = ? AND (
      (user_id IS NOT NULL AND user_id = ?)
      OR (LOWER(attendee_name) = LOWER(?) AND LOWER(attendee_email) = LOWER(?))
    )
    LIMIT 1
  `).get(opts.meetingId, opts.userId || '__none__', cleanName, cleanEmail) as {
    id: string;
    status: string;
    check_in_at: string | null;
    source: string;
  } | undefined;

  if (existing) {
    const canAutoPromote = existing.status === 'absent' && (src === 'self_checkin' || existing.source !== 'manual');
    const nextStatus = canAutoPromote ? 'present' : existing.status;
    const nextSource = canAutoPromote ? src : existing.source;
    db.prepare(`
      UPDATE attendance_records
      SET participant_id = COALESCE(?, participant_id),
          user_id = COALESCE(?, user_id),
          status = ?,
          source = ?,
          check_in_at = COALESCE(check_in_at, ?),
          last_seen_at = ?,
          left_at = NULL,
          updated_at = ?
      WHERE id = ?
    `).run(opts.participantId || null, opts.userId || null, nextStatus, nextSource, nowIso, nowIso, nowIso, existing.id);
    return;
  }

  db.prepare(`
    INSERT INTO attendance_records (
      id, meeting_id, user_id, participant_id, attendee_name, attendee_email, attendee_role,
      status, check_in_at, last_seen_at, duration_minutes, source, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'present', ?, ?, 1, ?, ?, ?)
  `).run(
    newId('att'),
    opts.meetingId,
    opts.userId || null,
    opts.participantId || null,
    cleanName,
    cleanEmail,
    cleanRole,
    nowIso,
    nowIso,
    src,
    nowIso,
    nowIso
  );
}

/** Updates leave timestamp and accumulated session minutes when a room WebSocket disconnects. */
export function recordAttendanceDeparture(db: DatabaseSync, meetingId: string, participantId: string): void {
  const rec = db.prepare(`
    SELECT id, check_in_at, duration_minutes FROM attendance_records
    WHERE meeting_id = ? AND participant_id = ?
    LIMIT 1
  `).get(meetingId, participantId) as { id: string; check_in_at: string | null; duration_minutes: number } | undefined;
  if (!rec) return;

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const startMs = rec.check_in_at ? Date.parse(rec.check_in_at) : nowMs;
  const elapsedMin = Number.isFinite(startMs) ? Math.max(1, Math.round((nowMs - startMs) / 60_000)) : 1;
  const nextMinutes = Math.max(Number(rec.duration_minutes || 0), elapsedMin);

  db.prepare(`
    UPDATE attendance_records
    SET last_seen_at = ?, left_at = ?, duration_minutes = ?, updated_at = ?
    WHERE id = ?
  `).run(nowIso, nowIso, nextMinutes, nowIso, rec.id);
}

function summarizeRecords(records: Array<Record<string, unknown>>) {
  let present = 0;
  let late = 0;
  let absent = 0;
  let excused = 0;
  let totalMinutes = 0;
  for (const r of records) {
    const st = String(r.status || 'present');
    if (st === 'present') present++;
    else if (st === 'late') late++;
    else if (st === 'absent') absent++;
    else if (st === 'excused') excused++;
    totalMinutes += Number(r.duration_minutes || 0);
  }
  const total = records.length;
  const attended = present + late;
  const attendanceRate = total > 0 ? Math.round((attended / total) * 100) : 0;
  return { total, present, late, absent, excused, attended, attendanceRate, totalMinutes };
}

export async function handleAttendanceRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  db: DatabaseSync,
  broadcastMeetingEvent?: (meetingId: string, event: Record<string, unknown>) => void
): Promise<boolean> {
  const method = (req.method || 'GET').toUpperCase();
  const path = url.pathname;

  if (path === '/api/attendance' && method === 'GET') {
    const session = requireAuth(db, req);
    const isStaff = session.user.role === 'instructor' || session.user.role === 'admin';
    const requestedMeetingId = url.searchParams.get('meetingId') || '';

    const meetings = db.prepare(`
      SELECT m.id, m.room_code, m.title, m.status, m.scheduled_start, m.started_at, m.host_id, u.name as host_name
      FROM meetings m
      JOIN users u ON u.id = m.host_id
      ORDER BY CASE m.status WHEN 'live' THEN 1 WHEN 'waiting' THEN 2 ELSE 3 END,
               COALESCE(m.started_at, m.scheduled_start, m.created_at) DESC
    `).all() as Array<Record<string, unknown>>;

    if (!isStaff) {
      const myRecords = db.prepare(`
        SELECT ar.*, m.title as meeting_title, m.room_code, m.status as meeting_status
        FROM attendance_records ar
        JOIN meetings m ON m.id = ar.meeting_id
        WHERE ar.user_id = ? OR LOWER(ar.attendee_email) = LOWER(?)
        ORDER BY COALESCE(ar.check_in_at, ar.updated_at) DESC
      `).all(session.user_id, session.user.email) as Array<Record<string, unknown>>;

      const activeRooms = meetings.filter((m) => m.status === 'live');
      const filteredRecords = requestedMeetingId
        ? myRecords.filter((r) => String(r.meeting_id) === requestedMeetingId)
        : myRecords;

      sendJson(res, 200, {
        mode: 'learner',
        meetings: activeRooms,
        records: filteredRecords,
        summary: summarizeRecords(myRecords),
      });
      return true;
    }

    const activeMeetingId = requestedMeetingId && meetings.some((m) => String(m.id) === requestedMeetingId)
      ? requestedMeetingId
      : String(meetings[0]?.id || '');

    const records = activeMeetingId
      ? (db.prepare(`
          SELECT * FROM attendance_records
          WHERE meeting_id = ?
          ORDER BY CASE status WHEN 'present' THEN 1 WHEN 'late' THEN 2 WHEN 'excused' THEN 3 ELSE 4 END,
                   attendee_name ASC
        `).all(activeMeetingId) as Array<Record<string, unknown>>)
      : [];

    sendJson(res, 200, {
      mode: 'staff',
      selectedMeetingId: activeMeetingId,
      meetings,
      records,
      summary: summarizeRecords(records),
    });
    return true;
  }

  if (path === '/api/attendance/mark' && method === 'POST') {
    const session = requireAuth(db, req);
    requireRole(session, ['instructor', 'admin']);
    const body = await readJsonBody(req);
    const meetingId = requireString(body.meetingId, 'meetingId', { min: 4, max: 120 });
    const status = requireEnum(body.status, 'status', VALID_STATUSES);
    const attendeeName = requireString(body.attendeeName, 'attendeeName', { min: 2, max: 100 });
    const attendeeEmail = optionalString(body.attendeeEmail, 'attendeeEmail', 160).toLowerCase();
    const attendeeRole = optionalString(body.attendeeRole, 'attendeeRole', 40) || 'learner';
    const userId = optionalString(body.userId, 'userId', 120) || null;
    const notes = optionalString(body.notes, 'notes', 300);
    const durationMinutes = body.durationMinutes !== undefined
      ? requireInt(body.durationMinutes, 'durationMinutes', 0, 1440)
      : undefined;

    const meeting = db.prepare('SELECT id, title FROM meetings WHERE id = ?').get(meetingId) as { id: string; title: string } | undefined;
    if (!meeting) throw new HttpError(404, 'MEETING_NOT_FOUND', 'Meeting not found.');

    const nowIso = new Date().toISOString();
    const matchedUser = !userId && attendeeEmail
      ? (db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(attendeeEmail) as { id: string } | undefined)
      : undefined;
    const resolvedUserId = userId || matchedUser?.id || null;

    const existing = db.prepare(`
      SELECT id, check_in_at, duration_minutes FROM attendance_records
      WHERE meeting_id = ? AND LOWER(attendee_name) = LOWER(?) AND LOWER(attendee_email) = LOWER(?)
      LIMIT 1
    `).get(meetingId, attendeeName, attendeeEmail) as { id: string; check_in_at: string | null; duration_minutes: number } | undefined;

    let recordId: string;
    if (existing) {
      recordId = existing.id;
      const checkInAt = status === 'absent' ? existing.check_in_at : (existing.check_in_at || nowIso);
      const nextDuration = durationMinutes !== undefined ? durationMinutes : status === 'absent' ? 0 : Math.max(1, Number(existing.duration_minutes || 0));
      db.prepare(`
        UPDATE attendance_records
        SET status = ?, attendee_role = ?, user_id = COALESCE(?, user_id),
            check_in_at = ?, duration_minutes = ?, source = 'manual', notes = ?,
            updated_by = ?, updated_at = ?
        WHERE id = ?
      `).run(status, attendeeRole, resolvedUserId, checkInAt, nextDuration, notes, session.user_id, nowIso, recordId);
    } else {
      recordId = newId('att');
      const checkInAt = status === 'absent' ? null : nowIso;
      const nextDuration = durationMinutes !== undefined ? durationMinutes : status === 'absent' ? 0 : 1;
      db.prepare(`
        INSERT INTO attendance_records (
          id, meeting_id, user_id, attendee_name, attendee_email, attendee_role,
          status, check_in_at, last_seen_at, duration_minutes, source, notes, updated_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?)
      `).run(
        recordId,
        meetingId,
        resolvedUserId,
        attendeeName,
        attendeeEmail,
        attendeeRole,
        status,
        checkInAt,
        checkInAt,
        nextDuration,
        notes,
        session.user_id,
        nowIso,
        nowIso
      );
    }

    recordAuditEvent(db, {
      actorUserId: session.user_id,
      entityType: 'attendance',
      entityId: recordId,
      eventType: 'attendance_marked',
      details: { meetingId, attendeeName, status },
      ipAddress: getClientIp(req),
    });

    const record = db.prepare('SELECT * FROM attendance_records WHERE id = ?').get(recordId) as Record<string, unknown>;
    broadcastMeetingEvent?.(meetingId, { type: 'attendance_updated', record });
    sendJson(res, 200, { record });
    return true;
  }

  if (path === '/api/attendance/checkin' && method === 'POST') {
    const session = requireAuth(db, req);
    const body = await readJsonBody(req);
    const meetingId = requireString(body.meetingId, 'meetingId', { min: 4, max: 120 });
    const meeting = db.prepare('SELECT id, status FROM meetings WHERE id = ?').get(meetingId) as { id: string; status: string } | undefined;
    if (!meeting) throw new HttpError(404, 'MEETING_NOT_FOUND', 'Meeting not found.');
    if (meeting.status === 'ended') throw new HttpError(409, 'MEETING_ENDED', 'Cannot check in to an ended session.');

    recordAutoAttendanceCheckin(db, {
      meetingId,
      userId: session.user_id,
      attendeeName: session.user.name,
      attendeeEmail: session.user.email,
      attendeeRole: session.user.role,
      source: 'self_checkin',
    });

    const record = db.prepare(`
      SELECT * FROM attendance_records WHERE meeting_id = ? AND user_id = ? LIMIT 1
    `).get(meetingId, session.user_id) as Record<string, unknown>;

    broadcastMeetingEvent?.(meetingId, { type: 'attendance_updated', record });
    sendJson(res, 200, { record });
    return true;
  }

  if (path === '/api/attendance/sync-roster' && method === 'POST') {
    const session = requireAuth(db, req);
    requireRole(session, ['instructor', 'admin']);
    const body = await readJsonBody(req);
    const meetingId = requireString(body.meetingId, 'meetingId', { min: 4, max: 120 });
    const meeting = db.prepare('SELECT id FROM meetings WHERE id = ?').get(meetingId);
    if (!meeting) throw new HttpError(404, 'MEETING_NOT_FOUND', 'Meeting not found.');

    const learners = db.prepare(`
      SELECT id, name, email, role FROM users WHERE is_active = 1 AND role = 'learner'
    `).all() as Array<{ id: string; name: string; email: string; role: string }>;

    let added = 0;
    const nowIso = new Date().toISOString();
    for (const u of learners) {
      const exists = db.prepare(`
        SELECT 1 FROM attendance_records
        WHERE meeting_id = ? AND (user_id = ? OR LOWER(attendee_email) = LOWER(?))
        LIMIT 1
      `).get(meetingId, u.id, u.email);
      if (!exists) {
        db.prepare(`
          INSERT INTO attendance_records (
            id, meeting_id, user_id, attendee_name, attendee_email, attendee_role,
            status, duration_minutes, source, updated_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'absent', 0, 'auto', ?, ?, ?)
        `).run(newId('att'), meetingId, u.id, u.name, u.email.toLowerCase(), u.role, session.user_id, nowIso, nowIso);
        added++;
      }
    }

    const records = db.prepare('SELECT * FROM attendance_records WHERE meeting_id = ? ORDER BY attendee_name ASC').all(meetingId) as Array<Record<string, unknown>>;
    sendJson(res, 200, { added, records, summary: summarizeRecords(records) });
    return true;
  }

  if (path === '/api/attendance/export' && method === 'GET') {
    const session = requireAuth(db, req);
    requireRole(session, ['instructor', 'admin']);
    const meetingId = requireString(url.searchParams.get('meetingId'), 'meetingId', { min: 4, max: 120 });
    const meeting = db.prepare('SELECT id, room_code, title FROM meetings WHERE id = ?').get(meetingId) as {
      id: string;
      room_code: string;
      title: string;
    } | undefined;
    if (!meeting) throw new HttpError(404, 'MEETING_NOT_FOUND', 'Meeting not found.');

    const rows = db.prepare(`
      SELECT attendee_name, attendee_email, attendee_role, status, check_in_at, last_seen_at, duration_minutes, source, notes
      FROM attendance_records WHERE meeting_id = ? ORDER BY attendee_name ASC
    `).all(meetingId) as Array<Record<string, unknown>>;

    const headers = ['Attendee Name', 'Email', 'Role', 'Status', 'Check-In Time', 'Last Seen', 'Duration (min)', 'Source', 'Notes'];
    const lines = [
      headers.map(escapeCsvCell).join(','),
      ...rows.map((r) => [
        r.attendee_name,
        r.attendee_email,
        r.attendee_role,
        r.status,
        r.check_in_at || '',
        r.last_seen_at || '',
        r.duration_minutes ?? 0,
        r.source,
        r.notes || '',
      ].map(escapeCsvCell).join(',')),
    ];

    const safeCode = meeting.room_code.replace(/[^A-Za-z0-9_-]/g, '_');
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="attendance-${safeCode}.csv"`,
      'Cache-Control': 'no-store',
    });
    res.end(lines.join('\r\n'));
    return true;
  }

  return false;
}
