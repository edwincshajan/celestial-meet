import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { generateOpaqueToken, newId, sha256Hex, timingSafeEqualStr } from './crypto.ts';
import { HttpError } from './validate.ts';

export type UserRole = 'learner' | 'instructor' | 'admin';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  department: string;
  avatar_color: string;
  avatar_url: string;
  is_active: number;
}

export interface AuthSession {
  id: string;
  user_id: string;
  csrf_token: string;
  expires_at: string;
  user: AuthUser;
}

export const SESSION_COOKIE_NAME = 'cm_session';

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) result[key] = decodeURIComponent(val);
  }
  return result;
}

export function createSession(
  db: DatabaseSync,
  userId: string,
  req: IncomingMessage
): { sessionToken: string; csrfToken: string; expiresAt: string } {
  const sessionToken = generateOpaqueToken(32);
  const csrfToken = generateOpaqueToken(24);
  const tokenHash = sha256Hex(sessionToken);
  const expiresAt = new Date(Date.now() + 7 * 24 * 3600_000).toISOString();
  const ip = req.socket?.remoteAddress || null;
  const ua = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].slice(0, 250) : null;

  db.prepare(`
    INSERT INTO sessions (id, user_id, token_hash, csrf_token, expires_at, ip_address, user_agent)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(newId('ses'), userId, tokenHash, csrfToken, expiresAt, ip, ua);

  return { sessionToken, csrfToken, expiresAt };
}

export function setSessionCookie(res: ServerResponse, token: string, isProd: boolean): void {
  const flags = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${7 * 24 * 3600}`,
  ];
  if (isProd) flags.push('Secure');
  res.setHeader('Set-Cookie', flags.join('; '));
}

export function clearSessionCookie(res: ServerResponse): void {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

export function getAuthSession(db: DatabaseSync, req: IncomingMessage): AuthSession | null {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token) return null;
  const tokenHash = sha256Hex(token);

  const row = db.prepare(`
    SELECT s.id as session_id, s.user_id, s.csrf_token, s.expires_at,
           u.email, u.name, u.role, u.department, u.avatar_color, u.avatar_url, u.is_active
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
  `).get(tokenHash) as {
    session_id: string;
    user_id: string;
    csrf_token: string;
    expires_at: string;
    email: string;
    name: string;
    role: UserRole;
    department: string;
    avatar_color: string;
    avatar_url: string;
    is_active: number;
  } | undefined;

  if (!row) return null;
  if (Date.parse(row.expires_at) <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(row.session_id);
    return null;
  }
  if (!row.is_active) return null;

  return {
    id: row.session_id,
    user_id: row.user_id,
    csrf_token: row.csrf_token,
    expires_at: row.expires_at,
    user: {
      id: row.user_id,
      email: row.email,
      name: row.name,
      role: row.role,
      department: row.department,
      avatar_color: row.avatar_color,
      avatar_url: row.avatar_url || '',
      is_active: row.is_active,
    },
  };
}

export function requireAuth(db: DatabaseSync, req: IncomingMessage): AuthSession {
  const session = getAuthSession(db, req);
  if (!session) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Authentication required. Please sign in.');
  }
  return session;
}

export function requireRole(session: AuthSession, allowedRoles: readonly UserRole[]): void {
  if (!allowedRoles.includes(session.user.role)) {
    throw new HttpError(403, 'FORBIDDEN', 'You do not have permission to perform this action.');
  }
}

export function verifyCsrf(session: AuthSession | null, req: IncomingMessage): void {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
  if (!session) return; // Unauthenticated public endpoints (login/register/guest-join) don't have session CSRF yet, checked via Origin/rate limit
  const headerToken = req.headers['x-csrf-token'];
  if (typeof headerToken !== 'string' || !timingSafeEqualStr(headerToken, session.csrf_token)) {
    throw new HttpError(403, 'CSRF_INVALID', 'Invalid or missing CSRF token.');
  }
}

export function recordAuditEvent(
  db: DatabaseSync,
  params: {
    actorUserId?: string | null;
    entityType: string;
    entityId: string;
    attemptId?: string | null;
    eventType: string;
    severity?: 'info' | 'warning' | 'alert';
    details?: Record<string, unknown>;
    ipAddress?: string | null;
  }
): void {
  db.prepare(`
    INSERT INTO audit_events (id, actor_user_id, entity_type, entity_id, attempt_id, event_type, severity, details_json, ip_address)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    newId('aud'),
    params.actorUserId ?? null,
    params.entityType,
    params.entityId,
    params.attemptId ?? null,
    params.eventType,
    params.severity ?? 'info',
    JSON.stringify(params.details ?? {}),
    params.ipAddress ?? null
  );
}
