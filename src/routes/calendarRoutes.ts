import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { recordAuditEvent, requireAuth } from '../security/auth.ts';
import { newId } from '../security/crypto.ts';
import {
  HttpError,
  optionalBool,
  optionalString,
  requireEnum,
  requireInt,
  requireIsoDate,
  requireString,
} from '../security/validate.ts';
import { getClientIp, readJsonBody, sendJson } from './httpUtils.ts';

function expandOccurrences(event: Record<string, unknown>): Array<Record<string, unknown>> {
  const count = Math.min(Math.max(Number(event.recurrence_count || 1), 1), 30);
  const recurrence = String(event.recurrence || 'none');
  const startMs = Date.parse(String(event.start_time));
  const endMs = Date.parse(String(event.end_time));
  const duration = Math.max(endMs - startMs, 15 * 60_000);

  if (recurrence === 'none' || count <= 1) {
    return [{ ...event, occurrence_index: 0, occurrence_start: event.start_time, occurrence_end: event.end_time }];
  }

  const occurrences: Array<Record<string, unknown>> = [];
  for (let i = 0; i < count; i++) {
    const s = new Date(startMs);
    if (recurrence === 'daily') s.setUTCDate(s.getUTCDate() + i);
    else if (recurrence === 'weekly') s.setUTCDate(s.getUTCDate() + i * 7);
    else if (recurrence === 'monthly') s.setUTCMonth(s.getUTCMonth() + i);
    const e = new Date(s.getTime() + duration);
    occurrences.push({
      ...event,
      occurrence_index: i,
      occurrence_start: s.toISOString(),
      occurrence_end: e.toISOString(),
    });
  }
  return occurrences;
}

