import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import type { AppConfig } from '../config/env.ts';
import { withTransaction } from '../db/client.ts';
import {
  clearSessionCookie,
  createSession,
  getAuthSession,
  recordAuditEvent,
  requireAuth,
  setSessionCookie,
} from '../security/auth.ts';
import { generateOpaqueToken, hashPassword, newId, sha256Hex, timingSafeEqualStr, verifyPassword } from '../security/crypto.ts';
import { publicRateLimiter } from '../security/rateLimit.ts';
import { HttpError, optionalString, requireEmail, requireEnum, requireString } from '../security/validate.ts';
import { getClientIp, readBodyBuffer, readJsonBody, sendJson } from './httpUtils.ts';

export function getRequestOrigin(req: IncomingMessage, config: AppConfig): string {
  const host = req.headers.host;
  if (!host) return config.appOrigin;
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto = typeof protoHeader === 'string' && protoHeader.trim() ? protoHeader.split(',')[0].trim() : 'http';
  return `${proto}://${host}`;
}

export function getOAuthProvidersStatus(config: AppConfig, requestOrigin?: string) {
  const origin = requestOrigin || config.appOrigin;
  const googleMissing: string[] = [];
  if (!config.googleClientId) googleMissing.push('GOOGLE_CLIENT_ID');
  if (!config.googleClientSecret) googleMissing.push('GOOGLE_CLIENT_SECRET');

  const appleMissing: string[] = [];
  if (!config.appleClientId) appleMissing.push('APPLE_CLIENT_ID');
  if (!config.appleTeamId) appleMissing.push('APPLE_TEAM_ID');
  if (!config.appleKeyId) appleMissing.push('APPLE_KEY_ID');
  if (!config.applePrivateKey) appleMissing.push('APPLE_PRIVATE_KEY');

  return {
    google: {
      configured: googleMissing.length === 0,
      missingEnvVars: googleMissing,
      redirectUri: config.googleRedirectUri || `${origin}/api/auth/oauth/google/callback`,
    },
    apple: {
      configured: appleMissing.length === 0,
      missingEnvVars: appleMissing,
      redirectUri: config.appleRedirectUri || `${origin}/api/auth/oauth/apple/callback`,
    },
  };
}

function sanitizeNextPath(raw: string | null): string {
  if (!raw) return '/app';
  if (raw.startsWith('/app') || raw.startsWith('/join/')) return raw;
  return '/app';
}

function decodeJwtPayload(jwtToken: string): Record<string, unknown> {
  const parts = jwtToken.split('.');
  if (parts.length !== 3) throw new Error('Malformed OIDC ID token.');
  return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
}

