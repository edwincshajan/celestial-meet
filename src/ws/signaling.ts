import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { DatabaseSync } from 'node:sqlite';
import type { AppConfig } from '../config/env.ts';
import { verifyParticipantTicket } from '../routes/meetingsRoutes.ts';
import { recordAttendanceDeparture } from '../routes/attendanceRoutes.ts';
import { getAuthSession } from '../security/auth.ts';

interface WsClient {
  id: string;
  socket: Duplex;
  meetingId?: string;
  participantId?: string;
  displayName?: string;
  topics: Set<string>;
  buffer: Buffer;
}

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function sendWsText(socket: Duplex, obj: unknown): void {
  if (socket.destroyed || !socket.writable) return;
  const payload = Buffer.from(JSON.stringify(obj), 'utf8');
  socket.write(encodeWsFrame(0x1, payload));
}

function parseWsFrames(client: WsClient, onMessage: (text: string) => void, onClose: () => void): void {
  while (client.buffer.length >= 2) {
    const b0 = client.buffer[0];
    const b1 = client.buffer[1];
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let payloadLen = b1 & 0x7f;
    let offset = 2;

    if (payloadLen === 126) {
      if (client.buffer.length < offset + 2) return;
      payloadLen = client.buffer.readUInt16BE(offset);
      offset += 2;
    } else if (payloadLen === 127) {
      if (client.buffer.length < offset + 8) return;
      const bigLen = client.buffer.readBigUInt64BE(offset);
      if (bigLen > BigInt(2 * 1024 * 1024)) {
        client.socket.destroy();
        onClose();
        return;
      }
      payloadLen = Number(bigLen);
      offset += 8;
    }

    const maskLen = masked ? 4 : 0;
    if (client.buffer.length < offset + maskLen + payloadLen) return;

    const maskKey = masked ? client.buffer.subarray(offset, offset + 4) : null;
    offset += maskLen;
    const rawPayload = Buffer.from(client.buffer.subarray(offset, offset + payloadLen));
    client.buffer = client.buffer.subarray(offset + payloadLen);

    if (maskKey) {
      for (let i = 0; i < rawPayload.length; i++) {
        rawPayload[i] ^= maskKey[i % 4];
      }
    }

    if (opcode === 0x8) {
      try {
        client.socket.write(encodeWsFrame(0x8, Buffer.alloc(0)));
      } catch {
        // ignore
      }
      client.socket.end();
      onClose();
      return;
    }
    if (opcode === 0x9) {
      // Ping -> Pong
      client.socket.write(encodeWsFrame(0xA, rawPayload));
      continue;
    }
    if (opcode === 0x1 || opcode === 0x0) {
      onMessage(rawPayload.toString('utf8'));
    }
  }
}

export class SignalingHub {
  private clients = new Set<WsClient>();
  private db: DatabaseSync;
  private config: AppConfig;