export async function handleCalendarRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  db: DatabaseSync
): Promise<boolean> {
  const method = (req.method || 'GET').toUpperCase();
  const path = url.pathname;

  if (path === '/api/calendar/events' && method === 'GET') {
    const session = requireAuth(db, req);
    const rows = db.prepare(`
      SELECT c.*, u.name as owner_name,
        m.title as linked_meeting_title, m.room_code as linked_meeting_code,
        e.title as linked_exam_title, e.exam_code as linked_exam_code
      FROM calendar_events c
      JOIN users u ON u.id = c.user_id
      LEFT JOIN meetings m ON m.id = c.linked_meeting_id
      LEFT JOIN exams e ON e.id = c.linked_exam_id
      WHERE c.is_shared = 1 OR c.user_id = ?
      ORDER BY c.start_time ASC
    `).all(session.user_id) as Array<Record<string, unknown>>;

    const occurrences = rows.flatMap(expandOccurrences).sort((a, b) =>
      Date.parse(String(a.occurrence_start)) - Date.parse(String(b.occurrence_start))
    );

    sendJson(res, 200, { events: rows, occurrences });
    return true;
  }

  if (path === '/api/calendar/events' && method === 'POST') {
    const session = requireAuth(db, req);
    const body = await readJsonBody(req);

    const title = requireString(body.title, 'title', { min: 2, max: 160 });
    const description = optionalString(body.description, 'description', 1500);
    const eventType = requireEnum(body.eventType, 'eventType', ['class', 'meeting', 'exam', 'study_session', 'reminder'] as const);
    const startTime = requireIsoDate(body.startTime, 'startTime');
    const endTime = requireIsoDate(body.endTime, 'endTime');
    if (Date.parse(endTime) <= Date.parse(startTime)) {
      throw new HttpError(400, 'INVALID_TIME_RANGE', 'End time must be after start time.');
    }
    const timezone = optionalString(body.timezone, 'timezone', 64) || 'UTC';
    const recurrence = body.recurrence ? requireEnum(body.recurrence, 'recurrence', ['none', 'daily', 'weekly', 'monthly'] as const) : 'none';
    const recurrenceCount = recurrence === 'none' ? 1 : requireInt(body.recurrenceCount ?? 4, 'recurrenceCount', 1, 30);
    const reminderMinutes = requireInt(body.reminderMinutes ?? 15, 'reminderMinutes', 0, 1440);
    const linkedMeetingId = optionalString(body.linkedMeetingId, 'linkedMeetingId', 120) || null;
    const linkedExamId = optionalString(body.linkedExamId, 'linkedExamId', 120) || null;
    const location = optionalString(body.location, 'location', 160) || 'Celestial Virtual Room';
    const isShared = session.user.role === 'learner' ? (optionalBool(body.isShared, false) ? 1 : 0) : (optionalBool(body.isShared, true) ? 1 : 0);

    // Learners cannot publish shared classes/exams as official course calendar items unless personal
    if (session.user.role === 'learner' && (eventType === 'class' || eventType === 'exam') && isShared === 1) {
      throw new HttpError(403, 'FORBIDDEN', 'Only instructors or administrators can publish shared classes or exams.');
    }

    const eventId = newId('evt');
    db.prepare(`
      INSERT INTO calendar_events (id, user_id, title, description, event_type, start_time, end_time, timezone, recurrence, recurrence_count, reminder_minutes, linked_meeting_id, linked_exam_id, location, is_shared)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      eventId, session.user_id, title, description, eventType, startTime, endTime,
      timezone, recurrence, recurrenceCount, reminderMinutes, linkedMeetingId, linkedExamId, location, isShared
    );

    recordAuditEvent(db, {
      actorUserId: session.user_id,
      entityType: 'calendar_event',
      entityId: eventId,
      eventType: 'calendar_event_created',
      details: { title, eventType, startTime },
      ipAddress: getClientIp(req),
    });

    const event = db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(eventId);
    sendJson(res, 201, { event });
    return true;
  }

  const itemMatch = path.match(/^\/api\/calendar\/events\/([^/]+)$/);
  if (itemMatch && method === 'PUT') {
    const session = requireAuth(db, req);
    const eventId = decodeURIComponent(itemMatch[1]);
    const existing = db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(eventId) as Record<string, unknown> | undefined;
    if (!existing) throw new HttpError(404, 'EVENT_NOT_FOUND', 'Calendar event not found.');
    if (existing.user_id !== session.user_id && session.user.role !== 'admin') {
      throw new HttpError(403, 'FORBIDDEN', 'You can only edit events you created.');
    }

    const body = await readJsonBody(req);
    const title = body.title !== undefined ? requireString(body.title, 'title', { min: 2, max: 160 }) : String(existing.title);
    const description = body.description !== undefined ? optionalString(body.description, 'description', 1500) : String(existing.description);
    const eventType = body.eventType !== undefined ? requireEnum(body.eventType, 'eventType', ['class', 'meeting', 'exam', 'study_session', 'reminder'] as const) : String(existing.event_type);
    const startTime = body.startTime !== undefined ? requireIsoDate(body.startTime, 'startTime') : String(existing.start_time);
    const endTime = body.endTime !== undefined ? requireIsoDate(body.endTime, 'endTime') : String(existing.end_time);
    if (Date.parse(endTime) <= Date.parse(startTime)) {
      throw new HttpError(400, 'INVALID_TIME_RANGE', 'End time must be after start time.');
    }
    const timezone = body.timezone !== undefined ? (optionalString(body.timezone, 'timezone', 64) || 'UTC') : String(existing.timezone);
    const recurrence = body.recurrence !== undefined ? requireEnum(body.recurrence, 'recurrence', ['none', 'daily', 'weekly', 'monthly'] as const) : String(existing.recurrence);
    const recurrenceCount = body.recurrenceCount !== undefined ? requireInt(body.recurrenceCount, 'recurrenceCount', 1, 30) : Number(existing.recurrence_count);
    const reminderMinutes = body.reminderMinutes !== undefined ? requireInt(body.reminderMinutes, 'reminderMinutes', 0, 1440) : Number(existing.reminder_minutes);
    const location = body.location !== undefined ? optionalString(body.location, 'location', 160) : String(existing.location);

    db.prepare(`
      UPDATE calendar_events
      SET title = ?, description = ?, event_type = ?, start_time = ?, end_time = ?, timezone = ?, recurrence = ?, recurrence_count = ?, reminder_minutes = ?, location = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(title, description, eventType, startTime, endTime, timezone, recurrence, recurrenceCount, reminderMinutes, location, eventId);

    const updated = db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(eventId);
    sendJson(res, 200, { event: updated });
    return true;
  }

  if (itemMatch && method === 'DELETE') {
    const session = requireAuth(db, req);
    const eventId = decodeURIComponent(itemMatch[1]);
    const existing = db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(eventId) as Record<string, unknown> | undefined;
    if (!existing) throw new HttpError(404, 'EVENT_NOT_FOUND', 'Calendar event not found.');
    if (existing.user_id !== session.user_id && session.user.role !== 'admin') {
      throw new HttpError(403, 'FORBIDDEN', 'You can only delete events you created.');
    }
    db.prepare('DELETE FROM calendar_events WHERE id = ?').run(eventId);
    sendJson(res, 200, { ok: true });
    return true;
  }

  return false;
}
