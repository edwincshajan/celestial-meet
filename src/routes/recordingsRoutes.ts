import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { recordAuditEvent, requireAuth, requireRole } from '../security/auth.ts';
import { newId } from '../security/crypto.ts';
import { HttpError, optionalString, requireInt, requireString } from '../security/validate.ts';
import type { PrivateObjectStorage } from '../storage/objectStorage.ts';
import { getClientIp, readBodyBuffer, readJsonBody, sendJson } from './httpUtils.ts';

export async function handleRecordingsRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  db: DatabaseSync,
  storage: PrivateObjectStorage
): Promise<boolean> {
  const method = (req.method || 'GET').toUpperCase();
  const path = url.pathname;

  if (path === '/api/recordings' && method === 'GET') {
    const session = requireAuth(db, req);
    let rows;
    if (session.user.role === 'admin') {
      rows = db.prepare(`
        SELECT r.*, m.title as meeting_title, m.room_code, u.name as creator_name
        FROM recordings r
        JOIN meetings m ON m.id = r.meeting_id
        JOIN users u ON u.id = r.created_by
        WHERE r.status != 'deleted'
        ORDER BY r.created_at DESC
      `).all();
    } else {
      rows = db.prepare(`
        SELECT r.*, m.title as meeting_title, m.room_code, u.name as creator_name
        FROM recordings r
        JOIN meetings m ON m.id = r.meeting_id
        JOIN users u ON u.id = r.created_by
        WHERE r.status = 'ready'
           OR (r.status != 'deleted' AND (
            r.created_by = ?
            OR m.host_id = ?
            OR EXISTS (SELECT 1 FROM participants p WHERE p.meeting_id = m.id AND p.user_id = ?)
          ))
        ORDER BY r.created_at DESC
      `).all(session.user_id, session.user_id, session.user_id);
    }
    sendJson(res, 200, { recordings: rows });
    return true;
  }

  if (path === '/api/recordings/init' && method === 'POST') {
    const session = requireAuth(db, req);
    requireRole(session, ['instructor', 'admin']);
    const body = await readJsonBody(req);
    const meetingId = requireString(body.meetingId, 'meetingId', { min: 4, max: 120 });
    const title = requireString(body.title, 'title', { min: 2, max: 160 });
    const mimeType = optionalString(body.mimeType, 'mimeType', 80) || 'video/webm';
    const totalChunks = requireInt(body.totalChunks ?? 1, 'totalChunks', 1, 10000);
    const captureMode = body.captureMode === 'server_sfu' ? 'server_sfu' : 'browser_fallback';

    const meeting = db.prepare('SELECT * FROM meetings WHERE id = ?').get(meetingId) as Record<string, unknown> | undefined;
    if (!meeting) throw new HttpError(404, 'MEETING_NOT_FOUND', 'Meeting not found.');
    if (meeting.host_id !== session.user_id && session.user.role !== 'admin') {
      throw new HttpError(403, 'FORBIDDEN', 'Only the meeting host or admin can save recordings.');
    }

    const recordingId = newId('rec');
    const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';
    const storageKey = `recordings/${meetingId}/${recordingId}.${ext}`;

    db.prepare(`
      INSERT INTO recordings (id, meeting_id, created_by, title, storage_key, mime_type, status, capture_mode, uploaded_chunks, total_chunks)
      VALUES (?, ?, ?, ?, ?, ?, 'uploading', ?, 0, ?)
    `).run(recordingId, meetingId, session.user_id, title, storageKey, mimeType, captureMode, totalChunks);

    sendJson(res, 201, { recordingId, storageKey });
    return true;
  }

  const chunkMatch = path.match(/^\/api\/recordings\/([^/]+)\/chunk$/);
  if (chunkMatch && method === 'PUT') {
    const session = requireAuth(db, req);
    const recordingId = decodeURIComponent(chunkMatch[1]);
    const rec = db.prepare('SELECT * FROM recordings WHERE id = ?').get(recordingId) as Record<string, unknown> | undefined;
    if (!rec) throw new HttpError(404, 'RECORDING_NOT_FOUND', 'Recording not found.');
    if (rec.created_by !== session.user_id && session.user.role !== 'admin') {
      throw new HttpError(403, 'FORBIDDEN', 'Not authorized to upload chunks for this recording.');
    }

    const indexParam = url.searchParams.get('index');
    const chunkIndex = requireInt(indexParam, 'index', 0, 10000);
    const buf = await readBodyBuffer(req, 25 * 1024 * 1024);
    storage.writeChunk(String(rec.storage_key), chunkIndex, buf);

    db.prepare('UPDATE recordings SET uploaded_chunks = MAX(uploaded_chunks, ?) WHERE id = ?').run(chunkIndex + 1, recordingId);
    sendJson(res, 200, { ok: true, recordingId, chunkIndex, bytes: buf.byteLength });
    return true;
  }

  const completeMatch = path.match(/^\/api\/recordings\/([^/]+)\/complete$/);
  if (completeMatch && method === 'POST') {
    const session = requireAuth(db, req);
    const recordingId = decodeURIComponent(completeMatch[1]);
    const rec = db.prepare('SELECT * FROM recordings WHERE id = ?').get(recordingId) as Record<string, unknown> | undefined;
    if (!rec) throw new HttpError(404, 'RECORDING_NOT_FOUND', 'Recording not found.');
    if (rec.created_by !== session.user_id && session.user.role !== 'admin') {
      throw new HttpError(403, 'FORBIDDEN', 'Not authorized to finalize this recording.');
    }

    const body = await readJsonBody(req);
    const totalChunks = requireInt(body.totalChunks ?? rec.total_chunks, 'totalChunks', 1, 10000);
    const durationSeconds = requireInt(body.durationSeconds ?? 0, 'durationSeconds', 0, 86400);
    const channelId = optionalString(body.channelId, 'channelId', 120) || null;

    const totalBytes = storage.assembleChunks(String(rec.storage_key), totalChunks);
    const completedAt = new Date().toISOString();

    db.prepare(`
      UPDATE recordings
      SET status = 'ready', size_bytes = ?, duration_seconds = ?, total_chunks = ?, uploaded_chunks = ?, channel_id = ?, completed_at = ?
      WHERE id = ?
    `).run(totalBytes, durationSeconds, totalChunks, totalChunks, channelId, completedAt, recordingId);

    recordAuditEvent(db, {
      actorUserId: session.user_id,
      entityType: 'recording',
      entityId: recordingId,
      eventType: 'recording_saved',
      details: { sizeBytes: totalBytes, durationSeconds },
      ipAddress: getClientIp(req),
    });

    const updated = db.prepare('SELECT * FROM recordings WHERE id = ?').get(recordingId);
    sendJson(res, 200, { recording: updated });
    return true;
  }

  const streamMatch = path.match(/^\/api\/recordings\/([^/]+)\/stream$/);
  if (streamMatch && method === 'GET') {
    const session = requireAuth(db, req);
    const recordingId = decodeURIComponent(streamMatch[1]);
    const rec = db.prepare(`
      SELECT r.*, m.host_id
      FROM recordings r JOIN meetings m ON m.id = r.meeting_id
      WHERE r.id = ? AND r.status = 'ready'
    `).get(recordingId) as Record<string, unknown> | undefined;
    if (!rec) throw new HttpError(404, 'RECORDING_NOT_FOUND', 'Recording not found or not ready.');

    const isParticipant = db.prepare(
      'SELECT 1 FROM participants WHERE meeting_id = ? AND user_id = ? LIMIT 1'
    ).get(String(rec.meeting_id), session.user_id);

    if (session.user.role !== 'admin' && session.user.role !== 'learner' && rec.created_by !== session.user_id && rec.host_id !== session.user_id && !isParticipant) {
      throw new HttpError(403, 'FORBIDDEN', 'You are not authorized to access this private recording.');
    }

    const storageKey = String(rec.storage_key);
    const fileSize = storage.getSize(storageKey);
    if (!fileSize) throw new HttpError(404, 'FILE_NOT_FOUND', 'Recording file is missing from private storage.');

    const download = url.searchParams.get('download') === '1';
    const rangeHeader = req.headers.range;
    const contentType = String(rec.mime_type || 'video/webm');

    if (rangeHeader && !download) {
      const m = rangeHeader.match(/bytes=(\d+)-(\d*)/);
      if (m) {
        const start = Number.parseInt(m[1], 10);
        const end = m[2] ? Math.min(Number.parseInt(m[2], 10), fileSize - 1) : fileSize - 1;
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(end - start + 1),
          'Content-Type': contentType,
          'Cache-Control': 'private, no-store',
        });
        storage.createReadStream(storageKey, start, end).pipe(res);
        return true;
      }
    }

    const headers: Record<string, string> = {
      'Content-Type': contentType,
      'Content-Length': String(fileSize),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, no-store',
    };
    if (download) {
      const safeName = String(rec.title).replace(/[^a-zA-Z0-9._-]+/g, '_');
      headers['Content-Disposition'] = `attachment; filename="${safeName}.webm"`;
    }
    res.writeHead(200, headers);
    storage.createReadStream(storageKey).pipe(res);
    return true;
  }

  const deleteMatch = path.match(/^\/api\/recordings\/([^/]+)$/);
  if (deleteMatch && method === 'DELETE') {
    const session = requireAuth(db, req);
    const recordingId = decodeURIComponent(deleteMatch[1]);
    const rec = db.prepare(`
      SELECT r.*, m.host_id FROM recordings r JOIN meetings m ON m.id = r.meeting_id WHERE r.id = ?
    `).get(recordingId) as Record<string, unknown> | undefined;
    if (!rec) throw new HttpError(404, 'RECORDING_NOT_FOUND', 'Recording not found.');
    if (session.user.role !== 'admin' && rec.created_by !== session.user_id && rec.host_id !== session.user_id) {
      throw new HttpError(403, 'FORBIDDEN', 'Only the host or an administrator can delete this recording.');
    }

    storage.deleteObject(String(rec.storage_key));
    db.prepare(`UPDATE recordings SET status = 'deleted' WHERE id = ?`).run(recordingId);
    recordAuditEvent(db, {
      actorUserId: session.user_id,
      entityType: 'recording',
      entityId: recordingId,
      eventType: 'recording_deleted',
      ipAddress: getClientIp(req),
    });
    sendJson(res, 200, { ok: true });
    return true;
  }

  return false;
}