function createAppleClientSecret(config: AppConfig): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: config.appleKeyId })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      iss: config.appleTeamId,
      iat: nowSec,
      exp: nowSec + 300,
      aud: 'https://appleid.apple.com',
      sub: config.appleClientId,
    })
  ).toString('base64url');
  const signingInput = `${header}.${payload}`;
  const sig = crypto.sign('sha256', Buffer.from(signingInput, 'utf8'), {
    key: String(config.applePrivateKey),
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
  return `${signingInput}.${sig}`;
}

function redirectTo(res: ServerResponse, location: string): void {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' });
  res.end();
}

function upsertOAuthUser(
  db: DatabaseSync,
  params: { provider: 'google' | 'apple'; subject: string; email: string; name: string }
): { userId: string } {
  return withTransaction(db, () => {
    const existingLink = db.prepare(`
      SELECT u.id, u.is_active FROM oauth_identities oi
      JOIN users u ON u.id = oi.user_id
      WHERE oi.provider = ? AND oi.provider_subject = ?
    `).get(params.provider, params.subject) as { id: string; is_active: number } | undefined;

    if (existingLink) {
      if (!existingLink.is_active) throw new HttpError(403, 'ACCOUNT_DISABLED', 'This account has been deactivated.');
      return { userId: existingLink.id };
    }

    const email = params.email.toLowerCase();
    const existingUser = db.prepare('SELECT id, is_active FROM users WHERE email = ?').get(email) as { id: string; is_active: number } | undefined;
    let userId: string;
    if (existingUser) {
      if (!existingUser.is_active) throw new HttpError(403, 'ACCOUNT_DISABLED', 'This account has been deactivated.');
      userId = existingUser.id;
    } else {
      userId = newId('usr');
      const placeholderSecret = hashPassword(generateOpaqueToken(32));
      db.prepare(`
        INSERT INTO users (id, email, name, password_hash, role, department, avatar_color)
        VALUES (?, ?, ?, ?, 'learner', 'General Studies', '#155EEF')
      `).run(userId, email, params.name || email.split('@')[0], placeholderSecret);
    }

    db.prepare(`
      INSERT INTO oauth_identities (id, user_id, provider, provider_subject, email)
      VALUES (?, ?, ?, ?, ?)
    `).run(newId('oai'), userId, params.provider, params.subject, email);

    return { userId };
  });
}

export async function handleAuthRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  db: DatabaseSync,
  config: AppConfig
): Promise<boolean> {
  const method = (req.method || 'GET').toUpperCase();
  const path = url.pathname;

  if (path === '/api/auth/providers' && method === 'GET') {
    const policyRow = db.prepare("SELECT value_json FROM platform_settings WHERE key = 'security_policy'").get() as { value_json: string } | undefined;
    let policy: Record<string, unknown> = {};
    try {
      if (policyRow?.value_json) policy = JSON.parse(policyRow.value_json);
    } catch { policy = {}; }
    sendJson(res, 200, {
      ...getOAuthProvidersStatus(config, getRequestOrigin(req, config)),
      adminLoginConfig: {
        showLoginToggle: policy.showAdminLoginToggle !== false,
        showEasyRoleLogins: policy.showAdminEasyRoles !== false,
      },
    });
    return true;
  }

  // Google OAuth Start
  if (path === '/api/auth/oauth/google/start' && method === 'GET') {
    const ip = getClientIp(req);
    publicRateLimiter.check(`oauth:${ip}`, 30, 60_000);
    const status = getOAuthProvidersStatus(config, getRequestOrigin(req, config));
    if (!status.google.configured) {
      throw new HttpError(
        503,
        'OAUTH_NOT_CONFIGURED',
        `Google Sign-In requires environment variables: ${status.google.missingEnvVars.join(', ')}.`,
        status.google
      );
    }

    const rawState = generateOpaqueToken(32);
    const rawNonce = generateOpaqueToken(24);
    const nextPath = sanitizeNextPath(url.searchParams.get('next'));
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();

    db.prepare(`
      INSERT INTO oauth_states (state_hash, provider, nonce_hash, next_path, expires_at)
      VALUES (?, 'google', ?, ?, ?)
    `).run(sha256Hex(rawState), sha256Hex(rawNonce), nextPath, expiresAt);

    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', String(config.googleClientId));
    authUrl.searchParams.set('redirect_uri', status.google.redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', 'openid email profile');
    authUrl.searchParams.set('state', rawState);
    authUrl.searchParams.set('nonce', rawNonce);
    authUrl.searchParams.set('prompt', 'select_account');
    redirectTo(res, authUrl.toString());
    return true;
  }

  // Google OAuth Callback
  if (path === '/api/auth/oauth/google/callback' && method === 'GET') {
    const status = getOAuthProvidersStatus(config, getRequestOrigin(req, config));
    if (!status.google.configured) {
      redirectTo(res, '/signin?oauth_error=Google+Sign-In+is+not+configured');
      return true;
    }

    const code = url.searchParams.get('code');
    const rawState = url.searchParams.get('state');
    if (!code || !rawState) {
      redirectTo(res, '/signin?oauth_error=Missing+Google+authorization+code+or+state');
      return true;
    }

    const stateHash = sha256Hex(rawState);
    const stateRow = db.prepare(`SELECT * FROM oauth_states WHERE state_hash = ? AND provider = 'google'`).get(stateHash) as {
      nonce_hash: string;
      next_path: string;
      expires_at: string;
    } | undefined;
    db.prepare('DELETE FROM oauth_states WHERE state_hash = ?').run(stateHash);

    if (!stateRow || Date.parse(stateRow.expires_at) <= Date.now()) {
      redirectTo(res, '/signin?oauth_error=Expired+or+invalid+Google+login+state');
      return true;
    }

    try {
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: String(config.googleClientId),
          client_secret: String(config.googleClientSecret),
          redirect_uri: status.google.redirectUri,
          grant_type: 'authorization_code',
        }),
      });
      const tokenJson = await tokenRes.json() as { id_token?: string; access_token?: string; error_description?: string };
      if (!tokenRes.ok || !tokenJson.id_token) {
        throw new Error(tokenJson.error_description || 'Google token exchange failed.');
      }

      const claims = decodeJwtPayload(tokenJson.id_token);
      if (typeof claims.nonce !== 'string' || !timingSafeEqualStr(sha256Hex(claims.nonce), stateRow.nonce_hash)) {
        throw new Error('Google ID token nonce mismatch.');
      }
      if (claims.aud !== config.googleClientId) {
        throw new Error('Google ID token audience mismatch.');
      }
      if (typeof claims.sub !== 'string' || typeof claims.email !== 'string') {
        throw new Error('Google account email or subject missing.');
      }

      const { userId } = upsertOAuthUser(db, {
        provider: 'google',
        subject: claims.sub,
        email: claims.email,
        name: typeof claims.name === 'string' ? claims.name : claims.email.split('@')[0],
      });

      const { sessionToken } = createSession(db, userId, req);
      setSessionCookie(res, sessionToken, config.nodeEnv === 'production');
      recordAuditEvent(db, {
        actorUserId: userId,
        entityType: 'auth',
        entityId: userId,
        eventType: 'oauth_google_login',
        ipAddress: getClientIp(req),
      });
      redirectTo(res, sanitizeNextPath(stateRow.next_path));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google login failed';
      redirectTo(res, `/signin?oauth_error=${encodeURIComponent(msg)}`);
    }
    return true;
  }

  // Apple OAuth Start
  if (path === '/api/auth/oauth/apple/start' && method === 'GET') {
    const ip = getClientIp(req);
    publicRateLimiter.check(`oauth:${ip}`, 30, 60_000);
    const status = getOAuthProvidersStatus(config, getRequestOrigin(req, config));
    if (!status.apple.configured) {
      throw new HttpError(
        503,
        'OAUTH_NOT_CONFIGURED',
        `Sign in with Apple requires environment variables: ${status.apple.missingEnvVars.join(', ')}.`,
        status.apple
      );
    }

    const rawState = generateOpaqueToken(32);
    const rawNonce = generateOpaqueToken(24);
    const nextPath = sanitizeNextPath(url.searchParams.get('next'));
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();

    db.prepare(`
      INSERT INTO oauth_states (state_hash, provider, nonce_hash, next_path, expires_at)
      VALUES (?, 'apple', ?, ?, ?)
    `).run(sha256Hex(rawState), sha256Hex(rawNonce), nextPath, expiresAt);

    const authUrl = new URL('https://appleid.apple.com/auth/authorize');
    authUrl.searchParams.set('client_id', String(config.appleClientId));
    authUrl.searchParams.set('redirect_uri', status.apple.redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('response_mode', 'form_post');
    authUrl.searchParams.set('scope', 'name email');
    authUrl.searchParams.set('state', rawState);
    authUrl.searchParams.set('nonce', rawNonce);
    redirectTo(res, authUrl.toString());
    return true;
  }

  // Apple OAuth Callback (form_post)
  if (path === '/api/auth/oauth/apple/callback' && method === 'POST') {
    const status = getOAuthProvidersStatus(config, getRequestOrigin(req, config));
    if (!status.apple.configured) {
      redirectTo(res, '/signin?oauth_error=Sign+in+with+Apple+is+not+configured');
      return true;
    }

    const rawBody = (await readBodyBuffer(req, 256 * 1024)).toString('utf8');
    const form = new URLSearchParams(rawBody);
    const code = form.get('code');
    const rawState = form.get('state');
    const userField = form.get('user');

    if (!code || !rawState) {
      redirectTo(res, '/signin?oauth_error=Missing+Apple+authorization+code+or+state');
      return true;
    }

    const stateHash = sha256Hex(rawState);
    const stateRow = db.prepare(`SELECT * FROM oauth_states WHERE state_hash = ? AND provider = 'apple'`).get(stateHash) as {
      nonce_hash: string;
      next_path: string;
      expires_at: string;
    } | undefined;
    db.prepare('DELETE FROM oauth_states WHERE state_hash = ?').run(stateHash);

    if (!stateRow || Date.parse(stateRow.expires_at) <= Date.now()) {
      redirectTo(res, '/signin?oauth_error=Expired+or+invalid+Apple+login+state');
      return true;
    }

    try {
      const clientSecret = createAppleClientSecret(config);
      const tokenRes = await fetch('https://appleid.apple.com/auth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: String(config.appleClientId),
          client_secret: clientSecret,
          code,
          grant_type: 'authorization_code',
          redirect_uri: status.apple.redirectUri,
        }),
      });
      const tokenJson = await tokenRes.json() as { id_token?: string; error?: string };
      if (!tokenRes.ok || !tokenJson.id_token) {
        throw new Error(tokenJson.error || 'Apple token exchange failed.');
      }

      const claims = decodeJwtPayload(tokenJson.id_token);
      if (typeof claims.nonce !== 'string' || !timingSafeEqualStr(sha256Hex(claims.nonce), stateRow.nonce_hash)) {
        throw new Error('Apple ID token nonce mismatch.');
      }
      if (claims.aud !== config.appleClientId) {
        throw new Error('Apple ID token audience mismatch.');
      }
      if (typeof claims.sub !== 'string') {
        throw new Error('Apple account subject missing.');
      }

      let displayName = '';
      let email = typeof claims.email === 'string' ? claims.email : '';
      if (userField) {
        try {
          const parsedUser = JSON.parse(userField) as { name?: { firstName?: string; lastName?: string }; email?: string };
          if (parsedUser.name) {
            displayName = [parsedUser.name.firstName, parsedUser.name.lastName].filter(Boolean).join(' ');
          }
          if (!email && parsedUser.email) email = parsedUser.email;
        } catch { /* ignore */ }
      }
      if (!email) throw new Error('Apple account email was not shared.');

      const { userId } = upsertOAuthUser(db, {
        provider: 'apple',
        subject: claims.sub,
        email,
        name: displayName || email.split('@')[0],
      });

      const { sessionToken } = createSession(db, userId, req);
      setSessionCookie(res, sessionToken, config.nodeEnv === 'production');
      recordAuditEvent(db, {
        actorUserId: userId,
        entityType: 'auth',
        entityId: userId,
        eventType: 'oauth_apple_login',
        ipAddress: getClientIp(req),
      });
      redirectTo(res, sanitizeNextPath(stateRow.next_path));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Apple login failed';
      redirectTo(res, `/signin?oauth_error=${encodeURIComponent(msg)}`);
    }
    return true;
  }

  if (path === '/api/auth/me' && method === 'GET') {
    const session = getAuthSession(db, req);
    if (!session) {
      sendJson(res, 200, { authenticated: false, user: null, csrfToken: null });
      return true;
    }
    sendJson(res, 200, {
      authenticated: true,
      user: session.user,
      csrfToken: session.csrf_token,
    });
    return true;
  }

  if (path === '/api/auth/login' && method === 'POST') {
    const ip = getClientIp(req);
    publicRateLimiter.check(`login:${ip}`, 25, 60_000);
    const body = await readJsonBody(req);
    const email = requireEmail(body.email);
    const password = requireString(body.password, 'password', { min: 1, max: 200 });

    const user = db.prepare(`
      SELECT id, email, name, password_hash, role, department, avatar_color, avatar_url, is_active
      FROM users WHERE email = ?
    `).get(email) as {
      id: string;
      email: string;
      name: string;
      password_hash: string;
      role: 'learner' | 'instructor' | 'admin';
      department: string;
      avatar_color: string;
      avatar_url: string;
      is_active: number;
    } | undefined;

    if (!user || !verifyPassword(password, user.password_hash)) {
      recordAuditEvent(db, {
        entityType: 'auth',
        entityId: email,
        eventType: 'login_failed',
        severity: 'warning',
        ipAddress: ip,
      });
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    if (!user.is_active) {
      throw new HttpError(403, 'ACCOUNT_DISABLED', 'This account has been deactivated by an administrator.');
    }

    const { sessionToken, csrfToken } = createSession(db, user.id, req);
    setSessionCookie(res, sessionToken, config.nodeEnv === 'production');
    recordAuditEvent(db, {
      actorUserId: user.id,
      entityType: 'auth',
      entityId: user.id,
      eventType: 'login_success',
      severity: 'info',
      ipAddress: ip,
    });

    sendJson(res, 200, {
      authenticated: true,
      csrfToken,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        department: user.department,
        avatar_color: user.avatar_color,
        avatar_url: user.avatar_url || '',
      },
    });
    return true;
  }

  if (path === '/api/auth/register' && method === 'POST') {
    const ip = getClientIp(req);
    publicRateLimiter.check(`register:${ip}`, 10, 60_000);
    const policyRow = db.prepare(`SELECT value_json FROM platform_settings WHERE key = 'security_policy'`).get() as { value_json: string } | undefined;
    const policy = policyRow ? JSON.parse(policyRow.value_json) : { allowPublicSignup: true };
    if (policy.allowPublicSignup === false) {
      throw new HttpError(403, 'SIGNUP_DISABLED', 'Public registration is currently disabled by administrator policy.');
    }

    const body = await readJsonBody(req);
    const name = requireString(body.name, 'name', { min: 2, max: 120 });
    const email = requireEmail(body.email);
    const password = requireString(body.password, 'password', { min: 8, max: 200 });
    const department = optionalString(body.department, 'department', 120) || 'General Studies';
    // Public registration only permits learner or instructor (admin must be promoted by admin)
    const requestedRole = body.role ? requireEnum(body.role, 'role', ['learner', 'instructor'] as const) : 'learner';

    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      throw new HttpError(409, 'EMAIL_EXISTS', 'An account with this email already exists.');
    }

    const userId = newId('usr');
    const avatarColor = requestedRole === 'instructor' ? '#155EEF' : '#D62828';
    db.prepare(`
      INSERT INTO users (id, email, name, password_hash, role, department, avatar_color)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(userId, email, name, hashPassword(password), requestedRole, department, avatarColor);

    const { sessionToken, csrfToken } = createSession(db, userId, req);
    setSessionCookie(res, sessionToken, config.nodeEnv === 'production');
    recordAuditEvent(db, {
      actorUserId: userId,
      entityType: 'user',
      entityId: userId,
      eventType: 'user_registered',
      severity: 'info',
      details: { role: requestedRole },
      ipAddress: ip,
    });

    sendJson(res, 201, {
      authenticated: true,
      csrfToken,
      user: {
        id: userId,
        email,
        name,
        role: requestedRole,
        department,
        avatar_color: avatarColor,
        avatar_url: '',
      },
    });
    return true;
  }

  if (path === '/api/auth/logout' && method === 'POST') {
    const session = getAuthSession(db, req);
    if (session) {
      db.prepare('DELETE FROM sessions WHERE id = ?').run(session.id);
      recordAuditEvent(db, {
        actorUserId: session.user_id,
        entityType: 'auth',
        entityId: session.user_id,
        eventType: 'logout',
        severity: 'info',
        ipAddress: getClientIp(req),
      });
    }
    clearSessionCookie(res);
    sendJson(res, 200, { authenticated: false });
    return true;
  }

  const avatarGetMatch = path.match(/^\/api\/auth\/avatar\/([^/]+)$/);
  if (avatarGetMatch && method === 'GET') {
    const targetUserId = decodeURIComponent(avatarGetMatch[1]);
    const row = db.prepare(`
      SELECT avatar_mime, avatar_data
      FROM users WHERE id = ? AND is_active = 1
    `).get(targetUserId) as { avatar_mime: string; avatar_data: string } | undefined;
    if (!row || !row.avatar_data || !row.avatar_mime) {
      throw new HttpError(404, 'AVATAR_NOT_FOUND', 'Profile image not found.');
    }
    const buf = Buffer.from(row.avatar_data, 'base64');
    res.writeHead(200, {
      'Content-Type': row.avatar_mime,
      'Content-Length': String(buf.byteLength),
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buf);
    return true;
  }

  if (path === '/api/auth/avatar' && method === 'POST') {
    const session = requireAuth(db, req);
    const body = await readJsonBody(req, 3 * 1024 * 1024);
    const allowedMimes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
    const mime = requireString(body.mime, 'mime', { min: 5, max: 40 }).toLowerCase();
    if (!allowedMimes.has(mime)) {
      throw new HttpError(400, 'INVALID_IMAGE_TYPE', 'Profile image must be PNG, JPEG, WebP, or GIF.');
    }
    const rawBase64 = requireString(body.dataBase64, 'dataBase64', { min: 16, max: 2_900_000 });
    const cleanedBase64 = rawBase64.replace(/\s+/g, '');
    const decoded = Buffer.from(cleanedBase64, 'base64');
    if (decoded.byteLength === 0 || decoded.byteLength > 2 * 1024 * 1024) {
      throw new HttpError(400, 'IMAGE_TOO_LARGE', 'Profile image must be under 2 MB.');
    }

    const avatarUrl = `/api/auth/avatar/${encodeURIComponent(session.user_id)}?t=${Date.now()}`;
    db.prepare(`
      UPDATE users SET avatar_url = ?, avatar_mime = ?, avatar_data = ? WHERE id = ?
    `).run(avatarUrl, mime, decoded.toString('base64'), session.user_id);

    recordAuditEvent(db, {
      actorUserId: session.user_id,
      entityType: 'user',
      entityId: session.user_id,
      eventType: 'profile_avatar_updated',
      severity: 'info',
      ipAddress: getClientIp(req),
    });

    sendJson(res, 200, {
      user: {
        ...session.user,
        avatar_url: avatarUrl,
      },
    });
    return true;
  }

  if (path === '/api/auth/avatar' && method === 'DELETE') {
    const session = requireAuth(db, req);
    db.prepare(`
      UPDATE users SET avatar_url = '', avatar_mime = '', avatar_data = '' WHERE id = ?
    `).run(session.user_id);

    sendJson(res, 200, {
      user: {
        ...session.user,
        avatar_url: '',
      },
    });
    return true;
  }

  if (path === '/api/auth/users-directory' && method === 'GET') {
    requireAuth(db, req);
    const users = db.prepare(`
      SELECT id, name, email, role, department, avatar_color, avatar_url
      FROM users WHERE is_active = 1 ORDER BY name ASC
    `).all();
    sendJson(res, 200, { users });
    return true;
  }

  return false;
}