  constructor(db: DatabaseSync, config: AppConfig) {
    this.db = db;
    this.config = config;
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const wsKey = req.headers['sec-websocket-key'];
    if (typeof wsKey !== 'string') {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    let meetingId: string | undefined;
    let participantId: string | undefined;
    let displayName: string | undefined;
    const topics = new Set<string>();

    if (url.pathname === '/ws/signaling') {
      meetingId = url.searchParams.get('meetingId') || undefined;
      const ticketStr = url.searchParams.get('ticket') || '';
      const ticket = verifyParticipantTicket(this.config.sessionSecret, ticketStr);
      if (!ticket || !meetingId || ticket.meetingId !== meetingId) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      const pRow = this.db.prepare('SELECT id, display_name, status FROM participants WHERE id = ? AND meeting_id = ?').get(ticket.participantId, meetingId) as { id: string; display_name: string; status: string } | undefined;
      if (!pRow || pRow.status === 'removed') {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      participantId = pRow.id;
      displayName = pRow.display_name;
    } else if (url.pathname === '/ws/suite') {
      const session = getAuthSession(this.db, req);
      if (!session) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      const topic = url.searchParams.get('topic');
      if (topic && (!topic.startsWith('user:') || topic === `user:${session.user_id}`)) {
        topics.add(topic);
      }
      displayName = session.user.name;
    } else {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    const accept = crypto.createHash('sha1').update(wsKey + WS_MAGIC).digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '\r\n',
      ].join('\r\n')
    );

    const client: WsClient = {
      id: crypto.randomUUID(),
      socket,
      meetingId,
      participantId,
      displayName,
      topics,
      buffer: head.length > 0 ? Buffer.from(head) : Buffer.alloc(0),
    };
    this.clients.add(client);

    if (meetingId && participantId) {
      const peers = [...this.clients]
        .filter((c) => c.meetingId === meetingId && c.id !== client.id && c.participantId)
        .map((c) => ({ participantId: c.participantId, displayName: c.displayName }));
      sendWsText(socket, { type: 'welcome', participantId, peers });
      this.broadcastToMeeting(meetingId, { type: 'peer_online', participantId, displayName }, client.id);
    }

    const cleanup = () => {
      if (!this.clients.has(client)) return;
      this.clients.delete(client);
      if (client.meetingId && client.participantId) {
        const stillConnected = [...this.clients].some(
          (c) => c.meetingId === client.meetingId && c.participantId === client.participantId
        );
        if (!stillConnected) {
          try { recordAttendanceDeparture(this.db, client.meetingId, client.participantId); } catch { /* ignore */ }
          this.broadcastToMeeting(client.meetingId, { type: 'peer_offline', participantId: client.participantId });
        }
      }
    };

    socket.on('data', (chunk: Buffer) => {
      client.buffer = Buffer.concat([client.buffer, chunk]);
      parseWsFrames(
        client,
        (text) => this.handleClientMessage(client, text),
        cleanup
      );
    });
    socket.on('close', cleanup);
    socket.on('error', cleanup);
  }

  private handleClientMessage(client: WsClient, text: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }

    if (msg.type === 'subscribe' && typeof msg.topic === 'string') {
      client.topics.add(msg.topic);
      return;
    }

    if (msg.type === 'chat_typing' && typeof msg.channelId === 'string') {
      this.broadcastToTopic(`chat:${msg.channelId}`, {
        type: 'chat_typing',
        channelId: msg.channelId,
        displayName: client.displayName || 'Someone',
        typing: Boolean(msg.typing),
      });
      return;
    }

    if (!client.meetingId || !client.participantId) return;

    const type = String(msg.type || '');
    if (type === 'offer' || type === 'answer' || type === 'ice_candidate') {
      const targetId = typeof msg.targetParticipantId === 'string' ? msg.targetParticipantId : null;
      this.db.prepare(`
        INSERT INTO signaling_messages (meeting_id, sender_participant_id, target_participant_id, type, payload_json)
        VALUES (?, ?, ?, ?, ?)
      `).run(client.meetingId, client.participantId, targetId, type, JSON.stringify(msg.payload ?? {}));

      for (const peer of this.clients) {
        if (peer.meetingId === client.meetingId && peer.participantId === targetId) {
          sendWsText(peer.socket, {
            type,
            fromParticipantId: client.participantId,
            fromDisplayName: client.displayName,
            payload: msg.payload,
          });
        }
      }
      return;
    }

    if (type === 'media_state') {
      const audioEnabled = msg.audioEnabled ? 1 : 0;
      const videoEnabled = msg.videoEnabled ? 1 : 0;
      const screenSharing = msg.screenSharing ? 1 : 0;
      this.db.prepare(`
        UPDATE participants SET audio_enabled = ?, video_enabled = ?, screen_sharing = ?
        WHERE id = ? AND meeting_id = ?
      `).run(audioEnabled, videoEnabled, screenSharing, client.participantId, client.meetingId);
      this.broadcastToMeeting(client.meetingId, {
        type: 'media_state',
        participantId: client.participantId,
        audioEnabled: Boolean(audioEnabled),
        videoEnabled: Boolean(videoEnabled),
        screenSharing: Boolean(screenSharing),
      });
      return;
    }

    if (type === 'meeting_chat' && typeof msg.body === 'string') {
      const trimmed = msg.body.trim().slice(0, 1500);
      if (!trimmed) return;
      this.broadcastToMeeting(client.meetingId, {
        type: 'meeting_chat',
        participantId: client.participantId,
        displayName: client.displayName,
        body: trimmed,
        sentAt: new Date().toISOString(),
      });
      return;
    }

    if (type === 'meeting_reaction') {
      const emoji = typeof msg.emoji === 'string' ? msg.emoji.trim().slice(0, 8) : '';
      const handRaised = typeof msg.handRaised === 'boolean' ? msg.handRaised : undefined;
      this.broadcastToMeeting(client.meetingId, {
        type: 'meeting_reaction',
        participantId: client.participantId,
        displayName: client.displayName,
        emoji,
        handRaised,
      });
      return;
    }

    if (type === 'whiteboard_sync' && Array.isArray(msg.elements)) {
      this.broadcastToMeeting(
        client.meetingId,
        {
          type: 'whiteboard_sync',
          fromParticipantId: client.participantId,
          elements: msg.elements,
        },
        client.id
      );
      return;
    }

    if (type === 'whiteboard_share') {
      this.broadcastToMeeting(
        client.meetingId,
        {
          type: 'whiteboard_share',
          active: Boolean(msg.active),
          fromParticipantId: client.participantId,
          presenterName: client.displayName,
        },
        client.id
      );
      return;
    }

    if (type === 'permission_request' && typeof msg.permission === 'string') {
      this.broadcastToMeeting(
        client.meetingId,
        {
          type: 'permission_request',
          fromParticipantId: client.participantId,
          fromDisplayName: client.displayName,
          permission: msg.permission,
        },
        client.id
      );
      return;
    }

    if (type === 'permission_response' || type === 'room_permissions') {
      const pRow = this.db.prepare('SELECT role FROM participants WHERE id = ? AND meeting_id = ?').get(client.participantId, client.meetingId) as { role?: string } | undefined;
      const mRow = this.db.prepare('SELECT host_id FROM meetings WHERE id = ?').get(client.meetingId) as { host_id?: string } | undefined;
      const pUser = this.db.prepare('SELECT user_id FROM participants WHERE id = ?').get(client.participantId) as { user_id?: string } | undefined;
      const isPrivileged = pRow?.role === 'host' || pRow?.role === 'cohost' || (mRow?.host_id && mRow.host_id === pUser?.user_id);
      if (!isPrivileged) return;

      if (type === 'permission_response' && typeof msg.targetParticipantId === 'string') {
        this.broadcastToMeeting(client.meetingId, {
          type: 'permission_response',
          targetParticipantId: msg.targetParticipantId,
          permission: String(msg.permission || ''),
          granted: Boolean(msg.granted),
          byDisplayName: client.displayName,
        });
      } else if (type === 'room_permissions') {
        this.broadcastToMeeting(client.meetingId, {
          type: 'room_permissions',
          allowParticipantShare: Boolean(msg.allowParticipantShare),
          allowParticipantRecord: Boolean(msg.allowParticipantRecord),
          allowParticipantWhiteboard: Boolean(msg.allowParticipantWhiteboard),
          byDisplayName: client.displayName,
        });
      }
    }
  }

  broadcastToMeeting(meetingId: string, payload: Record<string, unknown>, excludeClientId?: string): void {
    for (const client of this.clients) {
      if (client.meetingId === meetingId && client.id !== excludeClientId) {
        sendWsText(client.socket, payload);
      }
    }
  }

  broadcastToTopic(topic: string, payload: Record<string, unknown>): void {
    for (const client of this.clients) {
      if (client.topics.has(topic)) {
        sendWsText(client.socket, payload);
      }
    }
  }
}
