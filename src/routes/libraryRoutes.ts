import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { recordAuditEvent, requireAuth, requireRole } from '../security/auth.ts';
import { newId } from '../security/crypto.ts';
import { HttpError, optionalBool, optionalString, requireEnum, requireInt, requireString } from '../security/validate.ts';
import type { PrivateObjectStorage } from '../storage/objectStorage.ts';
import { getClientIp, readJsonBody, sendJson } from './httpUtils.ts';

export async function handleLibraryRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  db: DatabaseSync,
  storage: PrivateObjectStorage
): Promise<boolean> {
  const method = (req.method || 'GET').toUpperCase();
  const path = url.pathname;

  if (path === '/api/library' && method === 'GET') {
    const session = requireAuth(db, req);
    const q = (url.searchParams.get('q') || '').trim().toLowerCase();
    const category = (url.searchParams.get('category') || '').trim();
    const bookmarkedOnly = url.searchParams.get('bookmarked') === '1';

    const isStaff = session.user.role === 'instructor' || session.user.role === 'admin';
    const rows = db.prepare(`
      SELECT r.*, u.name as uploader_name,
        CASE WHEN b.id IS NOT NULL THEN 1 ELSE 0 END as is_bookmarked,
        COALESCE(rp.progress_percent, 0) as progress_percent,
        COALESCE(rp.last_note, '') as last_note
      FROM library_resources r
      JOIN users u ON u.id = r.uploaded_by
      LEFT JOIN bookmarks b ON b.resource_id = r.id AND b.user_id = ?
      LEFT JOIN reading_progress rp ON rp.resource_id = r.id AND rp.user_id = ?
      WHERE ${isStaff ? '1=1' : "r.visibility = 'all'"}
      ORDER BY r.created_at DESC
    `).all(session.user_id, session.user_id) as Array<Record<string, unknown>>;

    const filtered = rows.filter((r) => {
      if (category === 'protected_notes') {
        if (Number(r.allow_download) !== 0 && Number(r.prevent_screenshot_deterrent) !== 1) return false;
      } else if (category && category !== 'all' && r.category !== category) {
        return false;
      }
      if (bookmarkedOnly && !r.is_bookmarked) return false;
      if (q) {
        const hay = `${r.title} ${r.author} ${r.subject} ${r.description}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    sendJson(res, 200, { resources: filtered });
    return true;
  }

  // Create/upload library resource (instructor or admin)
  if (path === '/api/library' && method === 'POST') {
    const session = requireAuth(db, req);
    requireRole(session, ['instructor', 'admin']);
    const body = await readJsonBody(req, 12 * 1024 * 1024);

    const title = requireString(body.title, 'title', { min: 2, max: 180 });
    const author = optionalString(body.author, 'author', 120) || session.user.name;
    const category = requireEnum(body.category, 'category', ['book', 'guide', 'course', 'material'] as const);
    const subject = optionalString(body.subject, 'subject', 100) || 'General';
    const description = optionalString(body.description, 'description', 1500);
    const contentMarkdown = optionalString(body.contentMarkdown, 'contentMarkdown', 50000);
    const visibility = body.visibility ? requireEnum(body.visibility, 'visibility', ['all', 'instructors_only'] as const) : 'all';
    const allowDownload = optionalBool(body.allowDownload, true) ? 1 : 0;
    const preventScreenshotDeterrent = optionalBool(body.preventScreenshotDeterrent, allowDownload === 0) ? 1 : 0;

    const resourceId = newId('lib');
    let storageKey: string | null = null;
    let fileName: string | null = null;
    let mimeType: string | null = null;
    let sizeBytes = 0;

    if (typeof body.fileBase64 === 'string' && body.fileBase64.length > 0) {
      const rawName = optionalString(body.fileName, 'fileName', 160) || `${resourceId}.txt`;
      fileName = rawName.replace(/[^a-zA-Z0-9._-]/g, '_');
      mimeType = optionalString(body.mimeType, 'mimeType', 120) || 'application/octet-stream';
      const allowedMimes = ['application/pdf', 'text/plain', 'text/markdown', 'image/png', 'image/jpeg', 'application/octet-stream'];
      if (!allowedMimes.some((m) => mimeType?.startsWith(m.split('/')[0]) || mimeType === m)) {
        throw new HttpError(400, 'UNSUPPORTED_FILE_TYPE', 'Unsupported file MIME type for digital library.');
      }
      const buf = Buffer.from(body.fileBase64, 'base64');
      if (buf.byteLength > 10 * 1024 * 1024) {
        throw new HttpError(413, 'FILE_TOO_LARGE', 'Uploaded file cannot exceed 10MB.');
      }
      storageKey = `library/${resourceId}/${fileName}`;
      sizeBytes = storage.writeObject(storageKey, buf);
    }

    db.prepare(`
      INSERT INTO library_resources (id, title, author, category, subject, description, content_markdown, storage_key, file_name, mime_type, size_bytes, is_sample, visibility, uploaded_by, allow_download, prevent_screenshot_deterrent)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
    `).run(resourceId, title, author, category, subject, description, contentMarkdown, storageKey, fileName, mimeType, sizeBytes, visibility, session.user_id, allowDownload, preventScreenshotDeterrent);

    recordAuditEvent(db, {
      actorUserId: session.user_id,
      entityType: 'library_resource',
      entityId: resourceId,
      eventType: 'library_resource_created',
      details: { title, category, hasFile: Boolean(storageKey) },
      ipAddress: getClientIp(req),
    });

    const resource = db.prepare('SELECT * FROM library_resources WHERE id = ?').get(resourceId);
    sendJson(res, 201, { resource });
    return true;
  }

  // Authorized download of private library file
  const fileMatch = path.match(/^\/api\/library\/([^/]+)\/file$/);
  if (fileMatch && method === 'GET') {
    const session = requireAuth(db, req);
    const resourceId = decodeURIComponent(fileMatch[1]);
    const resRow = db.prepare('SELECT * FROM library_resources WHERE id = ?').get(resourceId) as Record<string, unknown> | undefined;
    if (!resRow || !resRow.storage_key) {
      throw new HttpError(404, 'FILE_NOT_FOUND', 'No downloadable file attached to this resource.');
    }
    if (resRow.visibility === 'instructors_only' && session.user.role === 'learner') {
      throw new HttpError(403, 'FORBIDDEN', 'This resource is restricted to instructors and administrators.');
    }
    const inlineMode = url.searchParams.get('inline') === '1';
    if (Number(resRow.allow_download) === 0 && !inlineMode) {
      recordAuditEvent(db, {
        actorUserId: session.user_id,
        entityType: 'library_resource',
        entityId: resourceId,
        eventType: 'blocked_download_attempt',
        severity: 'warning',
        ipAddress: getClientIp(req),
      });
      throw new HttpError(403, 'DOWNLOAD_DISABLED', 'Downloads are disabled for this view-only protected digital note.');
    }
    const buf = storage.readObject(String(resRow.storage_key));
    if (!buf) throw new HttpError(404, 'FILE_NOT_FOUND', 'File missing from private storage.');

    const disposition = inlineMode ? 'inline' : 'attachment';
    const safeName = String(resRow.file_name || 'resource').replace(/"/g, '');
    res.writeHead(200, {
      'Content-Type': String(resRow.mime_type || 'application/octet-stream'),
      'Content-Length': String(buf.byteLength),
      'Content-Disposition': `${disposition}; filename="${safeName}"`,
      'Cache-Control': 'private, no-store',
    });
    res.end(buf);
    return true;
  }

  // Toggle bookmark
  const bookmarkMatch = path.match(/^\/api\/library\/([^/]+)\/bookmark$/);
  if (bookmarkMatch && method === 'POST') {
    const session = requireAuth(db, req);
    const resourceId = decodeURIComponent(bookmarkMatch[1]);
    const exists = db.prepare('SELECT id FROM library_resources WHERE id = ?').get(resourceId);
    if (!exists) throw new HttpError(404, 'RESOURCE_NOT_FOUND', 'Library resource not found.');

    const existing = db.prepare('SELECT id FROM bookmarks WHERE user_id = ? AND resource_id = ?').get(session.user_id, resourceId) as { id: string } | undefined;
    if (existing) {
      db.prepare('DELETE FROM bookmarks WHERE id = ?').run(existing.id);
      sendJson(res, 200, { bookmarked: false });
    } else {
      db.prepare('INSERT INTO bookmarks (id, user_id, resource_id) VALUES (?, ?, ?)').run(newId('bmk'), session.user_id, resourceId);
      sendJson(res, 200, { bookmarked: true });
    }
    return true;
  }

  // Update reading progress
  const progressMatch = path.match(/^\/api\/library\/([^/]+)\/progress$/);
  if (progressMatch && method === 'PUT') {
    const session = requireAuth(db, req);
    const resourceId = decodeURIComponent(progressMatch[1]);
    const exists = db.prepare('SELECT id FROM library_resources WHERE id = ?').get(resourceId);
    if (!exists) throw new HttpError(404, 'RESOURCE_NOT_FOUND', 'Library resource not found.');

    const body = await readJsonBody(req);
    const progressPercent = requireInt(body.progressPercent, 'progressPercent', 0, 100);
    const lastNote = optionalString(body.lastNote, 'lastNote', 1000);

    db.prepare(`
      INSERT INTO reading_progress (id, user_id, resource_id, progress_percent, last_note, updated_at)
      VALUES (?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(user_id, resource_id) DO UPDATE SET
        progress_percent = excluded.progress_percent,
        last_note = excluded.last_note,
        updated_at = datetime('now')
    `).run(newId('prg'), session.user_id, resourceId, progressPercent, lastNote);

    sendJson(res, 200, { progressPercent, lastNote });
    return true;
  }

  // Log protected note deterrent event (copy/print/screenshot key attempt)
  const deterrentMatch = path.match(/^\/api\/library\/([^/]+)\/deterrent-event$/);
  if (deterrentMatch && method === 'POST') {
    const session = requireAuth(db, req);
    const resourceId = decodeURIComponent(deterrentMatch[1]);
    const body = await readJsonBody(req);
    const trigger = optionalString(body.trigger, 'trigger', 80) || 'capture_deterrent';
    recordAuditEvent(db, {
      actorUserId: session.user_id,
      entityType: 'library_resource',
      entityId: resourceId,
      eventType: 'protected_note_deterrent',
      severity: 'warning',
      details: { trigger },
      ipAddress: getClientIp(req),
    });
    sendJson(res, 201, { ok: true });
    return true;
  }

  // Delete resource (admin or uploader)
  const delMatch = path.match(/^\/api\/library\/([^/]+)$/);
  if (delMatch && method === 'DELETE') {
    const session = requireAuth(db, req);
    const resourceId = decodeURIComponent(delMatch[1]);
    const resRow = db.prepare('SELECT * FROM library_resources WHERE id = ?').get(resourceId) as Record<string, unknown> | undefined;
    if (!resRow) throw new HttpError(404, 'RESOURCE_NOT_FOUND', 'Library resource not found.');
    if (session.user.role !== 'admin' && resRow.uploaded_by !== session.user_id) {
      throw new HttpError(403, 'FORBIDDEN', 'Only the uploader or administrator can delete this resource.');
    }
    if (resRow.storage_key) {
      storage.deleteObject(String(resRow.storage_key));
    }
    db.prepare('DELETE FROM library_resources WHERE id = ?').run(resourceId);
    sendJson(res, 200, { ok: true });
    return true;
  }

  return false;
}
