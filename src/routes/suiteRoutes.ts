import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from '../db/client.ts';
import { getAuthSession, recordAuditEvent, requireAuth, requireRole } from '../security/auth.ts';
import { generateRoomCode, newId } from '../security/crypto.ts';
import { publicRateLimiter } from '../security/rateLimit.ts';
import {
  HttpError,
  optionalString,
  requireEmail,
  requireEnum,
  requireInt,
  requireIsoDate,
  requireString,
} from '../security/validate.ts';
import type { PrivateObjectStorage } from '../storage/objectStorage.ts';
import { getClientIp, readBodyBuffer, readJsonBody, sendJson } from './httpUtils.ts';

function parseRecipientInput(
  rawRecipient: unknown,
  explicitName?: string
): { email: string; displayName: string } {
  const raw = requireString(rawRecipient, 'recipientEmail', { min: 5, max: 240 });
  const angleMatch = raw.match(/^(.*?)<([^<>]+)>$/);
  if (angleMatch) {
    const label = angleMatch[1].replace(/^["'\s]+|["'\s]+$/g, '');
    return {
      email: requireEmail(angleMatch[2], 'recipientEmail'),
      displayName: explicitName || label,
    };
  }
  return {
    email: requireEmail(raw, 'recipientEmail'),
    displayName: explicitName || '',
  };
}

function listUserMailContacts(db: DatabaseSync, userId: string): Array<{
  email: string;
  name: string;
  role: string;
  source: 'saved' | 'directory';
}> {
  const savedRows = db.prepare(`
    SELECT c.email, c.display_name, u.name as user_name, u.role as user_role
    FROM mail_contacts c
    LEFT JOIN users u ON LOWER(u.email) = LOWER(c.email) AND u.is_active = 1
    WHERE c.owner_user_id = ?
    ORDER BY c.last_used_at DESC
    LIMIT 60
  `).all(userId) as Array<{
    email: string;
    display_name: string;
    user_name: string | null;
    user_role: string | null;
  }>;

  const dirRows = db.prepare(`
    SELECT email, name, role
    FROM users
    WHERE is_active = 1
    ORDER BY name ASC
    LIMIT 100
  `).all() as Array<{ email: string; name: string; role: string }>;

  const seen = new Set<string>();
  const contacts: Array<{ email: string; name: string; role: string; source: 'saved' | 'directory' }> = [];

  for (const row of savedRows) {
    const email = row.email.toLowerCase();
    if (seen.has(email)) continue;
    seen.add(email);
    contacts.push({
      email,
      name: row.user_name || row.display_name || email,
      role: row.user_role || 'saved contact',
      source: 'saved',
    });
  }

  for (const u of dirRows) {
    const email = u.email.toLowerCase();
    if (seen.has(email)) continue;
    seen.add(email);
    contacts.push({
      email,
      name: u.name,
      role: u.role,
      source: 'directory',
    });
  }

  return contacts;
}

export async function handleSuiteRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  db: DatabaseSync,
  storage: PrivateObjectStorage,
  broadcastSuiteEvent?: (topic: string, event: Record<string, unknown>) => void
): Promise<boolean> {
  const method = (req.method || 'GET').toUpperCase();
  const path = url.pathname;

  // --- CHAT ---
  if (path === '/api/chat/channels' && method === 'GET') {
    const session = requireAuth(db, req);
    const channels = db.prepare(`
      SELECT c.*,
        (SELECT COUNT(*) FROM chat_messages m WHERE m.channel_id = c.id) as message_count,
        (SELECT m2.body FROM chat_messages m2 WHERE m2.channel_id = c.id ORDER BY m2.created_at DESC LIMIT 1) as last_message_body,
        (SELECT m2.created_at FROM chat_messages m2 WHERE m2.channel_id = c.id ORDER BY m2.created_at DESC LIMIT 1) as last_message_at,
        (SELECT u2.name FROM chat_messages m2 JOIN users u2 ON u2.id = m2.sender_id WHERE m2.channel_id = c.id ORDER BY m2.created_at DESC LIMIT 1) as last_sender_name
      FROM chat_channels c
      WHERE c.dm_pair_key IS NULL OR INSTR(c.dm_pair_key, ?) > 0
      ORDER BY COALESCE(last_message_at, c.created_at) DESC
    `).all(session.user_id);

    const contacts = db.prepare(`
      SELECT id, name, email, role, department, avatar_color, avatar_url
      FROM users WHERE is_active = 1 AND id != ?
      ORDER BY name ASC
    `).all(session.user_id) as Array<{ id: string; name: string; email: string; role: string; department: string; avatar_color: string; avatar_url: string }>;

    const byId = new Map(contacts.map((u) => [u.id, u]));
    const enriched = channels.map((ch: Record<string, unknown>) => {
      if (!ch.dm_pair_key) return ch;
      const otherId = String(ch.dm_pair_key).split(':').find((id) => id !== session.user_id);
      const peer = otherId ? byId.get(otherId) : undefined;
      if (!peer) return ch;
      return {
        ...ch,
        name: peer.name,
        description: `${peer.role[0].toUpperCase() + peer.role.slice(1)} · ${peer.department}`,
        is_direct: true,
        peer_user_id: peer.id,
        peer_avatar_color: peer.avatar_color,
        peer_avatar_url: peer.avatar_url || '',
      };
    });

    sendJson(res, 200, { channels: enriched, contacts });
    return true;
  }

  if (path === '/api/chat/direct' && method === 'POST') {
    const session = requireAuth(db, req);
    const body = await readJsonBody(req);
    const emailRaw = optionalString(body.email, 'email', 160);
    let target: { id: string; name: string; role: string; avatar_color: string } | undefined;

    if (emailRaw) {
      const normalizedEmail = requireEmail(emailRaw, 'email');
      target = db.prepare('SELECT id, name, role, avatar_color FROM users WHERE lower(email) = lower(?) AND is_active = 1').get(normalizedEmail) as typeof target;
    } else {
      const targetUserId = requireString(body.targetUserId, 'targetUserId', { min: 3, max: 120 });
      target = db.prepare('SELECT id, name, role, avatar_color FROM users WHERE id = ? AND is_active = 1').get(targetUserId) as typeof target;
    }

    if (!target) throw new HttpError(404, 'USER_NOT_FOUND', 'User not found with that email or ID.');
    if (target.id === session.user_id) {
      throw new HttpError(400, 'INVALID_TARGET', 'Cannot create a direct chat with yourself.');
    }

    const pairKey = [session.user_id, target.id].sort().join(':');
    let channel = db.prepare(`
      SELECT c.*, (SELECT COUNT(*) FROM chat_messages m WHERE m.channel_id = c.id) as message_count
      FROM chat_channels c WHERE c.dm_pair_key = ? LIMIT 1
    `).get(pairKey) as Record<string, unknown> | undefined;

    if (!channel) {
      const id = newId('ch');
      db.prepare(`
        INSERT INTO chat_channels (id, name, description, channel_type, created_by, dm_pair_key)
        VALUES (?, ?, ?, 'general', ?, ?)
      `).run(id, `${target.name} · Direct`, `Direct messages between ${session.user.name} and ${target.name}`, session.user_id, pairKey);
      channel = db.prepare('SELECT *, 0 as message_count FROM chat_channels WHERE id = ?').get(id) as Record<string, unknown>;
    }
    sendJson(res, 200, { channel, contact: target });
    return true;
  }

  if (path === '/api/chat/channels' && method === 'POST') {
    const session = requireAuth(db, req);
    const body = await readJsonBody(req);
    const name = requireString(body.name, 'name', { min: 2, max: 80 });
    const description = optionalString(body.description, 'description', 300);
    const channelType = body.channelType ? requireEnum(body.channelType, 'channelType', ['course', 'general', 'meeting'] as const) : 'course';
    const id = newId('ch');
    db.prepare('INSERT INTO chat_channels (id, name, description, channel_type, created_by) VALUES (?, ?, ?, ?, ?)').run(
      id, name, description, channelType, session.user_id
    );
    const channel = db.prepare('SELECT * FROM chat_channels WHERE id = ?').get(id);
    sendJson(res, 201, { channel });
    return true;
  }

  const chMsgMatch = path.match(/^\/api\/chat\/channels\/([^/]+)\/messages$/);
  if (chMsgMatch && method === 'GET') {
    const session = requireAuth(db, req);
    const channelId = decodeURIComponent(chMsgMatch[1]);
    const ch = db.prepare('SELECT id, dm_pair_key FROM chat_channels WHERE id = ?').get(channelId) as { id: string; dm_pair_key: string | null } | undefined;
    if (!ch) throw new HttpError(404, 'CHANNEL_NOT_FOUND', 'Chat channel not found.');
    if (ch.dm_pair_key && !ch.dm_pair_key.split(':').includes(session.user_id)) {
      throw new HttpError(403, 'FORBIDDEN', 'Not a participant in this direct chat.');
    }
    const messages = db.prepare(`
      SELECT m.*, u.name as sender_name, u.role as sender_role, u.avatar_color, u.avatar_url
      FROM chat_messages m JOIN users u ON u.id = m.sender_id
      WHERE m.channel_id = ?
      ORDER BY m.created_at ASC LIMIT 200
    `).all(channelId);
    sendJson(res, 200, { messages });
    return true;
  }

  if (chMsgMatch && method === 'POST') {
    const session = requireAuth(db, req);
    const channelId = decodeURIComponent(chMsgMatch[1]);
    const ch = db.prepare('SELECT id, dm_pair_key FROM chat_channels WHERE id = ?').get(channelId) as { id: string; dm_pair_key: string | null } | undefined;
    if (!ch) throw new HttpError(404, 'CHANNEL_NOT_FOUND', 'Chat channel not found.');
    if (ch.dm_pair_key && !ch.dm_pair_key.split(':').includes(session.user_id)) {
      throw new HttpError(403, 'FORBIDDEN', 'Not a participant in this direct chat.');
    }
    const body = await readJsonBody(req);
    const text = requireString(body.body, 'body', { min: 1, max: 2000 });
    const replyToId = optionalString(body.replyToId, 'replyToId', 120) || null;
    let replyPreviewJson: string | null = null;
    if (replyToId) {
      const parent = db.prepare(`
        SELECT m.id, m.body, u.name as sender_name
        FROM chat_messages m JOIN users u ON u.id = m.sender_id
        WHERE m.id = ? AND m.channel_id = ?
      `).get(replyToId, channelId) as { id: string; body: string; sender_name: string } | undefined;
      if (parent) {
        replyPreviewJson = JSON.stringify({
          id: parent.id,
          senderName: parent.sender_name,
          body: String(parent.body).slice(0, 120),
        });
      }
    }
    const msgId = newId('msg');
    const nowIso = new Date().toISOString();
    db.prepare(`
      INSERT INTO chat_messages (id, channel_id, sender_id, body, reply_to_id, reply_preview_json, reactions_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, '{}', ?)
    `).run(msgId, channelId, session.user_id, text, replyToId, replyPreviewJson, nowIso);
    const msg = {
      id: msgId,
      channel_id: channelId,
      sender_id: session.user_id,
      sender_name: session.user.name,
      sender_role: session.user.role,
      avatar_color: session.user.avatar_color,
      avatar_url: session.user.avatar_url || '',
      body: text,
      reply_to_id: replyToId,
      reply_preview_json: replyPreviewJson,
      reactions_json: '{}',
      attachment_kind: '',
      attachment_name: '',
      attachment_mime: '',
      attachment_size: 0,
      created_at: nowIso,
    };
    broadcastSuiteEvent?.(`chat:${channelId}`, { type: 'chat_message', message: msg });
    sendJson(res, 201, { message: msg });
    return true;
  }

  const chAttMatch = path.match(/^\/api\/chat\/channels\/([^/]+)\/attachments$/);
  if (chAttMatch && method === 'POST') {
    const session = requireAuth(db, req);
    const channelId = decodeURIComponent(chAttMatch[1]);
    const ch = db.prepare('SELECT id, dm_pair_key FROM chat_channels WHERE id = ?').get(channelId) as { id: string; dm_pair_key: string | null } | undefined;
    if (!ch) throw new HttpError(404, 'CHANNEL_NOT_FOUND', 'Chat channel not found.');
    if (ch.dm_pair_key && !ch.dm_pair_key.split(':').includes(session.user_id)) {
      throw new HttpError(403, 'FORBIDDEN', 'Not a participant in this direct chat.');
    }

    const buf = await readBodyBuffer(req, 25 * 1024 * 1024);
    if (buf.byteLength === 0) {
      throw new HttpError(400, 'EMPTY_ATTACHMENT', 'Attachment file cannot be empty.');
    }

    const rawMime = String(req.headers['content-type'] || 'application/octet-stream').split(';')[0].trim().toLowerCase();
    const rawName = (url.searchParams.get('fileName') || 'attachment').replace(/[^\w.\-() ]+/g, '_').slice(0, 140) || 'attachment';
    const caption = optionalString(url.searchParams.get('caption') || '', 'caption', 2000);
    const replyToId = optionalString(url.searchParams.get('replyToId') || '', 'replyToId', 120) || null;
    const requestedKind = url.searchParams.get('kind');
    const inferredKind: 'audio' | 'video' | 'image' | 'file' =
      requestedKind === 'audio' || requestedKind === 'video' || requestedKind === 'image' || requestedKind === 'file'
        ? requestedKind
        : rawMime.startsWith('audio/')
          ? 'audio'
          : rawMime.startsWith('video/')
            ? 'video'
            : rawMime.startsWith('image/')
              ? 'image'
              : 'file';

    let replyPreviewJson: string | null = null;
    if (replyToId) {
      const parent = db.prepare(`
        SELECT m.id, m.body, u.name as sender_name
        FROM chat_messages m JOIN users u ON u.id = m.sender_id
        WHERE m.id = ? AND m.channel_id = ?
      `).get(replyToId, channelId) as { id: string; body: string; sender_name: string } | undefined;
      if (parent) {
        replyPreviewJson = JSON.stringify({
          id: parent.id,
          senderName: parent.sender_name,
          body: String(parent.body).slice(0, 120),
        });
      }
    }

    const msgId = newId('msg');
    const storageKey = `chat/${msgId}_${rawName}`;
    const sizeBytes = storage.writeObject(storageKey, buf);
    const defaultLabel =
      inferredKind === 'audio'
        ? `Voice / Audio: ${rawName}`
        : inferredKind === 'video'
          ? `Video: ${rawName}`
          : inferredKind === 'image'
            ? `Photo: ${rawName}`
            : `File: ${rawName}`;
    const bodyText = caption || defaultLabel;
    const nowIso = new Date().toISOString();

    db.prepare(`
      INSERT INTO chat_messages (
        id, channel_id, sender_id, body, reply_to_id, reply_preview_json, reactions_json,
        attachment_kind, attachment_name, attachment_mime, attachment_size, attachment_key, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?, ?, ?)
    `).run(
      msgId, channelId, session.user_id, bodyText, replyToId, replyPreviewJson,
      inferredKind, rawName, rawMime, sizeBytes, storageKey, nowIso
    );

    const msg = {
      id: msgId,
      channel_id: channelId,
      sender_id: session.user_id,
      sender_name: session.user.name,
      sender_role: session.user.role,
      avatar_color: session.user.avatar_color,
      avatar_url: session.user.avatar_url || '',
      body: bodyText,
      reply_to_id: replyToId,
      reply_preview_json: replyPreviewJson,
      reactions_json: '{}',
      attachment_kind: inferredKind,
      attachment_name: rawName,
      attachment_mime: rawMime,
      attachment_size: sizeBytes,
      created_at: nowIso,
    };
    broadcastSuiteEvent?.(`chat:${channelId}`, { type: 'chat_message', message: msg });
    sendJson(res, 201, { message: msg });
    return true;
  }

  const chatAttGetMatch = path.match(/^\/api\/chat\/attachments\/([^/]+)$/);
  if (chatAttGetMatch && method === 'GET') {
    const session = requireAuth(db, req);
    const msgId = decodeURIComponent(chatAttGetMatch[1]);
    const row = db.prepare(`
      SELECT m.attachment_key, m.attachment_mime, m.attachment_name, m.attachment_size, c.dm_pair_key
      FROM chat_messages m
      JOIN chat_channels c ON c.id = m.channel_id
      WHERE m.id = ?
    `).get(msgId) as {
      attachment_key: string;
      attachment_mime: string;
      attachment_name: string;
      attachment_size: number;
      dm_pair_key: string | null;
    } | undefined;
    if (!row || !row.attachment_key) {
      throw new HttpError(404, 'ATTACHMENT_NOT_FOUND', 'Attachment not found.');
    }
    if (row.dm_pair_key && !row.dm_pair_key.split(':').includes(session.user_id)) {
      throw new HttpError(403, 'FORBIDDEN', 'Not a participant in this direct chat.');
    }
    const totalSize = storage.getSize(row.attachment_key);
    if (!totalSize) {
      throw new HttpError(404, 'FILE_NOT_FOUND', 'Attachment file missing from storage.');
    }
    const asDownload = url.searchParams.get('download') === '1';
    const disposition = asDownload ? 'attachment' : 'inline';
    const safeDispName = row.attachment_name.replace(/"/g, '');
    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader));
      if (match) {
        const start = match[1] ? Number.parseInt(match[1], 10) : 0;
        const end = match[2] ? Math.min(Number.parseInt(match[2], 10), totalSize - 1) : totalSize - 1;
        if (start <= end && start < totalSize) {
          res.writeHead(206, {
            'Content-Type': row.attachment_mime || 'application/octet-stream',
            'Content-Range': `bytes ${start}-${end}/${totalSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(end - start + 1),
            'Content-Disposition': `${disposition}; filename="${safeDispName}"`,
            'Cache-Control': 'private, no-store',
          });
          storage.createReadStream(row.attachment_key, start, end).pipe(res);
          return true;
        }
      }
    }
    res.writeHead(200, {
      'Content-Type': row.attachment_mime || 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Content-Length': String(totalSize),
      'Content-Disposition': `${disposition}; filename="${safeDispName}"`,
      'Cache-Control': 'private, no-store',
    });
    storage.createReadStream(row.attachment_key).pipe(res);
    return true;
  }

  const msgReactMatch = path.match(/^\/api\/chat\/messages\/([^/]+)\/react$/);
  if (msgReactMatch && method === 'POST') {
    const session = requireAuth(db, req);
    const messageId = decodeURIComponent(msgReactMatch[1]);
    const body = await readJsonBody(req);
    const emoji = requireEnum(body.emoji, 'emoji', ['👍', '❤️', '😂', '🎉', '🔥', '🙏'] as const);
    const row = db.prepare('SELECT id, channel_id, reactions_json FROM chat_messages WHERE id = ?').get(messageId) as {
      id: string;
      channel_id: string;
      reactions_json: string;
    } | undefined;
    if (!row) throw new HttpError(404, 'MESSAGE_NOT_FOUND', 'Message not found.');

    let map: Record<string, string[]> = {};
    try { map = JSON.parse(row.reactions_json || '{}') || {}; } catch { map = {}; }
    const list = Array.isArray(map[emoji]) ? map[emoji] : [];
    if (list.includes(session.user_id)) {
      map[emoji] = list.filter((id) => id !== session.user_id);
      if (map[emoji].length === 0) delete map[emoji];
    } else {
      map[emoji] = [...list, session.user_id];
    }
    const serialized = JSON.stringify(map);
    db.prepare('UPDATE chat_messages SET reactions_json = ? WHERE id = ?').run(serialized, messageId);
    broadcastSuiteEvent?.(`chat:${row.channel_id}`, { type: 'chat_reaction', messageId, reactionsJson: serialized });
    sendJson(res, 200, { messageId, reactionsJson: serialized });
    return true;
  }

  const msgDeleteMatch = path.match(/^\/api\/chat\/messages\/([^/]+)$/);
  if (msgDeleteMatch && method === 'DELETE') {
    const session = requireAuth(db, req);
    const messageId = decodeURIComponent(msgDeleteMatch[1]);
    const row = db.prepare('SELECT id, channel_id, sender_id, attachment_key FROM chat_messages WHERE id = ?').get(messageId) as {
      id: string;
      channel_id: string;
      sender_id: string;
      attachment_key?: string;
    } | undefined;
    if (!row) throw new HttpError(404, 'MESSAGE_NOT_FOUND', 'Message not found.');
    if (row.sender_id !== session.user_id && session.user.role !== 'admin') {
      throw new HttpError(403, 'FORBIDDEN', 'Only the sender or admin can delete this message.');
    }
    if (row.attachment_key) {
      storage.deleteObject(row.attachment_key);
    }
    db.prepare('DELETE FROM chat_messages WHERE id = ?').run(messageId);
    broadcastSuiteEvent?.(`chat:${row.channel_id}`, { type: 'chat_deleted', messageId, channelId: row.channel_id });
    sendJson(res, 200, { ok: true, messageId });
    return true;
  }

  // --- MAIL ---
  if (path === '/api/mail/contacts' && method === 'GET') {
    const session = requireAuth(db, req);
    const q = (url.searchParams.get('q') || '').trim().toLowerCase();
    const allContacts = listUserMailContacts(db, session.user_id);
    const contacts = q
      ? allContacts.filter((c) => c.email.includes(q) || c.name.toLowerCase().includes(q))
      : allContacts;
    sendJson(res, 200, { contacts });
    return true;
  }

  if (path === '/api/mail' && method === 'GET') {
    const session = requireAuth(db, req);
    const box = url.searchParams.get('box') || 'inbox';
    const messages = box === 'sent'
      ? db.prepare(`
          SELECT m.*,
            COALESCE(u.name, NULLIF(m.recipient_name, ''), m.recipient_email) as other_name,
            COALESCE(u.email, m.recipient_email) as other_email,
            CASE WHEN m.recipient_id IS NULL THEN 1 ELSE 0 END as is_external
          FROM mail_messages m
          LEFT JOIN users u ON u.id = m.recipient_id
          WHERE m.sender_id = ?
          ORDER BY m.created_at DESC
        `).all(session.user_id)
      : db.prepare(`
          SELECT m.*, u.name as other_name, u.email as other_email, 0 as is_external
          FROM mail_messages m JOIN users u ON u.id = m.sender_id
          WHERE m.recipient_id = ? AND m.is_archived = ?
          ORDER BY m.created_at DESC
        `).all(session.user_id, box === 'archived' ? 1 : 0);
    const contacts = listUserMailContacts(db, session.user_id);
    sendJson(res, 200, { messages, contacts });
    return true;
  }

  if (path === '/api/mail' && method === 'POST') {
    const session = requireAuth(db, req);
    const body = await readJsonBody(req);
    const explicitName = optionalString(body.recipientName, 'recipientName', 120);
    const parsedRecipient = parseRecipientInput(body.recipientEmail, explicitName);
    const recipientEmail = parsedRecipient.email;
    const subject = requireString(body.subject, 'subject', { min: 1, max: 180 });
    const text = requireString(body.body, 'body', { min: 1, max: 8000 });
    const recipient = db.prepare('SELECT id, name, email FROM users WHERE LOWER(email) = ? AND is_active = 1').get(recipientEmail) as
      | { id: string; name: string; email: string }
      | undefined;

    const resolvedName = recipient?.name || parsedRecipient.displayName || recipientEmail;
    const id = newId('mail');

    withTransaction(db, () => {
      db.prepare(`
        INSERT INTO mail_messages (id, sender_id, recipient_id, recipient_email, recipient_name, subject, body)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(id, session.user_id, recipient?.id || null, recipientEmail, resolvedName, subject, text);

      db.prepare(`
        INSERT INTO mail_contacts (id, owner_user_id, email, display_name, last_used_at)
        VALUES (?, ?, ?, ?, datetime('now'))
        ON CONFLICT(owner_user_id, email) DO UPDATE SET
          display_name = CASE WHEN excluded.display_name != '' THEN excluded.display_name ELSE mail_contacts.display_name END,
          last_used_at = datetime('now')
      `).run(newId('mc'), session.user_id, recipientEmail, resolvedName);
    });

    const message = db.prepare('SELECT * FROM mail_messages WHERE id = ?').get(id);
    sendJson(res, 201, {
      message,
      deliveryMode: recipient ? 'internal' : 'external_saved',
    });
    return true;
  }

  const mailReadMatch = path.match(/^\/api\/mail\/([^/]+)\/read$/);
  if (mailReadMatch && method === 'POST') {
    const session = requireAuth(db, req);
    const mailId = decodeURIComponent(mailReadMatch[1]);
    db.prepare('UPDATE mail_messages SET is_read = 1 WHERE id = ? AND recipient_id = ?').run(mailId, session.user_id);
    sendJson(res, 200, { ok: true });
    return true;
  }

  const mailArchiveMatch = path.match(/^\/api\/mail\/([^/]+)\/archive$/);
  if (mailArchiveMatch && method === 'POST') {
    const session = requireAuth(db, req);
    const mailId = decodeURIComponent(mailArchiveMatch[1]);
    db.prepare('UPDATE mail_messages SET is_archived = 1, is_read = 1 WHERE id = ? AND recipient_id = ?').run(mailId, session.user_id);
    sendJson(res, 200, { ok: true });
    return true;
  }

  // --- SCHEDULER ---
  if (path === '/api/scheduler/profiles' && method === 'GET') {
    const session = getAuthSession(db, req);
    const profiles = db.prepare(`
      SELECT p.*, u.name as host_name, u.department as host_department
      FROM scheduler_profiles p JOIN users u ON u.id = p.user_id
      WHERE p.is_active = 1
      ORDER BY p.created_at DESC
    `).all();
    const myBookings = session
      ? db.prepare(`
          SELECT b.*, p.title as profile_title, m.room_code
          FROM scheduler_bookings b
          JOIN scheduler_profiles p ON p.id = b.profile_id
          LEFT JOIN meetings m ON m.id = b.meeting_id
          WHERE b.host_user_id = ? OR b.booker_email = ?
          ORDER BY b.slot_start DESC
        `).all(session.user_id, session.user.email)
      : [];
    sendJson(res, 200, { profiles, myBookings });
    return true;
  }

  if (path === '/api/scheduler/profiles' && method === 'POST') {
    const session = requireAuth(db, req);
    requireRole(session, ['instructor', 'admin']);
    const body = await readJsonBody(req);
    const title = requireString(body.title, 'title', { min: 3, max: 160 });
    const description = optionalString(body.description, 'description', 600);
    const durationMinutes = requireInt(body.durationMinutes ?? 30, 'durationMinutes', 15, 180);
    const startHour = requireInt(body.startHour ?? 9, 'startHour', 0, 22);
    const endHour = requireInt(body.endHour ?? 17, 'endHour', startHour + 1, 23);
    const timezone = optionalString(body.timezone, 'timezone', 64) || 'UTC';
    const rawSlug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
    const slug = `${rawSlug || 'booking'}-${Math.floor(1000 + Math.random() * 9000)}`;
    const id = newId('sch');

    db.prepare(`
      INSERT INTO scheduler_profiles (id, user_id, slug, title, description, duration_minutes, timezone, start_hour, end_hour)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, session.user_id, slug, title, description, durationMinutes, timezone, startHour, endHour);

    const profile = db.prepare('SELECT * FROM scheduler_profiles WHERE id = ?').get(id);
    sendJson(res, 201, { profile });
    return true;
  }

  // Book an appointment (transactional: creates booking + meeting room + calendar event)
  const bookMatch = path.match(/^\/api\/scheduler\/profiles\/([^/]+)\/book$/);
  if (bookMatch && method === 'POST') {
    const ip = getClientIp(req);
    publicRateLimiter.check(`book:${ip}`, 20, 60_000);
    const profileIdOrSlug = decodeURIComponent(bookMatch[1]);
    const session = getAuthSession(db, req);
    const body = await readJsonBody(req);

    const bookerName = session ? session.user.name : requireString(body.bookerName, 'bookerName', { min: 2, max: 120 });
    const bookerEmail = session ? session.user.email : requireEmail(body.bookerEmail, 'bookerEmail');
    const slotStart = requireIsoDate(body.slotStart, 'slotStart');
    const notes = optionalString(body.notes, 'notes', 500);

    const created = withTransaction(db, () => {
      const profile = db.prepare('SELECT * FROM scheduler_profiles WHERE id = ? OR slug = ?').get(profileIdOrSlug, profileIdOrSlug) as Record<string, unknown> | undefined;
      if (!profile || !profile.is_active) throw new HttpError(404, 'PROFILE_NOT_FOUND', 'Scheduling profile not found.');

      const startMs = Date.parse(slotStart);
      if (startMs < Date.now() - 60_000) throw new HttpError(400, 'PAST_SLOT', 'Please choose a future appointment time.');
      const slotEnd = new Date(startMs + Number(profile.duration_minutes) * 60_000).toISOString();

      const conflict = db.prepare(`
        SELECT id FROM scheduler_bookings
        WHERE profile_id = ? AND status = 'confirmed' AND NOT (slot_end <= ? OR slot_start >= ?)
      `).get(String(profile.id), slotStart, slotEnd);
      if (conflict) throw new HttpError(409, 'SLOT_TAKEN', 'That time slot is already booked. Please choose another time.');

      const meetingId = newId('mtg');
      const roomCode = generateRoomCode();
      db.prepare(`
        INSERT INTO meetings (id, room_code, title, description, host_id, status, waiting_room_enabled, allow_guests, scheduled_start, scheduled_end)
        VALUES (?, ?, ?, ?, ?, 'waiting', 1, 1, ?, ?)
      `).run(meetingId, roomCode, `${profile.title} · ${bookerName}`, notes || 'Scheduled consultation', String(profile.user_id), slotStart, slotEnd);

      const eventId = newId('evt');
      db.prepare(`
        INSERT INTO calendar_events (id, user_id, title, description, event_type, start_time, end_time, timezone, linked_meeting_id, location, is_shared)
        VALUES (?, ?, ?, ?, 'meeting', ?, ?, ?, ?, ?, 1)
      `).run(eventId, String(profile.user_id), `Scheduled: ${bookerName}`, notes, slotStart, slotEnd, String(profile.timezone), meetingId, `Room ${roomCode}`);

      const bookingId = newId('bkg');
      db.prepare(`
        INSERT INTO scheduler_bookings (id, profile_id, host_user_id, booker_name, booker_email, notes, slot_start, slot_end, meeting_id, calendar_event_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(bookingId, String(profile.id), String(profile.user_id), bookerName, bookerEmail, notes, slotStart, slotEnd, meetingId, eventId);

      recordAuditEvent(db, {
        actorUserId: session ? session.user_id : null,
        entityType: 'scheduler_booking',
        entityId: bookingId,
        eventType: 'appointment_booked',
        details: { profileId: profile.id, slotStart, roomCode },
        ipAddress: ip,
      });

      return db.prepare(`
        SELECT b.*, m.room_code FROM scheduler_bookings b LEFT JOIN meetings m ON m.id = b.meeting_id WHERE b.id = ?
      `).get(bookingId);
    });

    sendJson(res, 201, { booking: created });
    return true;
  }

  // --- WHITEBOARD ---
  if (path === '/api/whiteboards' && method === 'GET') {
    requireAuth(db, req);
    const boards = db.prepare(`
      SELECT w.*, u.name as owner_name FROM whiteboards w JOIN users u ON u.id = w.owner_id ORDER BY w.updated_at DESC
    `).all();
    sendJson(res, 200, { whiteboards: boards });
    return true;
  }

  if (path === '/api/whiteboards' && method === 'POST') {
    const session = requireAuth(db, req);
    const body = await readJsonBody(req);
    const title = requireString(body.title, 'title', { min: 2, max: 140 });
    const id = newId('wb');
    db.prepare('INSERT INTO whiteboards (id, title, owner_id, elements_json) VALUES (?, ?, ?, ?)').run(
      id, title, session.user_id, '[]'
    );
    const whiteboard = db.prepare('SELECT * FROM whiteboards WHERE id = ?').get(id);
    sendJson(res, 201, { whiteboard });
    return true;
  }

  const wbMatch = path.match(/^\/api\/whiteboards\/([^/]+)$/);
  if (wbMatch && method === 'PUT') {
    requireAuth(db, req);
    const wbId = decodeURIComponent(wbMatch[1]);
    const existing = db.prepare('SELECT id FROM whiteboards WHERE id = ?').get(wbId);
    if (!existing) throw new HttpError(404, 'WHITEBOARD_NOT_FOUND', 'Whiteboard not found.');
    const body = await readJsonBody(req, 4 * 1024 * 1024);
    if (!Array.isArray(body.elements)) throw new HttpError(400, 'INVALID_ELEMENTS', 'elements must be an array.');
    db.prepare(`UPDATE whiteboards SET elements_json = ?, updated_at = datetime('now') WHERE id = ?`).run(
      JSON.stringify(body.elements), wbId
    );
    broadcastSuiteEvent?.(`whiteboard:${wbId}`, { type: 'whiteboard_sync', whiteboardId: wbId, elements: body.elements });
    sendJson(res, 200, { ok: true });
    return true;
  }

  // --- CLIPS & VIDEO MANAGEMENT ---
  if (path === '/api/videos/channels' && method === 'GET') {
    requireAuth(db, req);
    const channels = db.prepare(`
      SELECT vc.*, u.name as owner_name,
        (SELECT COUNT(*) FROM recordings r WHERE r.channel_id = vc.id AND r.status = 'ready') as recording_count,
        (SELECT COUNT(*) FROM clips c WHERE c.channel_id = vc.id) as clip_count
      FROM video_channels vc JOIN users u ON u.id = vc.owner_id
      ORDER BY vc.created_at DESC
    `).all();
    sendJson(res, 200, { channels });
    return true;
  }

  if (path === '/api/videos/channels' && method === 'POST') {
    const session = requireAuth(db, req);
    requireRole(session, ['instructor', 'admin']);
    const body = await readJsonBody(req);
    const name = requireString(body.name, 'name', { min: 2, max: 120 });
    const description = optionalString(body.description, 'description', 600);
    const category = optionalString(body.category, 'category', 60) || 'Lectures';
    const id = newId('chn');
    db.prepare('INSERT INTO video_channels (id, name, description, category, owner_id) VALUES (?, ?, ?, ?, ?)').run(
      id, name, description, category, session.user_id
    );
    const channel = db.prepare('SELECT * FROM video_channels WHERE id = ?').get(id);
    sendJson(res, 201, { channel });
    return true;
  }

  if (path === '/api/clips' && method === 'GET') {
    requireAuth(db, req);
    const clips = db.prepare(`
      SELECT c.*, u.name as creator_name, vc.name as channel_name
      FROM clips c
      JOIN users u ON u.id = c.created_by
      LEFT JOIN video_channels vc ON vc.id = c.channel_id
      ORDER BY c.created_at DESC
    `).all();
    sendJson(res, 200, { clips });
    return true;
  }

  if (path === '/api/clips' && method === 'POST') {
    const session = requireAuth(db, req);
    const title = requireString(url.searchParams.get('title') || 'Screen Clip', 'title', { min: 2, max: 140 });
    const description = optionalString(url.searchParams.get('description') || '', 'description', 500);
    const channelId = optionalString(url.searchParams.get('channelId') || '', 'channelId', 120) || null;
    const durationSeconds = requireInt(url.searchParams.get('duration') || '0', 'duration', 0, 3600);
    const mimeType = optionalString(req.headers['content-type'], 'content-type', 80) || 'video/webm';

    const buf = await readBodyBuffer(req, 30 * 1024 * 1024);
    if (buf.byteLength === 0) throw new HttpError(400, 'EMPTY_CLIP', 'Clip video payload cannot be empty.');
    const clipId = newId('clp');
    const storageKey = `clips/${clipId}.webm`;
    const sizeBytes = storage.writeObject(storageKey, buf);

    db.prepare(`
      INSERT INTO clips (id, title, description, created_by, channel_id, storage_key, mime_type, size_bytes, duration_seconds)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(clipId, title, description, session.user_id, channelId, storageKey, mimeType, sizeBytes, durationSeconds);

    const clip = db.prepare('SELECT * FROM clips WHERE id = ?').get(clipId);
    sendJson(res, 201, { clip });
    return true;
  }

  const clipStreamMatch = path.match(/^\/api\/clips\/([^/]+)\/stream$/);
  if (clipStreamMatch && method === 'GET') {
    requireAuth(db, req);
    const clipId = decodeURIComponent(clipStreamMatch[1]);
    const clip = db.prepare('SELECT * FROM clips WHERE id = ?').get(clipId) as Record<string, unknown> | undefined;
    if (!clip) throw new HttpError(404, 'CLIP_NOT_FOUND', 'Clip not found.');
    const size = storage.getSize(String(clip.storage_key));
    if (!size) throw new HttpError(404, 'FILE_NOT_FOUND', 'Clip binary missing.');
    res.writeHead(200, {
      'Content-Type': String(clip.mime_type || 'video/webm'),
      'Content-Length': String(size),
      'Cache-Control': 'private, no-store',
    });
    storage.createReadStream(String(clip.storage_key)).pipe(res);
    return true;
  }

  const clipDeleteMatch = path.match(/^\/api\/clips\/([^/]+)$/);
  if (clipDeleteMatch && method === 'DELETE') {
    const session = requireAuth(db, req);
    const clipId = decodeURIComponent(clipDeleteMatch[1]);
    const clip = db.prepare('SELECT * FROM clips WHERE id = ?').get(clipId) as Record<string, unknown> | undefined;
    if (!clip) throw new HttpError(404, 'CLIP_NOT_FOUND', 'Clip not found.');
    if (clip.created_by !== session.user_id && session.user.role !== 'admin') {
      throw new HttpError(403, 'FORBIDDEN', 'Only the creator or admin can delete this clip.');
    }
    storage.deleteObject(String(clip.storage_key));
    db.prepare('DELETE FROM clips WHERE id = ?').run(clipId);
    sendJson(res, 200, { ok: true });
    return true;
  }

  // --- ROOMS (SPACES) ---
  if (path === '/api/rooms' && method === 'GET') {
    requireAuth(db, req);
    const rooms = db.prepare(`
      SELECT r.*, m.room_code as meeting_code, m.status as meeting_status, u.name as manager_name
      FROM spaces_rooms r
      LEFT JOIN meetings m ON m.id = r.linked_meeting_id
      JOIN users u ON u.id = r.managed_by
      ORDER BY r.created_at DESC
    `).all();
    sendJson(res, 200, { rooms });
    return true;
  }

  if (path === '/api/rooms' && method === 'POST') {
    const session = requireAuth(db, req);
    requireRole(session, ['instructor', 'admin']);
    const body = await readJsonBody(req);
    const name = requireString(body.name, 'name', { min: 2, max: 120 });
    const location = optionalString(body.location, 'location', 160) || 'Virtual & Hybrid';
    const capacity = requireInt(body.capacity ?? 30, 'capacity', 1, 500);
    const equipment = Array.isArray(body.equipment) ? body.equipment.map((e) => String(e)) : ['Conference Camera', 'Room Mic'];
    const id = newId('spc');

    const created = withTransaction(db, () => {
      const mtgId = newId('mtg');
      const roomCode = generateRoomCode();
      db.prepare(`
        INSERT INTO meetings (id, room_code, title, description, host_id, status, waiting_room_enabled, allow_guests)
        VALUES (?, ?, ?, ?, ?, 'waiting', 0, 1)
      `).run(mtgId, roomCode, `${name} Dedicated Room`, `Persistent space for ${location}`, session.user_id);

      db.prepare(`
        INSERT INTO spaces_rooms (id, name, location, capacity, equipment_json, status, linked_meeting_id, managed_by)
        VALUES (?, ?, ?, ?, ?, 'available', ?, ?)
      `).run(id, name, location, capacity, JSON.stringify(equipment), mtgId, session.user_id);

      return db.prepare('SELECT * FROM spaces_rooms WHERE id = ?').get(id);
    });
    sendJson(res, 201, { room: created });
    return true;
  }

  // --- VISITOR MANAGEMENT ---
  if (path === '/api/visitors' && method === 'GET') {
    const session = requireAuth(db, req);
    const rows = session.user.role === 'admin'
      ? db.prepare(`
          SELECT v.*, u.name as host_name, r.name as space_name
          FROM visitor_passes v
          JOIN users u ON u.id = v.host_user_id
          LEFT JOIN spaces_rooms r ON r.id = v.space_room_id
          ORDER BY v.expected_at DESC
        `).all()
      : db.prepare(`
          SELECT v.*, u.name as host_name, r.name as space_name
          FROM visitor_passes v
          JOIN users u ON u.id = v.host_user_id
          LEFT JOIN spaces_rooms r ON r.id = v.space_room_id
          WHERE v.host_user_id = ? OR v.visitor_email = ?
          ORDER BY v.expected_at DESC
        `).all(session.user_id, session.user.email);
    sendJson(res, 200, { visitors: rows });
    return true;
  }

  if (path === '/api/visitors' && method === 'POST') {
    const session = requireAuth(db, req);
    requireRole(session, ['instructor', 'admin']);
    const body = await readJsonBody(req);
    const visitorName = requireString(body.visitorName, 'visitorName', { min: 2, max: 120 });
    const visitorEmail = requireEmail(body.visitorEmail, 'visitorEmail');
    const organization = optionalString(body.organization, 'organization', 140);
    const purpose = requireString(body.purpose, 'purpose', { min: 3, max: 300 });
    const spaceRoomId = optionalString(body.spaceRoomId, 'spaceRoomId', 120) || null;
    const expectedAt = body.expectedAt ? requireIsoDate(body.expectedAt, 'expectedAt') : new Date(Date.now() + 3600_000).toISOString();

    const id = newId('vis');
    const passCode = `VIS-${Math.floor(1000 + Math.random() * 9000)}`;
    db.prepare(`
      INSERT INTO visitor_passes (id, pass_code, visitor_name, visitor_email, organization, purpose, host_user_id, space_room_id, expected_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, passCode, visitorName, visitorEmail, organization, purpose, session.user_id, spaceRoomId, expectedAt);

    recordAuditEvent(db, {
      actorUserId: session.user_id,
      entityType: 'visitor_pass',
      entityId: id,
      eventType: 'visitor_pass_issued',
      details: { visitorName, passCode },
      ipAddress: getClientIp(req),
    });

    const pass = db.prepare('SELECT * FROM visitor_passes WHERE id = ?').get(id);
    sendJson(res, 201, { visitor: pass });
    return true;
  }

  const visActionMatch = path.match(/^\/api\/visitors\/([^/]+)\/status$/);
  if (visActionMatch && method === 'POST') {
    const session = requireAuth(db, req);
    requireRole(session, ['instructor', 'admin']);
    const passId = decodeURIComponent(visActionMatch[1]);
    const existing = db.prepare('SELECT * FROM visitor_passes WHERE id = ?').get(passId) as Record<string, unknown> | undefined;
    if (!existing) throw new HttpError(404, 'VISITOR_NOT_FOUND', 'Visitor pass not found.');
    if (existing.host_user_id !== session.user_id && session.user.role !== 'admin') {
      throw new HttpError(403, 'FORBIDDEN', 'Only the host or administrator can update this visitor pass.');
    }

    const body = await readJsonBody(req);
    const action = requireEnum(body.action, 'action', ['check_in', 'check_out', 'revoke'] as const);
    const nowIso = new Date().toISOString();

    if (action === 'check_in') {
      db.prepare(`UPDATE visitor_passes SET status = 'checked_in', checked_in_at = ? WHERE id = ?`).run(nowIso, passId);
    } else if (action === 'check_out') {
      db.prepare(`UPDATE visitor_passes SET status = 'checked_out', checked_out_at = ? WHERE id = ?`).run(nowIso, passId);
    } else {
      db.prepare(`UPDATE visitor_passes SET status = 'revoked' WHERE id = ?`).run(passId);
    }

    recordAuditEvent(db, {
      actorUserId: session.user_id,
      entityType: 'visitor_pass',
      entityId: passId,
      eventType: `visitor_${action}`,
      ipAddress: getClientIp(req),
    });

    const updated = db.prepare('SELECT * FROM visitor_passes WHERE id = ?').get(passId);
    sendJson(res, 200, { visitor: updated });
    return true;
  }

  return false;
}
