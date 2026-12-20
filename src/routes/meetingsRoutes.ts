import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import type { AppConfig } from '../config/env.ts';
import { withTransaction } from '../db/client.ts';
import { getAuthSession, recordAuditEvent, requireAuth, requireRole } from '../security/auth.ts';
import {
  generateEphemeralTurnCredentials,
  generateOpaqueToken,
  generateRoomCode,
  newId,
  sha256Hex,
} from '../security/crypto.ts';
import { publicRateLimiter } from '../security/rateLimit.ts';
import {
  HttpError,
  optionalBool,
  optionalString,
  requireEnum,
  requireInt,
  requireString,
} from '../security/validate.ts';
import { getClientIp, readJsonBody, sendJson } from './httpUtils.ts';
import { recordAutoAttendanceCheckin } from './attendanceRoutes.ts';

export function signParticipantTicket(
  secret: string,
  payload: { participantId: string; meetingId: string; role: string; exp: number }
): string {
  const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifyParticipantTicket(
  secret: string,
  ticket: string
): { participantId: string; meetingId: string; role: string; exp: number } | null {
  const parts = ticket.split('.');
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
  const expected = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed.exp !== 'number' || parsed.exp < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function buildIceConfig(config: AppConfig, identityKey: string) {
  const iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }> = [
    { urls: config.stunUrl },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ];
  const turnConfigured = Boolean(
    config.turnUrl && ((config.turnUsername && config.turnCredential) || config.turnSharedSecret)
  );
  if (config.turnUrl) {
    const turnUrls = config.turnUrl.split(',').map((u) => u.trim()).filter(Boolean);
    const urlsField = turnUrls.length === 1 ? turnUrls[0] : turnUrls;
    if (config.turnSharedSecret) {
      const creds = generateEphemeralTurnCredentials(config.turnSharedSecret, identityKey);
      iceServers.push({ urls: urlsField, username: creds.username, credential: creds.credential });
    } else if (config.turnUsername && config.turnCredential) {
      iceServers.push({ urls: urlsField, username: config.turnUsername, credential: config.turnCredential });
    }
  }
  const sfuConfigured = Boolean(config.sfuProvider && config.sfuProvider !== 'none' && config.sfuUrl && config.sfuApiKey);
  return {
    iceServers,
    mediaStatus: {
      transportMode: sfuConfigured ? `sfu:${config.sfuProvider}` : 'webrtc_p2p_mesh',
      turnConfigured,
      sfuConfigured,
      sfuProvider: config.sfuProvider,
      maxRecommendedMeshParticipants: 6,
      serverRecordingConfigured: sfuConfigured,
      requiredEnvVars: {
        turn: ['TURN_URL', 'TURN_SHARED_SECRET (or TURN_USERNAME + TURN_CREDENTIAL)'],
        sfu: ['SFU_PROVIDER', 'SFU_URL', 'SFU_API_KEY', 'SFU_API_SECRET'],
      },
      notice: sfuConfigured
        ? `Connected to ${config.sfuProvider} SFU for large-room routing.`
        : turnConfigured
          ? 'TURN relay configured; P2P mesh active (recommended up to 6 participants). Configure SFU_* env vars for larger rooms.'
          : 'STUN-only P2P mesh active (recommended up to 6 participants on friendly networks). Set TURN_URL and SFU_* env vars for restrictive NATs and large classrooms.',
    },
  };
}

const activeRingTargets = new Map<string, Set<string>>();

function trackRingTargets(meetingId: string, userIds: string[]): void {
  if (!userIds.length) return;
  let set = activeRingTargets.get(meetingId);
  if (!set) {
    set = new Set<string>();
    activeRingTargets.set(meetingId, set);
  }
  for (const id of userIds) set.add(id);
}

export async function handleMeetingsRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  db: DatabaseSync,
  config: AppConfig,
  broadcastMeetingEvent?: (meetingId: string, event: Record<string, unknown>) => void,
  broadcastToTopic?: (topic: string, event: Record<string, unknown>) => void
): Promise<boolean> {
  const method = (req.method || 'GET').toUpperCase();
  const path = url.pathname;

  if (path === '/api/meetings/ice-config' && method === 'GET') {
    const session = getAuthSession(db, req);
    const idKey = session ? session.user_id : `guest_${getClientIp(req)}`;
    sendJson(res, 200, buildIceConfig(config, idKey));
    return true;
  }

  // List meetings for authenticated users
  if (path === '/api/meetings' && method === 'GET') {
    const session = requireAuth(db, req);
    const rows = db.prepare(`
      SELECT m.*, u.name as host_name, u.email as host_email,
        (SELECT COUNT(*) FROM participants p WHERE p.meeting_id = m.id AND p.status IN ('admitted', 'muted')) as active_participants
      FROM meetings m
      JOIN users u ON u.id = m.host_id
      ORDER BY CASE m.status WHEN 'live' THEN 0 WHEN 'waiting' THEN 1 ELSE 2 END, m.created_at DESC
    `).all();
    sendJson(res, 200, { meetings: rows, userRole: session.user.role });
    return true;
  }

  // Create meeting (instructor or admin)
  if (path === '/api/meetings' && method === 'POST') {
    const session = requireAuth(db, req);
    requireRole(session, ['instructor', 'admin']);
    const body = await readJsonBody(req);
    const title = requireString(body.title, 'title', { min: 2, max: 160 });
    const description = optionalString(body.description, 'description', 1000);
    const waitingRoomEnabled = optionalBool(body.waitingRoomEnabled, true) ? 1 : 0;
    const allowGuests = optionalBool(body.allowGuests, true) ? 1 : 0;
    const recordingConsentRequired = optionalBool(body.recordingConsentRequired, true) ? 1 : 0;
    const startImmediately = optionalBool(body.startImmediately, false);
    const scheduledStart = body.scheduledStart ? String(body.scheduledStart) : null;
    const scheduledEnd = body.scheduledEnd ? String(body.scheduledEnd) : null;
    const requirePasscode = optionalBool(body.requirePasscode, true);
    const customPasscode = optionalString(body.passcode, 'passcode', 24);
    const passcode = customPasscode || (requirePasscode ? String(crypto.randomInt(100000, 999999)) : '');
    const hostVideoOn = optionalBool(body.hostVideoOn, true) ? 1 : 0;
    const participantVideoOn = optionalBool(body.participantVideoOn, true) ? 1 : 0;
    const audioMode = body.audioMode ? requireEnum(body.audioMode, 'audioMode', ['computer', 'phone', 'both'] as const) : 'both';
    const allowJoinBeforeHost = optionalBool(body.allowJoinBeforeHost, false) ? 1 : 0;
    const muteUponEntry = optionalBool(body.muteUponEntry, true) ? 1 : 0;
    const autoRecordMode = body.autoRecordMode ? requireEnum(body.autoRecordMode, 'autoRecordMode', ['none', 'local', 'cloud'] as const) : 'none';
    const allowParticipantShare = optionalBool(body.allowParticipantShare, false) ? 1 : 0;
    const allowParticipantRecord = optionalBool(body.allowParticipantRecord, false) ? 1 : 0;
    const allowParticipantWhiteboard = optionalBool(body.allowParticipantWhiteboard, false) ? 1 : 0;

    const meetingId = newId('mtg');
    const roomCode = generateRoomCode();
    const status = startImmediately ? 'live' : 'waiting';
    const startedAt = startImmediately ? new Date().toISOString() : null;

    let initialToken: string | null = null;
    withTransaction(db, () => {
      db.prepare(`
        INSERT INTO meetings (
          id, room_code, title, description, host_id, status, waiting_room_enabled, allow_guests, recording_consent_required,
          passcode, host_video_on, participant_video_on, audio_mode, allow_join_before_host, mute_upon_entry, auto_record_mode,
          allow_participant_share, allow_participant_record, allow_participant_whiteboard,
          scheduled_start, scheduled_end, started_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        meetingId, roomCode, title, description, session.user_id, status, waitingRoomEnabled, allowGuests, recordingConsentRequired,
        passcode, hostVideoOn, participantVideoOn, audioMode, allowJoinBeforeHost, muteUponEntry, autoRecordMode,
        allowParticipantShare, allowParticipantRecord, allowParticipantWhiteboard,
        scheduledStart, scheduledEnd, startedAt
      );

      if (optionalBool(body.createInviteLink, true)) {
        initialToken = generateOpaqueToken(32);
        db.prepare(`
          INSERT INTO invite_tokens (id, meeting_id, token_hash, label, created_by, allow_guests, max_uses, expires_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          newId('inv'),
          meetingId,
          sha256Hex(initialToken),
          'Default Room Invite',
          session.user_id,
          allowGuests,
          100,
          new Date(Date.now() + 7 * 24 * 3600_000).toISOString()
        );
      }

      recordAuditEvent(db, {
        actorUserId: session.user_id,
        entityType: 'meeting',
        entityId: meetingId,
        eventType: 'meeting_created',
        details: { title, roomCode, allowGuests: Boolean(allowGuests) },
        ipAddress: getClientIp(req),
      });
    });

    const meeting = db.prepare('SELECT * FROM meetings WHERE id = ?').get(meetingId);
    sendJson(res, 201, { meeting, inviteToken: initialToken });
    return true;
  }

  // Public invite preview (does NOT expose sensitive host info; checks token validity)
  const invitePreviewMatch = path.match(/^\/api\/meetings\/invite-info\/([^/]+)$/);
  if (invitePreviewMatch && method === 'GET') {
    const ip = getClientIp(req);
    publicRateLimiter.check(`invite-info:${ip}`, 40, 60_000);
    const rawToken = decodeURIComponent(invitePreviewMatch[1]);
    const tokenHash = sha256Hex(rawToken);

    const invite = db.prepare(`
      SELECT i.id as invite_id, i.allow_guests as invite_allow_guests, i.max_uses, i.use_count, i.expires_at, i.revoked_at,
             m.id as meeting_id, m.room_code, m.title, m.description, m.status, m.waiting_room_enabled, m.allow_guests as meeting_allow_guests,
             m.recording_consent_required, m.passcode, m.audio_mode, u.name as host_name
      FROM invite_tokens i
      JOIN meetings m ON m.id = i.meeting_id
      JOIN users u ON u.id = m.host_id
      WHERE i.token_hash = ?
    `).get(tokenHash) as Record<string, unknown> | undefined;

    if (!invite) {
      throw new HttpError(404, 'INVITE_NOT_FOUND', 'This invite link is invalid or does not exist.');
    }
    if (invite.revoked_at) {
      throw new HttpError(410, 'INVITE_REVOKED', 'This invite link has been revoked by the host.');
    }
    if (Date.parse(String(invite.expires_at)) <= Date.now()) {
      throw new HttpError(410, 'INVITE_EXPIRED', 'This invite link has expired.');
    }
    if (invite.max_uses !== null && Number(invite.use_count) >= Number(invite.max_uses)) {
      throw new HttpError(410, 'INVITE_MAX_USES', 'This invite link has reached its maximum number of uses.');
    }

    sendJson(res, 200, {
      meeting: {
        id: invite.meeting_id,
        room_code: invite.room_code,
        title: invite.title,
        description: invite.description,
        status: invite.status,
        waiting_room_enabled: Boolean(invite.waiting_room_enabled),
        passcode_required: Boolean(String(invite.passcode || '').trim()),
        audio_mode: invite.audio_mode || 'both',
        allow_guests: Boolean(invite.invite_allow_guests) && Boolean(invite.meeting_allow_guests),
        recording_consent_required: Boolean(invite.recording_consent_required),
        host_name: invite.host_name,
      },
    });
    return true;
  }

  // Join meeting by invite token (guest or signed-in user)
  if (path === '/api/meetings/join-by-invite' && method === 'POST') {
    const ip = getClientIp(req);
    publicRateLimiter.check(`join-invite:${ip}`, 30, 60_000);
    const body = await readJsonBody(req);
    const rawToken = requireString(body.token, 'token', { min: 8, max: 200 });
    const session = getAuthSession(db, req);
    const displayName = session
      ? session.user.name
      : requireString(body.displayName, 'displayName', { min: 2, max: 80 });

    const tokenHash = sha256Hex(rawToken);
    const result = withTransaction(db, () => {
      const invite = db.prepare(`
        SELECT i.*, m.id as m_id, m.status as m_status, m.waiting_room_enabled, m.allow_guests as m_allow_guests, m.host_id, m.passcode, m.is_locked
        FROM invite_tokens i
        JOIN meetings m ON m.id = i.meeting_id
        WHERE i.token_hash = ?
      `).get(tokenHash) as Record<string, unknown> | undefined;

      if (!invite) throw new HttpError(404, 'INVITE_NOT_FOUND', 'Invalid invite link.');
      if (invite.revoked_at) throw new HttpError(410, 'INVITE_REVOKED', 'This invite link has been revoked.');
      if (Date.parse(String(invite.expires_at)) <= Date.now()) throw new HttpError(410, 'INVITE_EXPIRED', 'This invite link has expired.');
      if (invite.max_uses !== null && Number(invite.use_count) >= Number(invite.max_uses)) {
        throw new HttpError(410, 'INVITE_MAX_USES', 'This invite link has reached its usage limit.');
      }
      if (invite.m_status === 'ended') {
        throw new HttpError(409, 'MEETING_ENDED', 'This meeting has already ended.');
      }

      const requiredPass = String(invite.passcode || '').trim();
      const suppliedPass = typeof body.passcode === 'string' ? body.passcode.trim() : '';
      const isHostInvite = session && (session.user_id === invite.host_id || session.user.role === 'admin');
      if (Number(invite.is_locked) && !isHostInvite) {
        throw new HttpError(403, 'MEETING_LOCKED', 'This meeting has been locked by the host.');
      }
      if (requiredPass && !isHostInvite && suppliedPass !== requiredPass) {
        throw new HttpError(403, 'PASSCODE_REQUIRED', 'Meeting passcode is required or incorrect.');
      }

      const guestsAllowed = Boolean(invite.allow_guests) && Boolean(invite.m_allow_guests);
      if (!session && !guestsAllowed) {
        throw new HttpError(401, 'ACCOUNT_REQUIRED', 'Host has restricted this meeting to signed-in users. Please sign in to join.');
      }

      db.prepare('UPDATE invite_tokens SET use_count = use_count + 1 WHERE id = ?').run(String(invite.id));

      const isHost = session && session.user_id === invite.host_id;
      const role = isHost ? 'host' : session ? (session.user.role === 'admin' ? 'cohost' : 'learner') : 'guest';
      const participantStatus = isHost || !invite.waiting_room_enabled ? 'admitted' : 'waiting';
      const participantId = newId('prt');

      db.prepare(`
        INSERT INTO participants (id, meeting_id, user_id, display_name, role, status)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(participantId, String(invite.m_id), session ? session.user_id : null, displayName, role, participantStatus);

      if (participantStatus === 'admitted') {
        recordAutoAttendanceCheckin(db, {
          meetingId: String(invite.m_id),
          participantId,
          userId: session ? session.user_id : null,
          attendeeName: displayName,
          attendeeEmail: session ? session.user.email : '',
          attendeeRole: role,
        });
      }

      recordAuditEvent(db, {
        actorUserId: session ? session.user_id : null,
        entityType: 'meeting',
        entityId: String(invite.m_id),
        eventType: session ? 'participant_joined_invite' : 'guest_joined_invite',
        details: { participantId, displayName, status: participantStatus },
        ipAddress: ip,
      });

      const ticket = signParticipantTicket(config.sessionSecret, {
        participantId,
        meetingId: String(invite.m_id),
        role,
        exp: Date.now() + 12 * 3600_000,
      });

      return { meetingId: String(invite.m_id), participantId, role, status: participantStatus, ticket, displayName };
    });

    broadcastMeetingEvent?.(result.meetingId, {
      type: 'participant_joined',
      participant: {
        id: result.participantId,
        display_name: result.displayName,
        role: result.role,
        status: result.status,
      },
    });

    sendJson(res, 200, result);
    return true;
  }

  // Join meeting as authenticated user by meeting ID or room code
  const joinMatch = path.match(/^\/api\/meetings\/([^/]+)\/join$/);
  if (joinMatch && method === 'POST') {
    const session = requireAuth(db, req);
    const body = await readJsonBody(req);
    const idOrCode = decodeURIComponent(joinMatch[1]);
    const normalizedLookup = idOrCode.replace(/[\s-]+/g, '').toUpperCase();
    const meeting = db.prepare(`
      SELECT * FROM meetings
      WHERE id = ? OR UPPER(room_code) = UPPER(?) OR REPLACE(REPLACE(UPPER(room_code), ' ', ''), '-', '') = ?
    `).get(idOrCode, idOrCode, normalizedLookup) as Record<string, unknown> | undefined;
    if (!meeting) throw new HttpError(404, 'MEETING_NOT_FOUND', 'Meeting room not found.');
    if (meeting.status === 'ended') throw new HttpError(409, 'MEETING_ENDED', 'This meeting has ended.');

    const isHost = meeting.host_id === session.user_id || session.user.role === 'admin';
    if (Number(meeting.is_locked) && !isHost) {
      throw new HttpError(403, 'MEETING_LOCKED', 'This meeting has been locked by the host.');
    }
    const requiredPass = String(meeting.passcode || '').trim();
    const suppliedPass = typeof body.passcode === 'string' ? body.passcode.trim() : '';
    if (requiredPass && !isHost && suppliedPass !== requiredPass) {
      throw new HttpError(403, 'PASSCODE_REQUIRED', 'Meeting passcode is required or incorrect.');
    }
    const role = meeting.host_id === session.user_id ? 'host' : session.user.role === 'admin' ? 'cohost' : 'learner';
    const status = isHost || !meeting.waiting_room_enabled ? 'admitted' : 'waiting';

    const existingP = db.prepare(`
      SELECT id, status FROM participants
      WHERE meeting_id = ? AND user_id = ? AND status != 'removed'
      ORDER BY joined_at DESC LIMIT 1
    `).get(String(meeting.id), session.user_id) as { id: string; status: string } | undefined;

    let participantId: string;
    let effectiveStatus = status;
    if (existingP) {
      participantId = existingP.id;
      effectiveStatus = existingP.status === 'admitted' ? 'admitted' : status;
      db.prepare(`UPDATE participants SET status = ?, role = ?, left_at = NULL WHERE id = ?`).run(effectiveStatus, role, participantId);
    } else {
      participantId = newId('prt');
      db.prepare(`
        INSERT INTO participants (id, meeting_id, user_id, display_name, role, status)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(participantId, String(meeting.id), session.user_id, session.user.name, role, effectiveStatus);
    }

    if (effectiveStatus === 'admitted') {
      recordAutoAttendanceCheckin(db, {
        meetingId: String(meeting.id),
        participantId,
        userId: session.user_id,
        attendeeName: session.user.name,
        attendeeEmail: session.user.email,
        attendeeRole: role,
      });
    }

    const ticket = signParticipantTicket(config.sessionSecret, {
      participantId,
      meetingId: String(meeting.id),
      role,
      exp: Date.now() + 12 * 3600_000,
    });

    if (!existingP) {
      broadcastMeetingEvent?.(String(meeting.id), {
        type: 'participant_joined',
        participant: { id: participantId, display_name: session.user.name, role, status: effectiveStatus },
      });
    }

    sendJson(res, 200, {
      meetingId: meeting.id,
      participantId,
      role,
      status: effectiveStatus,
      displayName: session.user.name,
      ticket,
    });
    return true;
  }

  // Meeting detail (supports authenticated user OR valid participant ticket header)
  const detailMatch = path.match(/^\/api\/meetings\/([^/]+)$/);
  if (detailMatch && method === 'GET') {
    const idOrCode = decodeURIComponent(detailMatch[1]);
    const session = getAuthSession(db, req);
    const ticketHeader = req.headers['x-participant-ticket'];
    const ticket = typeof ticketHeader === 'string' ? verifyParticipantTicket(config.sessionSecret, ticketHeader) : null;

    const normalizedLookup = idOrCode.replace(/[\s-]+/g, '').toUpperCase();
    const meeting = db.prepare(`
      SELECT m.*, u.name as host_name
      FROM meetings m JOIN users u ON u.id = m.host_id
      WHERE m.id = ? OR UPPER(m.room_code) = UPPER(?) OR REPLACE(REPLACE(UPPER(m.room_code), ' ', ''), '-', '') = ?
    `).get(idOrCode, idOrCode, normalizedLookup) as Record<string, unknown> | undefined;

    if (!meeting) throw new HttpError(404, 'MEETING_NOT_FOUND', 'Meeting not found.');

    const authorizedByTicket = ticket && ticket.meetingId === meeting.id;
    if (!session && !authorizedByTicket) {
      throw new HttpError(401, 'UNAUTHORIZED', 'Sign in or join via a valid invite link.');
    }

    const participants = db.prepare(`
      SELECT p.id, p.display_name, p.role, p.status, p.audio_enabled, p.video_enabled, p.screen_sharing, p.recording_consent, p.joined_at,
             u.avatar_color, u.avatar_url
      FROM participants p
      LEFT JOIN users u ON u.id = p.user_id
      WHERE p.meeting_id = ? AND p.status != 'left'
      ORDER BY p.joined_at ASC
    `).all(String(meeting.id));

    const isHostOrAdmin = session && (session.user_id === meeting.host_id || session.user.role === 'admin');
    const invites = isHostOrAdmin
      ? db.prepare(`
          SELECT id, label, allow_guests, max_uses, use_count, expires_at, revoked_at, created_at
          FROM invite_tokens WHERE meeting_id = ? ORDER BY created_at DESC
        `).all(String(meeting.id))
      : [];

    const recordings = db.prepare(`
      SELECT id, title, mime_type, size_bytes, duration_seconds, status, capture_mode, created_at, completed_at
      FROM recordings WHERE meeting_id = ? AND status != 'deleted' ORDER BY created_at DESC
    `).all(String(meeting.id));

    const whiteboard = db.prepare(`
      SELECT id, title, elements_json, updated_at FROM whiteboards WHERE meeting_id = ? ORDER BY updated_at DESC LIMIT 1
    `).get(String(meeting.id)) as Record<string, unknown> | undefined;

    sendJson(res, 200, {
      meeting,
      participants,
      invites,
      recordings,
      whiteboard: whiteboard || { id: null, title: `${meeting.title} Whiteboard`, elements_json: '[]' },
      ice: buildIceConfig(config, session ? session.user_id : ticket?.participantId || 'guest'),
    });
    return true;
  }

  // Save & broadcast meeting whiteboard (authenticated user OR valid participant ticket)
  const wbMatch = path.match(/^\/api\/meetings\/([^/]+)\/whiteboard$/);
  if (wbMatch && method === 'PUT') {
    const meetingId = decodeURIComponent(wbMatch[1]);
    const session = getAuthSession(db, req);
    const ticketHeader = req.headers['x-participant-ticket'];
    const ticket = typeof ticketHeader === 'string' ? verifyParticipantTicket(config.sessionSecret, ticketHeader) : null;
    if (!session && (!ticket || ticket.meetingId !== meetingId)) {
      throw new HttpError(401, 'UNAUTHORIZED', 'Sign in or join via a valid meeting ticket to use the whiteboard.');
    }

    const meeting = db.prepare('SELECT id, title, host_id FROM meetings WHERE id = ?').get(meetingId) as Record<string, unknown> | undefined;
    if (!meeting) throw new HttpError(404, 'MEETING_NOT_FOUND', 'Meeting not found.');

    const body = await readJsonBody(req, 4 * 1024 * 1024);
    if (!Array.isArray(body.elements)) {
      throw new HttpError(400, 'INVALID_ELEMENTS', 'elements must be an array.');
    }
    const elementsJson = JSON.stringify(body.elements);
    const existingWb = db.prepare('SELECT id FROM whiteboards WHERE meeting_id = ? LIMIT 1').get(meetingId) as { id: string } | undefined;

    let wbId: string;
    if (existingWb) {
      wbId = existingWb.id;
      db.prepare(`UPDATE whiteboards SET elements_json = ?, updated_at = datetime('now') WHERE id = ?`).run(elementsJson, wbId);
    } else {
      wbId = newId('wb');
      db.prepare(`
        INSERT INTO whiteboards (id, title, owner_id, meeting_id, elements_json)
        VALUES (?, ?, ?, ?, ?)
      `).run(wbId, `${String(meeting.title)} Whiteboard`, session ? session.user_id : String(meeting.host_id), meetingId, elementsJson);
    }

    broadcastMeetingEvent?.(meetingId, {
      type: 'whiteboard_sync',
      whiteboardId: wbId,
      elements: body.elements,
      fromParticipantId: ticket?.participantId || null,
    });

    sendJson(res, 200, { ok: true, whiteboardId: wbId });
    return true;
  }

  // Host starts meeting
  const startMatch = path.match(/^\/api\/meetings\/([^/]+)\/start$/);
  if (startMatch && method === 'POST') {
    const session = requireAuth(db, req);
    const meetingId = decodeURIComponent(startMatch[1]);
    const meeting = db.prepare('SELECT * FROM meetings WHERE id = ?').get(meetingId) as Record<string, unknown> | undefined;
    if (!meeting) throw new HttpError(404, 'MEETING_NOT_FOUND', 'Meeting not found.');
    if (meeting.host_id !== session.user_id && session.user.role !== 'admin') {
      throw new HttpError(403, 'FORBIDDEN', 'Only the meeting host or an administrator can start this room.');
    }
    const nowIso = new Date().toISOString();
    db.prepare(`UPDATE meetings SET status = 'live', started_at = COALESCE(started_at, ?) WHERE id = ?`).run(nowIso, meetingId);
    recordAuditEvent(db, {
      actorUserId: session.user_id,
      entityType: 'meeting',
      entityId: meetingId,
      eventType: 'meeting_started',
      ipAddress: getClientIp(req),
    });
    broadcastMeetingEvent?.(meetingId, { type: 'meeting_started', startedAt: nowIso });
    sendJson(res, 200, { status: 'live', startedAt: nowIso });
    return true;
  }

  // Host ends meeting
  const endMatch = path.match(/^\/api\/meetings\/([^/]+)\/end$/);
  if (endMatch && method === 'POST') {
    const session = requireAuth(db, req);
    const meetingId = decodeURIComponent(endMatch[1]);
    const meeting = db.prepare('SELECT * FROM meetings WHERE id = ?').get(meetingId) as Record<string, unknown> | undefined;
    if (!meeting) throw new HttpError(404, 'MEETING_NOT_FOUND', 'Meeting not found.');
    if (meeting.host_id !== session.user_id && session.user.role !== 'admin') {
      throw new HttpError(403, 'FORBIDDEN', 'Only the meeting host or an administrator can end this room.');
    }
    const nowIso = new Date().toISOString();
    withTransaction(db, () => {
      db.prepare(`UPDATE meetings SET status = 'ended', is_recording = 0, ended_at = ? WHERE id = ?`).run(nowIso, meetingId);
      db.prepare(`UPDATE participants SET status = 'left', left_at = ? WHERE meeting_id = ? AND status IN ('waiting', 'admitted', 'muted')`).run(nowIso, meetingId);
      recordAuditEvent(db, {
        actorUserId: session.user_id,
        entityType: 'meeting',
        entityId: meetingId,
        eventType: 'meeting_ended',
        ipAddress: getClientIp(req),
      });
    });
    broadcastMeetingEvent?.(meetingId, { type: 'meeting_ended', endedAt: nowIso });
    const ringed = activeRingTargets.get(meetingId);
    if (ringed) {
      for (const uid of ringed) {
        broadcastToTopic?.(`user:${uid}`, {
          type: 'call_cancelled',
          meetingId,
          callerName: session.user.name,
          reason: 'ended',
        });
      }
      activeRingTargets.delete(meetingId);
    }
    sendJson(res, 200, { status: 'ended', endedAt: nowIso });
    return true;
  }

  // Recording state toggle in meeting (host/admin)
  const recStateMatch = path.match(/^\/api\/meetings\/([^/]+)\/recording-state$/);
  if (recStateMatch && method === 'POST') {
    const session = requireAuth(db, req);
    const meetingId = decodeURIComponent(recStateMatch[1]);
    const meeting = db.prepare('SELECT * FROM meetings WHERE id = ?').get(meetingId) as Record<string, unknown> | undefined;
    if (!meeting) throw new HttpError(404, 'MEETING_NOT_FOUND', 'Meeting not found.');
    if (meeting.host_id !== session.user_id && session.user.role !== 'admin') {
      throw new HttpError(403, 'FORBIDDEN', 'Only the host can control meeting recording.');
    }
    const body = await readJsonBody(req);
    const active = optionalBool(body.active, false);
    const nowIso = active ? new Date().toISOString() : null;
    db.prepare('UPDATE meetings SET is_recording = ?, recording_started_at = ? WHERE id = ?').run(active ? 1 : 0, nowIso, meetingId);
    recordAuditEvent(db, {
      actorUserId: session.user_id,
      entityType: 'meeting',
      entityId: meetingId,
      eventType: active ? 'recording_started' : 'recording_stopped',
      ipAddress: getClientIp(req),
    });
    broadcastMeetingEvent?.(meetingId, { type: 'recording_state', active, startedAt: nowIso, startedBy: session.user.name });
    sendJson(res, 200, { isRecording: active, startedAt: nowIso });
    return true;
  }

  // Participant consent update (user or guest ticket)
  const consentMatch = path.match(/^\/api\/meetings\/([^/]+)\/consent$/);
  if (consentMatch && method === 'POST') {
    const meetingId = decodeURIComponent(consentMatch[1]);
    const body = await readJsonBody(req);
    const participantId = requireString(body.participantId, 'participantId', { min: 4, max: 120 });
    const consent = optionalBool(body.consent, true) ? 1 : 0;
    const session = getAuthSession(db, req);
    const ticketHeader = req.headers['x-participant-ticket'];
    const ticket = typeof ticketHeader === 'string' ? verifyParticipantTicket(config.sessionSecret, ticketHeader) : null;
    if (!session && (!ticket || ticket.participantId !== participantId || ticket.meetingId !== meetingId)) {
      throw new HttpError(401, 'UNAUTHORIZED', 'Unauthorized participant action.');
    }
    db.prepare('UPDATE participants SET recording_consent = ? WHERE id = ? AND meeting_id = ?').run(consent, participantId, meetingId);
    broadcastMeetingEvent?.(meetingId, { type: 'recording_consent_updated', participantId, consent: Boolean(consent) });
    sendJson(res, 200, { ok: true, consent: Boolean(consent) });
    return true;
  }

  // Host participant actions: admit, mute, remove
  const participantActionMatch = path.match(/^\/api\/meetings\/([^/]+)\/participants\/([^/]+)\/action$/);
  if (participantActionMatch && method === 'POST') {
    const session = requireAuth(db, req);
    const meetingId = decodeURIComponent(participantActionMatch[1]);
    const participantId = decodeURIComponent(participantActionMatch[2]);
    const meeting = db.prepare('SELECT * FROM meetings WHERE id = ?').get(meetingId) as Record<string, unknown> | undefined;
    if (!meeting) throw new HttpError(404, 'MEETING_NOT_FOUND', 'Meeting not found.');
    const callerParticipant = db.prepare(
      `SELECT role FROM participants WHERE meeting_id = ? AND user_id = ? AND status != 'removed' ORDER BY joined_at DESC LIMIT 1`
    ).get(meetingId, session.user_id) as { role?: string } | undefined;
    const isCallerPrivileged = meeting.host_id === session.user_id
      || session.user.role === 'admin'
      || callerParticipant?.role === 'host'
      || callerParticipant?.role === 'cohost';
    if (!isCallerPrivileged) {
      throw new HttpError(403, 'FORBIDDEN', 'Host or Co-Host permissions required.');
    }

    const body = await readJsonBody(req);
    const action = requireEnum(body.action, 'action', [
      'admit',
      'admit_all',
      'mute',
      'mute_all',
      'ask_unmute',
      'lower_all_hands',
      'remove',
      'make_cohost',
      'revoke_cohost',
    ] as const);

    if (action === 'admit_all') {
      const waitingRows = db.prepare(`
        SELECT p.id, p.user_id, p.display_name, p.role, u.email
        FROM participants p
        LEFT JOIN users u ON u.id = p.user_id
        WHERE p.meeting_id = ? AND p.status = 'waiting'
      `).all(meetingId) as Array<{ id: string; user_id: string | null; display_name: string; role: string; email: string | null }>;
      db.prepare(`UPDATE participants SET status = 'admitted' WHERE meeting_id = ? AND status = 'waiting'`).run(meetingId);
      for (const pRow of waitingRows) {
        recordAutoAttendanceCheckin(db, {
          meetingId,
          participantId: pRow.id,
          userId: pRow.user_id,
          attendeeName: pRow.display_name,
          attendeeEmail: pRow.email || '',
          attendeeRole: pRow.role,
        });
      }
    } else if (action === 'mute_all') {
      db.prepare(`
        UPDATE participants
        SET status = 'muted', audio_enabled = 0
        WHERE meeting_id = ? AND role NOT IN ('host', 'cohost') AND status IN ('admitted', 'muted')
      `).run(meetingId);
    } else if (action === 'admit') {
      db.prepare(`UPDATE participants SET status = 'admitted' WHERE id = ? AND meeting_id = ?`).run(participantId, meetingId);
      const pRow = db.prepare(`SELECT p.user_id, p.display_name, p.role, u.email FROM participants p LEFT JOIN users u ON u.id = p.user_id WHERE p.id = ?`).get(participantId) as { user_id: string | null; display_name: string; role: string; email: string | null } | undefined;
      if (pRow) {
        recordAutoAttendanceCheckin(db, {
          meetingId,
          participantId,
          userId: pRow.user_id,
          attendeeName: pRow.display_name,
          attendeeEmail: pRow.email || '',
          attendeeRole: pRow.role,
        });
      }
    } else if (action === 'mute') {
      db.prepare(`UPDATE participants SET status = 'muted', audio_enabled = 0 WHERE id = ? AND meeting_id = ?`).run(participantId, meetingId);
    } else if (action === 'make_cohost') {
      db.prepare(`UPDATE participants SET role = 'cohost' WHERE id = ? AND meeting_id = ? AND role != 'host'`).run(participantId, meetingId);
    } else if (action === 'revoke_cohost') {
      db.prepare(`UPDATE participants SET role = 'learner' WHERE id = ? AND meeting_id = ? AND role = 'cohost'`).run(participantId, meetingId);
    } else if (action === 'remove') {
      db.prepare(`UPDATE participants SET status = 'removed', left_at = ? WHERE id = ? AND meeting_id = ?`).run(
        new Date().toISOString(),
        participantId,
        meetingId
      );
    }

    recordAuditEvent(db, {
      actorUserId: session.user_id,
      entityType: 'participant',
      entityId: participantId,
      eventType: `host_${action}_participant`,
      details: { meetingId },
      ipAddress: getClientIp(req),
    });

    broadcastMeetingEvent?.(meetingId, {
      type: 'host_participant_action',
      participantId,
      action,
      byDisplayName: session.user.name,
    });
    sendJson(res, 200, { ok: true, action, participantId });
    return true;
  }

  // Update Zoom-style meeting settings (host or co-host)
  const settingsMatch = path.match(/^\/api\/meetings\/([^/]+)\/settings$/);
  if (settingsMatch && method === 'PATCH') {
    const session = requireAuth(db, req);
    const meetingId = decodeURIComponent(settingsMatch[1]);
    const meeting = db.prepare('SELECT * FROM meetings WHERE id = ?').get(meetingId) as Record<string, unknown> | undefined;
    if (!meeting) throw new HttpError(404, 'MEETING_NOT_FOUND', 'Meeting not found.');

    const callerPart = db.prepare(
      `SELECT role FROM participants WHERE meeting_id = ? AND user_id = ? AND status != 'removed' ORDER BY joined_at DESC LIMIT 1`
    ).get(meetingId, session.user_id) as { role?: string } | undefined;
    const isPrivilegedCaller = meeting.host_id === session.user_id || session.user.role === 'admin' || callerPart?.role === 'host' || callerPart?.role === 'cohost';
    if (!isPrivilegedCaller) {
      throw new HttpError(403, 'FORBIDDEN', 'Host or Co-Host permissions required.');
    }

    const body = await readJsonBody(req);
    const waitingRoomEnabled = body.waitingRoomEnabled !== undefined ? (optionalBool(body.waitingRoomEnabled, true) ? 1 : 0) : Number(meeting.waiting_room_enabled);
    const allowGuests = body.allowGuests !== undefined ? (optionalBool(body.allowGuests, true) ? 1 : 0) : Number(meeting.allow_guests);
    const passcode = body.passcode !== undefined ? (optionalString(body.passcode, 'passcode', 24) || '') : String(meeting.passcode || '');
    const hostVideoOn = body.hostVideoOn !== undefined ? (optionalBool(body.hostVideoOn, true) ? 1 : 0) : Number(meeting.host_video_on ?? 1);
    const participantVideoOn = body.participantVideoOn !== undefined ? (optionalBool(body.participantVideoOn, true) ? 1 : 0) : Number(meeting.participant_video_on ?? 1);
    const audioMode = body.audioMode ? requireEnum(body.audioMode, 'audioMode', ['computer', 'phone', 'both'] as const) : String(meeting.audio_mode || 'both');
    const allowJoinBeforeHost = body.allowJoinBeforeHost !== undefined ? (optionalBool(body.allowJoinBeforeHost, false) ? 1 : 0) : Number(meeting.allow_join_before_host ?? 0);
    const muteUponEntry = body.muteUponEntry !== undefined ? (optionalBool(body.muteUponEntry, true) ? 1 : 0) : Number(meeting.mute_upon_entry ?? 1);
    const autoRecordMode = body.autoRecordMode ? requireEnum(body.autoRecordMode, 'autoRecordMode', ['none', 'local', 'cloud'] as const) : String(meeting.auto_record_mode || 'none');
    const allowParticipantShare = body.allowParticipantShare !== undefined ? (optionalBool(body.allowParticipantShare, false) ? 1 : 0) : Number(meeting.allow_participant_share ?? 0);
    const allowParticipantRecord = body.allowParticipantRecord !== undefined ? (optionalBool(body.allowParticipantRecord, false) ? 1 : 0) : Number(meeting.allow_participant_record ?? 0);
    const allowParticipantWhiteboard = body.allowParticipantWhiteboard !== undefined ? (optionalBool(body.allowParticipantWhiteboard, false) ? 1 : 0) : Number(meeting.allow_participant_whiteboard ?? 0);
    const isLocked = body.isLocked !== undefined ? (optionalBool(body.isLocked, false) ? 1 : 0) : Number(meeting.is_locked ?? 0);

    db.prepare(`
      UPDATE meetings
      SET waiting_room_enabled = ?, allow_guests = ?, passcode = ?, host_video_on = ?, participant_video_on = ?,
          audio_mode = ?, allow_join_before_host = ?, mute_upon_entry = ?, auto_record_mode = ?,
          allow_participant_share = ?, allow_participant_record = ?, allow_participant_whiteboard = ?,
          is_locked = ?
      WHERE id = ?
    `).run(
      waitingRoomEnabled, allowGuests, passcode, hostVideoOn, participantVideoOn,
      audioMode, allowJoinBeforeHost, muteUponEntry, autoRecordMode,
      allowParticipantShare, allowParticipantRecord, allowParticipantWhiteboard,
      isLocked,
      meetingId
    );

    broadcastMeetingEvent?.(meetingId, {
      type: 'room_permissions',
      allowParticipantShare: Boolean(allowParticipantShare),
      allowParticipantRecord: Boolean(allowParticipantRecord),
      allowParticipantWhiteboard: Boolean(allowParticipantWhiteboard),
      isLocked: Boolean(isLocked),
      waitingRoomEnabled: Boolean(waitingRoomEnabled),
      byDisplayName: session.user.name,
    });

    const updated = db.prepare('SELECT * FROM meetings WHERE id = ?').get(meetingId);
    sendJson(res, 200, { meeting: updated });
    return true;
  }

  // Create invite token for meeting
  const createInviteMatch = path.match(/^\/api\/meetings\/([^/]+)\/invites$/);
  if (createInviteMatch && method === 'POST') {
    const session = requireAuth(db, req);
    const meetingId = decodeURIComponent(createInviteMatch[1]);
    const meeting = db.prepare('SELECT * FROM meetings WHERE id = ?').get(meetingId) as Record<string, unknown> | undefined;
    if (!meeting) throw new HttpError(404, 'MEETING_NOT_FOUND', 'Meeting not found.');
    if (meeting.host_id !== session.user_id && session.user.role !== 'admin') {
      throw new HttpError(403, 'FORBIDDEN', 'Only the host or admin can create invite links.');
    }

    const body = await readJsonBody(req);
    const label = optionalString(body.label, 'label', 100) || 'Meeting Invite';
    const expiresInHours = requireInt(body.expiresInHours ?? 24, 'expiresInHours', 1, 720);
    const maxUses = body.maxUses === null || body.maxUses === undefined ? 50 : requireInt(body.maxUses, 'maxUses', 1, 1000);
    const allowGuests = optionalBool(body.allowGuests, Boolean(meeting.allow_guests)) ? 1 : 0;

    const rawToken = generateOpaqueToken(32);
    const inviteId = newId('inv');
    const expiresAt = new Date(Date.now() + expiresInHours * 3600_000).toISOString();

    db.prepare(`
      INSERT INTO invite_tokens (id, meeting_id, token_hash, label, created_by, allow_guests, max_uses, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(inviteId, meetingId, sha256Hex(rawToken), label, session.user_id, allowGuests, maxUses, expiresAt);

    recordAuditEvent(db, {
      actorUserId: session.user_id,
      entityType: 'invite_token',
      entityId: inviteId,
      eventType: 'invite_created',
      details: { meetingId, expiresAt, allowGuests: Boolean(allowGuests) },
      ipAddress: getClientIp(req),
    });

    sendJson(res, 201, {
      invite: { id: inviteId, label, allow_guests: allowGuests, max_uses: maxUses, use_count: 0, expires_at: expiresAt, revoked_at: null },
      token: rawToken,
    });
    return true;
  }

  // Revoke invite token
  const revokeInviteMatch = path.match(/^\/api\/invites\/([^/]+)\/revoke$/);
  if (revokeInviteMatch && method === 'POST') {
    const session = requireAuth(db, req);
    const inviteId = decodeURIComponent(revokeInviteMatch[1]);
    const invite = db.prepare(`
      SELECT i.*, m.host_id FROM invite_tokens i JOIN meetings m ON m.id = i.meeting_id WHERE i.id = ?
    `).get(inviteId) as Record<string, unknown> | undefined;
    if (!invite) throw new HttpError(404, 'INVITE_NOT_FOUND', 'Invite token not found.');
    if (invite.host_id !== session.user_id && session.user.role !== 'admin') {
      throw new HttpError(403, 'FORBIDDEN', 'Only the host or admin can revoke invite tokens.');
    }

    const revokedAt = new Date().toISOString();
    db.prepare('UPDATE invite_tokens SET revoked_at = ? WHERE id = ?').run(revokedAt, inviteId);
    recordAuditEvent(db, {
      actorUserId: session.user_id,
      entityType: 'invite_token',
      entityId: inviteId,
      eventType: 'invite_revoked',
      ipAddress: getClientIp(req),
    });
    sendJson(res, 200, { ok: true, revokedAt });
    return true;
  }

  // Instant Zoom-style call from Chat or Quick Call (rings target users in real time)
  if (path === '/api/meetings/instant-call' && method === 'POST') {
    const session = requireAuth(db, req);
    const body = await readJsonBody(req);
    const callMode = body.callMode === 'audio' ? 'audio' : 'video';
    const rawTargets = Array.isArray(body.targetUserIds)
      ? body.targetUserIds.map((v) => String(v || '').trim()).filter(Boolean)
      : (typeof body.targetUserId === 'string' && body.targetUserId.trim() ? [body.targetUserId.trim()] : []);
    const targetIds = Array.from(new Set(rawTargets)).filter((id) => id !== session.user_id).slice(0, 20);

    const title = optionalString(body.title, 'title', 160)
      || (callMode === 'audio' ? `${session.user.name} · Audio Call` : `${session.user.name} · Video Call`);
    const passcode = String(crypto.randomInt(100000, 999999));
    const meetingId = newId('mtg');
    const roomCode = generateRoomCode();
    const nowIso = new Date().toISOString();
    const hostVideoOn = callMode === 'video' ? 1 : 0;
    const participantVideoOn = callMode === 'video' ? 1 : 0;

    let initialToken = '';
    withTransaction(db, () => {
      db.prepare(`
        INSERT INTO meetings (
          id, room_code, title, description, host_id, status, waiting_room_enabled, allow_guests, recording_consent_required,
          passcode, host_video_on, participant_video_on, audio_mode, allow_join_before_host, mute_upon_entry, auto_record_mode,
          allow_participant_share, allow_participant_record, allow_participant_whiteboard,
          started_at
        )
        VALUES (?, ?, ?, ?, ?, 'live', 0, 1, 0, ?, ?, ?, 'both', 1, 0, 'none', 1, 0, 1, ?)
      `).run(
        meetingId,
        roomCode,
        title,
        `Instant ${callMode} call started by ${session.user.name}`,
        session.user_id,
        passcode,
        hostVideoOn,
        participantVideoOn,
        nowIso
      );

      initialToken = generateOpaqueToken(32);
      db.prepare(`
        INSERT INTO invite_tokens (id, meeting_id, token_hash, label, created_by, allow_guests, max_uses, expires_at)
        VALUES (?, ?, ?, ?, ?, 1, 50, ?)
      `).run(
        newId('inv'),
        meetingId,
        sha256Hex(initialToken),
        'Instant Call Invite',
        session.user_id,
        new Date(Date.now() + 24 * 3600_000).toISOString()
      );
    });

    const meeting = db.prepare('SELECT * FROM meetings WHERE id = ?').get(meetingId);
    trackRingTargets(meetingId, targetIds);
    for (const targetId of targetIds) {
      broadcastToTopic?.(`user:${targetId}`, {
        type: 'incoming_call',
        meetingId,
        roomCode,
        passcode,
        inviteToken: initialToken,
        title,
        callMode,
        callerUserId: session.user_id,
        callerName: session.user.name,
        callerRole: session.user.role,
        callerAvatarColor: session.user.avatar_color || '#155EEF',
        sentAt: nowIso,
      });
    }

    recordAuditEvent(db, {
      actorUserId: session.user_id,
      entityType: 'meeting',
      entityId: meetingId,
      eventType: 'instant_call_started',
      details: { callMode, targetIds },
      ipAddress: getClientIp(req),
    });

    sendJson(res, 201, { meeting, inviteToken: initialToken, ringedUserIds: targetIds });
    return true;
  }

  // Ring specific participants into an existing meeting
  const ringMatch = path.match(/^\/api\/meetings\/([^/]+)\/ring$/);
  if (ringMatch && method === 'POST') {
    const session = requireAuth(db, req);
    const meetingId = decodeURIComponent(ringMatch[1]);
    const meeting = db.prepare('SELECT * FROM meetings WHERE id = ?').get(meetingId) as Record<string, unknown> | undefined;
    if (!meeting) throw new HttpError(404, 'MEETING_NOT_FOUND', 'Meeting not found.');
    if (meeting.status === 'ended') throw new HttpError(409, 'MEETING_ENDED', 'This meeting has already ended.');

    const body = await readJsonBody(req);
    const callMode = body.callMode === 'audio' ? 'audio' : 'video';
    const rawTargets = Array.isArray(body.targetUserIds)
      ? body.targetUserIds.map((v) => String(v || '').trim()).filter(Boolean)
      : (typeof body.targetUserId === 'string' && body.targetUserId.trim() ? [body.targetUserId.trim()] : []);
    const targetIds = Array.from(new Set(rawTargets)).filter((id) => id !== session.user_id).slice(0, 30);
    if (!targetIds.length) {
      throw new HttpError(400, 'TARGETS_REQUIRED', 'Select at least one person to call.');
    }

    const nowIso = new Date().toISOString();
    trackRingTargets(meetingId, targetIds);
    for (const targetId of targetIds) {
      broadcastToTopic?.(`user:${targetId}`, {
        type: 'incoming_call',
        meetingId,
        roomCode: String(meeting.room_code || ''),
        passcode: String(meeting.passcode || ''),
        title: String(meeting.title || 'Celestial Meet Call'),
        callMode,
        callerUserId: session.user_id,
        callerName: session.user.name,
        callerRole: session.user.role,
        callerAvatarColor: session.user.avatar_color || '#155EEF',
        sentAt: nowIso,
      });
    }

    sendJson(res, 200, { ok: true, ringedUserIds: targetIds });
    return true;
  }

  // Notify meeting & caller when an incoming call is accepted or declined
  const callRespMatch = path.match(/^\/api\/meetings\/([^/]+)\/call-response$/);
  if (callRespMatch && method === 'POST') {
    const session = requireAuth(db, req);
    const meetingId = decodeURIComponent(callRespMatch[1]);
    const body = await readJsonBody(req);
    const status = requireEnum(body.status, 'status', ['accepted', 'declined', 'busy'] as const);
    const payload = {
      type: 'call_response',
      meetingId,
      userId: session.user_id,
      userName: session.user.name,
      status,
      respondedAt: new Date().toISOString(),
    };
    activeRingTargets.get(meetingId)?.delete(session.user_id);
    broadcastMeetingEvent?.(meetingId, payload);
    if (typeof body.callerUserId === 'string' && body.callerUserId.trim()) {
      broadcastToTopic?.(`user:${body.callerUserId.trim()}`, payload);
    }
    sendJson(res, 200, { ok: true, status });
    return true;
  }

  // Caller cancels an unanswered outgoing ring (stops ringing on recipient screens)
  const cancelRingMatch = path.match(/^\/api\/meetings\/([^/]+)\/cancel-ring$/);
  if (cancelRingMatch && method === 'POST') {
    const session = requireAuth(db, req);
    const meetingId = decodeURIComponent(cancelRingMatch[1]);
    const body = await readJsonBody(req);
    const explicitIds = Array.isArray(body.targetUserIds)
      ? body.targetUserIds.map((v) => String(v || '').trim()).filter(Boolean)
      : [];
    const tracked = Array.from(activeRingTargets.get(meetingId) || []);
    const allTargets = Array.from(new Set([...tracked, ...explicitIds]));
    for (const targetId of allTargets) {
      broadcastToTopic?.(`user:${targetId}`, {
        type: 'call_cancelled',
        meetingId,
        callerName: session.user.name,
        reason: 'cancelled',
      });
    }
    activeRingTargets.delete(meetingId);
    broadcastMeetingEvent?.(meetingId, { type: 'call_cancelled', meetingId, callerName: session.user.name });
    sendJson(res, 200, { ok: true, cancelledUserIds: allTargets });
    return true;
  }

  return false;
}
