import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { persistEnvUpdates, type AppConfig } from '../config/env.ts';
import { createSession, recordAuditEvent, requireAuth, requireRole, setSessionCookie } from '../security/auth.ts';
import { HttpError, optionalBool, optionalString, requireEnum, requireString } from '../security/validate.ts';
import type { PrivateObjectStorage } from '../storage/objectStorage.ts';
import { getClientIp, readJsonBody, sendJson } from './httpUtils.ts';
import { getOAuthProvidersStatus, getRequestOrigin } from './authRoutes.ts';
import { buildIceConfig } from './meetingsRoutes.ts';

export async function handleAdminRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  db: DatabaseSync,
  config: AppConfig,
  storage: PrivateObjectStorage
): Promise<boolean> {
  const method = (req.method || 'GET').toUpperCase();
  const path = url.pathname;

  // Dashboard overview for authenticated user
  if (path === '/api/dashboard' && method === 'GET') {
    const session = requireAuth(db, req);
    const liveMeetings = db.prepare(`
      SELECT m.*, u.name as host_name,
        (SELECT COUNT(*) FROM participants p WHERE p.meeting_id = m.id AND p.status IN ('admitted', 'muted')) as active_participants
      FROM meetings m JOIN users u ON u.id = m.host_id
      WHERE m.status IN ('live', 'waiting') ORDER BY CASE m.status WHEN 'live' THEN 0 ELSE 1 END, m.created_at DESC LIMIT 6
    `).all();
    const upcomingEvents = db.prepare(`
      SELECT c.*, m.room_code as linked_meeting_code, e.exam_code as linked_exam_code
      FROM calendar_events c
      LEFT JOIN meetings m ON m.id = c.linked_meeting_id
      LEFT JOIN exams e ON e.id = c.linked_exam_id
      WHERE (c.is_shared = 1 OR c.user_id = ?) AND c.end_time >= ?
      ORDER BY c.start_time ASC LIMIT 6
    `).all(session.user_id, new Date().toISOString());
    const publishedExams = db.prepare(`
      SELECT e.*, (SELECT COUNT(*) FROM attempts a WHERE a.exam_id = e.id AND a.user_id = ?) as my_attempts
      FROM exams e WHERE e.status = 'published' ORDER BY e.created_at DESC LIMIT 6
    `).all(session.user_id);
    const bookmarks = db.prepare(`
      SELECT r.id, r.title, r.category, r.subject, r.is_sample, COALESCE(rp.progress_percent, 0) as progress_percent
      FROM bookmarks b
      JOIN library_resources r ON r.id = b.resource_id
      LEFT JOIN reading_progress rp ON rp.resource_id = r.id AND rp.user_id = b.user_id
      WHERE b.user_id = ?
      ORDER BY b.created_at DESC LIMIT 6
    `).all(session.user_id);
    const unreadMail = db.prepare('SELECT COUNT(*) as c FROM mail_messages WHERE recipient_id = ? AND is_read = 0').get(session.user_id) as { c: number };

    sendJson(res, 200, {
      user: session.user,
      liveMeetings,
      upcomingEvents,
      publishedExams,
      bookmarks,
      unreadMailCount: unreadMail.c,
      iceStatus: buildIceConfig(config, session.user_id).mediaStatus,
    });
    return true;
  }

  // Admin: overview, users, audit log, settings
  if (path === '/api/admin/overview' && method === 'GET') {
    const session = requireAuth(db, req);
    requireRole(session, ['admin']);

    const users = db.prepare(`
      SELECT id, email, name, role, department, avatar_color, is_active, created_at
      FROM users ORDER BY created_at DESC
    `).all();
    const auditEvents = db.prepare(`
      SELECT ae.*, u.name as actor_name, u.email as actor_email
      FROM audit_events ae LEFT JOIN users u ON u.id = ae.actor_user_id
      ORDER BY ae.created_at DESC LIMIT 100
    `).all();
    const settingsRows = db.prepare('SELECT key, value_json, updated_at FROM platform_settings').all() as Array<{ key: string; value_json: string; updated_at: string }>;
    const settings: Record<string, unknown> = {};
    for (const row of settingsRows) {
      settings[row.key] = JSON.parse(row.value_json);
    }

    const counts = {
      users: (db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number }).c,
      meetings: (db.prepare('SELECT COUNT(*) as c FROM meetings').get() as { c: number }).c,
      exams: (db.prepare('SELECT COUNT(*) as c FROM exams').get() as { c: number }).c,
      attempts: (db.prepare('SELECT COUNT(*) as c FROM attempts').get() as { c: number }).c,
      library: (db.prepare('SELECT COUNT(*) as c FROM library_resources').get() as { c: number }).c,
      recordings: (db.prepare(`SELECT COUNT(*) as c FROM recordings WHERE status != 'deleted'`).get() as { c: number }).c,
    };

    sendJson(res, 200, {
      users,
      auditEvents,
      settings,
      counts,
      diagnostics: {
        media: buildIceConfig(config, session.user_id).mediaStatus,
        storage: storage.getDiagnostics(),
        oauth: getOAuthProvidersStatus(config, getRequestOrigin(req, config)),
      },
    });
    return true;
  }

  const userPatchMatch = path.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (userPatchMatch && method === 'PATCH') {
    const session = requireAuth(db, req);
    requireRole(session, ['admin']);
    const targetId = decodeURIComponent(userPatchMatch[1]);
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId) as Record<string, unknown> | undefined;
    if (!target) throw new HttpError(404, 'USER_NOT_FOUND', 'User not found.');

    const body = await readJsonBody(req);
    const nextRole = body.role ? requireEnum(body.role, 'role', ['learner', 'instructor', 'admin'] as const) : String(target.role);
    const nextActive = body.isActive !== undefined ? (optionalBool(body.isActive, true) ? 1 : 0) : Number(target.is_active);

    if (targetId === session.user_id && (nextRole !== 'admin' || nextActive === 0)) {
      throw new HttpError(400, 'SELF_LOCKOUT', 'You cannot remove your own admin role or deactivate your own account.');
    }

    db.prepare(`UPDATE users SET role = ?, is_active = ?, updated_at = datetime('now') WHERE id = ?`).run(nextRole, nextActive, targetId);
    recordAuditEvent(db, {
      actorUserId: session.user_id,
      entityType: 'user',
      entityId: targetId,
      eventType: 'admin_user_updated',
      severity: 'warning',
      details: { role: nextRole, isActive: Boolean(nextActive) },
      ipAddress: getClientIp(req),
    });

    const updated = db.prepare('SELECT id, email, name, role, department, is_active FROM users WHERE id = ?').get(targetId);
    sendJson(res, 200, { user: updated });
    return true;
  }

  if (path === '/api/admin/settings' && method === 'PUT') {
    const session = requireAuth(db, req);
    requireRole(session, ['admin']);
    const body = await readJsonBody(req);

    if (body.securityPolicy && typeof body.securityPolicy === 'object') {
      db.prepare(`
        INSERT INTO platform_settings (key, value_json, updated_at)
        VALUES ('security_policy', ?, datetime('now'))
        ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = datetime('now')
      `).run(JSON.stringify(body.securityPolicy));
    }

    recordAuditEvent(db, {
      actorUserId: session.user_id,
      entityType: 'platform_settings',
      entityId: 'security_policy',
      eventType: 'settings_updated',
      severity: 'warning',
      ipAddress: getClientIp(req),
    });

    sendJson(res, 200, { ok: true });
    return true;
  }

  if (path === '/api/admin/oauth-config' && method === 'POST') {
    const session = requireAuth(db, req);
    requireRole(session, ['admin']);
    const body = await readJsonBody(req);
    const updates: Record<string, string | undefined> = {};

    const provider = body.clearProvider === 'google' || body.clearProvider === 'apple' ? body.clearProvider : null;
    if (provider === 'google') {
      config.googleClientId = undefined;
      config.googleClientSecret = undefined;
      config.googleRedirectUri = undefined;
      updates.GOOGLE_CLIENT_ID = '';
      updates.GOOGLE_CLIENT_SECRET = '';
      updates.GOOGLE_REDIRECT_URI = '';
    } else if (provider === 'apple') {
      config.appleClientId = undefined;
      config.appleTeamId = undefined;
      config.appleKeyId = undefined;
      config.applePrivateKey = undefined;
      config.appleRedirectUri = undefined;
      updates.APPLE_CLIENT_ID = '';
      updates.APPLE_TEAM_ID = '';
      updates.APPLE_KEY_ID = '';
      updates.APPLE_PRIVATE_KEY = '';
      updates.APPLE_REDIRECT_URI = '';
    } else {
      const gId = optionalString(body.googleClientId, 'googleClientId', 500);
      const gSec = optionalString(body.googleClientSecret, 'googleClientSecret', 500);
      const gUri = optionalString(body.googleRedirectUri, 'googleRedirectUri', 500);
      if (gId !== undefined) {
        config.googleClientId = gId || undefined;
        updates.GOOGLE_CLIENT_ID = gId;
      }
      if (gSec !== undefined) {
        config.googleClientSecret = gSec || undefined;
        updates.GOOGLE_CLIENT_SECRET = gSec;
      }
      if (gUri !== undefined) {
        if (gUri) {
          try { new URL(gUri); } catch { throw new HttpError(400, 'INVALID_REDIRECT_URI', 'Google redirect URI must be a valid URL.'); }
        }
        config.googleRedirectUri = gUri || undefined;
        updates.GOOGLE_REDIRECT_URI = gUri;
      }

      const aId = optionalString(body.appleClientId, 'appleClientId', 500);
      const aTeam = optionalString(body.appleTeamId, 'appleTeamId', 120);
      const aKey = optionalString(body.appleKeyId, 'appleKeyId', 120);
      const aPriv = optionalString(body.applePrivateKey, 'applePrivateKey', 8000);
      const aUri = optionalString(body.appleRedirectUri, 'appleRedirectUri', 500);
      if (aId !== undefined) {
        config.appleClientId = aId || undefined;
        updates.APPLE_CLIENT_ID = aId;
      }
      if (aTeam !== undefined) {
        config.appleTeamId = aTeam || undefined;
        updates.APPLE_TEAM_ID = aTeam;
      }
      if (aKey !== undefined) {
        config.appleKeyId = aKey || undefined;
        updates.APPLE_KEY_ID = aKey;
      }
      if (aPriv !== undefined) {
        const normalizedKey = aPriv ? aPriv.replace(/\\n/g, '\n') : '';
        config.applePrivateKey = normalizedKey || undefined;
        updates.APPLE_PRIVATE_KEY = normalizedKey;
      }
      if (aUri !== undefined) {
        if (aUri) {
          try { new URL(aUri); } catch { throw new HttpError(400, 'INVALID_REDIRECT_URI', 'Apple redirect URI must be a valid URL.'); }
        }
        config.appleRedirectUri = aUri || undefined;
        updates.APPLE_REDIRECT_URI = aUri;
      }
    }

    persistEnvUpdates(updates);
    const oauth = getOAuthProvidersStatus(config, getRequestOrigin(req, config));
    recordAuditEvent(db, {
      actorUserId: session.user_id,
      entityType: 'platform_settings',
      entityId: 'oauth_providers',
      eventType: 'admin_oauth_config_updated',
      severity: 'warning',
      details: {
        googleConfigured: oauth.google.configured,
        appleConfigured: oauth.apple.configured,
        cleared: provider,
      },
      ipAddress: getClientIp(req),
    });

    sendJson(res, 200, { ok: true, oauth });
    return true;
  }

  // Admin-only role/view switcher (requires active authenticated admin session + CSRF)
  if (path === '/api/admin/switch-user' && method === 'POST') {
    const session = requireAuth(db, req);
    requireRole(session, ['admin']);
    const body = await readJsonBody(req);
    const email = requireString(body.email, 'email', { min: 3, max: 160 }).toLowerCase();

    const target = db.prepare(`
      SELECT id, email, name, role, department, avatar_color, avatar_url, is_active
      FROM users WHERE LOWER(email) = ?
    `).get(email) as {
      id: string;
      email: string;
      name: string;
      role: string;
      department: string;
      avatar_color: string;
      avatar_url: string;
      is_active: number;
    } | undefined;

    if (!target || !target.is_active) {
      throw new HttpError(404, 'USER_NOT_FOUND', 'Target user account not found or disabled.');
    }

    db.prepare('DELETE FROM sessions WHERE id = ?').run(session.id);
    const nextSess = createSession(db, target.id, req);
    setSessionCookie(res, nextSess.sessionToken, config.isProd);

    recordAuditEvent(db, {
      actorUserId: session.user_id,
      entityType: 'user',
      entityId: target.id,
      eventType: 'admin_switch_user',
      severity: 'warning',
      details: { targetEmail: target.email, targetRole: target.role },
      ipAddress: getClientIp(req),
    });

    sendJson(res, 200, {
      user: target,
      csrfToken: nextSess.csrfToken,
    });
    return true;
  }

  return false;
}
