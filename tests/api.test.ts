import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCelestialServer } from '../src/server.ts';
import { closeDb } from '../src/db/client.ts';

let baseUrl = '';
let serverRef: ReturnType<typeof createCelestialServer>;
let tmpDir = '';

async function reqJson(
  urlPath: string,
  opts: { method?: string; cookie?: string; csrf?: string; json?: unknown; body?: Uint8Array; headers?: Record<string, string> } = {}
) {
  const headers: Record<string, string> = { ...(opts.headers || {}) };
  if (opts.cookie) headers['Cookie'] = opts.cookie;
  if (opts.csrf) headers['x-csrf-token'] = opts.csrf;
  if (opts.json !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.json !== undefined ? JSON.stringify(opts.json) : opts.body,
  });
  const setCookie = res.headers.get('set-cookie');
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  return { status: res.status, data, setCookie, headers: res.headers };
}

function extractSessionCookie(setCookieHeader: string | null): string {
  assert.ok(setCookieHeader, 'Expected Set-Cookie header');
  return setCookieHeader.split(';')[0];
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-test-'));
  serverRef = createCelestialServer({
    port: 0,
    host: '127.0.0.1',
    databasePath: path.join(tmpDir, 'test.sqlite'),
    privateStorageDir: path.join(tmpDir, 'private'),
    nodeEnv: 'test',
  });
  await new Promise<void>((resolve) => {
    serverRef.server.listen(0, '127.0.0.1', () => {
      const addr = serverRef.server.address();
      assert.ok(addr && typeof addr === 'object');
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  await new Promise<void>((resolve) => serverRef.server.close(() => resolve()));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Celestial Meet Full-Stack API & Security Flows', () => {
  it('serves the public landing page and health endpoint without auth', async () => {
    const landing = await reqJson('/');
    assert.equal(landing.status, 200);
    assert.ok(String(landing.data).includes('Celestial Meet'));

    const health = await reqJson('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.status, 'ok');

    const providers = await reqJson('/api/auth/providers');
    assert.equal(providers.status, 200);
    assert.equal(typeof providers.data.google.configured, 'boolean');
    assert.equal(typeof providers.data.apple.configured, 'boolean');
    assert.ok(Array.isArray(providers.data.google.missingEnvVars));
    assert.ok(Array.isArray(providers.data.apple.missingEnvVars));

    const googleStart = await reqJson('/api/auth/oauth/google/start');
    assert.equal(googleStart.status, 503);
    assert.equal(googleStart.data.error.code, 'OAUTH_NOT_CONFIGURED');

    const appleStart = await reqJson('/api/auth/oauth/apple/start');
    assert.equal(appleStart.status, 503);
    assert.equal(appleStart.data.error.code, 'OAUTH_NOT_CONFIGURED');
  });

  it('enforces auth, CSRF protection, and RBAC across roles', async () => {
    const unauth = await reqJson('/api/meetings');
    assert.equal(unauth.status, 401);

    const loginLearner = await reqJson('/api/auth/login', {
      method: 'POST',
      json: { email: 'learner@celestialmeet.edu', password: 'LearnerPass!2026' },
    });
    assert.equal(loginLearner.status, 200);
    const learnerCookie = extractSessionCookie(loginLearner.setCookie);
    const learnerCsrf = loginLearner.data.csrfToken;

    // Missing CSRF must fail
    const noCsrf = await reqJson('/api/calendar/events', {
      method: 'POST',
      cookie: learnerCookie,
      json: { title: 'Test', eventType: 'study_session', startTime: new Date().toISOString(), endTime: new Date(Date.now() + 3600_000).toISOString() },
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.data.error.code, 'CSRF_INVALID');

    // Learner cannot create a meeting room or access admin overview
    const forbiddenMtg = await reqJson('/api/meetings', {
      method: 'POST',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: { title: 'Unauthorized Room' },
    });
    assert.equal(forbiddenMtg.status, 403);

    const forbiddenAdmin = await reqJson('/api/admin/overview', { cookie: learnerCookie });
    assert.equal(forbiddenAdmin.status, 403);
  });

  it('creates meetings, hashes invite tokens, allows guest join, revokes invites, and uploads/streams private recordings', async () => {
    const loginInst = await reqJson('/api/auth/login', {
      method: 'POST',
      json: { email: 'instructor@celestialmeet.edu', password: 'InstructorPass!2026' },
    });
    assert.equal(loginInst.status, 200);
    const instCookie = extractSessionCookie(loginInst.setCookie);
    const instCsrf = loginInst.data.csrfToken;

    const createdMtg = await reqJson('/api/meetings', {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: { title: 'E2E WebRTC Seminar', waitingRoomEnabled: false, allowGuests: true, startImmediately: true },
    });
    assert.equal(createdMtg.status, 201);
    const meetingId = createdMtg.data.meeting.id;
    const rawToken = createdMtg.data.inviteToken;
    const meetingPasscode = createdMtg.data.meeting.passcode;
    assert.ok(rawToken && rawToken.length >= 32);
    assert.ok(meetingPasscode && /^\d{6}$/.test(meetingPasscode));

    // Ensure plaintext token is NOT stored in DB
    const storedRow = serverRef.db.prepare('SELECT token_hash FROM invite_tokens WHERE meeting_id = ?').get(meetingId) as { token_hash: string };
    assert.notEqual(storedRow.token_hash, rawToken);
    assert.equal(storedRow.token_hash.length, 64);

    // Guest join without required Zoom passcode is rejected with 403 PASSCODE_REQUIRED
    const blockedGuest = await reqJson('/api/meetings/join-by-invite', {
      method: 'POST',
      json: { token: rawToken, displayName: 'Guest Tester' },
    });
    assert.equal(blockedGuest.status, 403);
    assert.equal(blockedGuest.data.error.code, 'PASSCODE_REQUIRED');

    // Guest joins by invite token + passcode without login
    const guestJoin = await reqJson('/api/meetings/join-by-invite', {
      method: 'POST',
      json: { token: rawToken, passcode: meetingPasscode, displayName: 'Guest Tester' },
    });
    assert.equal(guestJoin.status, 200);
    assert.equal(guestJoin.data.meetingId, meetingId);
    assert.ok(guestJoin.data.ticket);

    // Revoke invite token and verify subsequent guest join fails
    const invRow = serverRef.db.prepare('SELECT id FROM invite_tokens WHERE meeting_id = ?').get(meetingId) as { id: string };
    const revoked = await reqJson(`/api/invites/${invRow.id}/revoke`, {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: {},
    });
    assert.equal(revoked.status, 200);

    const afterRevoke = await reqJson('/api/meetings/join-by-invite', {
      method: 'POST',
      json: { token: rawToken, displayName: 'Blocked Guest' },
    });
    assert.equal(afterRevoke.status, 410);

    // Meeting whiteboard persistence via participant ticket & reload
    const saveWb = await reqJson(`/api/meetings/${meetingId}/whiteboard`, {
      method: 'PUT',
      headers: { 'x-participant-ticket': guestJoin.data.ticket },
      json: { elements: [{ id: 'w1', type: 'rect', x: 20, y: 20, w: 100, h: 60, color: '#155EEF' }] },
    });
    assert.equal(saveWb.status, 200);
    const mtgDetailWithWb = await reqJson(`/api/meetings/${meetingId}`, { cookie: instCookie });
    assert.equal(mtgDetailWithWb.status, 200);
    assert.ok(String(mtgDetailWithWb.data.whiteboard.elements_json).includes('#155EEF'));

    // Case-insensitive room code lookup resolves cleanly
    const mtgByCode = await reqJson('/api/meetings/cs30-live', { cookie: instCookie });
    assert.equal(mtgByCode.status, 200);
    assert.equal(mtgByCode.data.meeting.room_code, 'CS30-LIVE');

    // Chunked recording upload + authorized stream + unauthorized block
    const initRec = await reqJson('/api/recordings/init', {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: { meetingId, title: 'Test Seminar Clip', totalChunks: 2, mimeType: 'video/webm' },
    });
    assert.equal(initRec.status, 201);
    const recId = initRec.data.recordingId;

    await reqJson(`/api/recordings/${recId}/chunk?index=0`, {
      method: 'PUT',
      cookie: instCookie,
      csrf: instCsrf,
      body: Buffer.from('CHUNK_ZERO_DATA_'),
    });
    await reqJson(`/api/recordings/${recId}/chunk?index=1`, {
      method: 'PUT',
      cookie: instCookie,
      csrf: instCsrf,
      body: Buffer.from('CHUNK_ONE_DATA'),
    });
    const compRec = await reqJson(`/api/recordings/${recId}/complete`, {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: { totalChunks: 2, durationSeconds: 12 },
    });
    assert.equal(compRec.status, 200);
    assert.equal(compRec.data.recording.status, 'ready');

    // Unauthenticated stream blocked
    const unauthStream = await reqJson(`/api/recordings/${recId}/stream`);
    assert.equal(unauthStream.status, 401);

    // Authorized stream succeeds
    const authStream = await reqJson(`/api/recordings/${recId}/stream`, { cookie: instCookie });
    assert.equal(authStream.status, 200);
    assert.equal(authStream.data, 'CHUNK_ZERO_DATA_CHUNK_ONE_DATA');
  });

  it('enforces single-attempt exams, server grading, audit events, and manual instructor grading', async () => {
    const loginInst = await reqJson('/api/auth/login', {
      method: 'POST',
      json: { email: 'instructor@celestialmeet.edu', password: 'InstructorPass!2026' },
    });
    const instCookie = extractSessionCookie(loginInst.setCookie);
    const instCsrf = loginInst.data.csrfToken;

    const createExam = await reqJson('/api/exams', {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: {
        title: 'Unit Test Exam',
        durationMinutes: 30,
        maxAttempts: 1,
        questions: [
          { type: 'multiple_choice', prompt: '2 + 2 = ?', options: ['3', '4', '5'], correctAnswer: 1, points: 5 },
          { type: 'short_answer', prompt: 'Define ACID.', points: 5 },
        ],
      },
    });
    assert.equal(createExam.status, 201);
    const examId = createExam.data.exam.id;

    // Learner signs in and takes exam
    const loginLearner = await reqJson('/api/auth/login', {
      method: 'POST',
      json: { email: 'learner@celestialmeet.edu', password: 'LearnerPass!2026' },
    });
    const learnerCookie = extractSessionCookie(loginLearner.setCookie);
    const learnerCsrf = loginLearner.data.csrfToken;

    // Exam detail for learner must NOT leak correct_answer
    const examDetailLearner = await reqJson(`/api/exams/${examId}`, { cookie: learnerCookie });
    assert.equal(examDetailLearner.status, 200);
    assert.equal(examDetailLearner.data.questions[0].correct_answer, undefined);

    const startAtt = await reqJson(`/api/exams/${examId}/attempts`, {
      method: 'POST',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: {},
    });
    assert.equal(startAtt.status, 201);
    const attemptId = startAtt.data.attempt.id;
    const qs = startAtt.data.questions;

    // Autosave answers
    const saveAns = await reqJson(`/api/attempts/${attemptId}/answers`, {
      method: 'PUT',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: {
        answers: [
          { questionId: qs[0].id, response: 1 },
          { questionId: qs[1].id, response: 'Atomicity, Consistency, Isolation, Durability.' },
        ],
      },
    });
    assert.equal(saveAns.status, 200);

    // Record focus event
    const focusEv = await reqJson(`/api/attempts/${attemptId}/events`, {
      method: 'POST',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: { eventType: 'focus_lost' },
    });
    assert.equal(focusEv.status, 201);

    // Submit attempt
    const sub = await reqJson(`/api/attempts/${attemptId}/submit`, {
      method: 'POST',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: {},
    });
    assert.equal(sub.status, 200);
    assert.equal(sub.data.attempt.objective_score, 5);
    assert.equal(sub.data.attempt.status, 'submitted');

    // Second attempt must be rejected because maxAttempts === 1
    const dupAtt = await reqJson(`/api/exams/${examId}/attempts`, {
      method: 'POST',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: {},
    });
    assert.equal(dupAtt.status, 409);
    assert.equal(dupAtt.data.error.code, 'MAX_ATTEMPTS_REACHED');

    // Instructor grades short answer
    const graded = await reqJson(`/api/attempts/${attemptId}/grade`, {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: {
        grades: [{ questionId: qs[1].id, pointsAwarded: 5, feedback: 'Accurate and concise.' }],
        identityStatus: 'verified',
      },
    });
    assert.equal(graded.status, 200);
    assert.equal(graded.data.attempt.total_score, 10);
    assert.equal(graded.data.attempt.status, 'graded');
  });

  it('supports calendar recurrence, library bookmarks/private files, and transactional scheduler bookings', async () => {
    const loginLearner = await reqJson('/api/auth/login', {
      method: 'POST',
      json: { email: 'learner@celestialmeet.edu', password: 'LearnerPass!2026' },
    });
    const learnerCookie = extractSessionCookie(loginLearner.setCookie);
    const learnerCsrf = loginLearner.data.csrfToken;

    const calCreate = await reqJson('/api/calendar/events', {
      method: 'POST',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: {
        title: 'Weekly Study Group',
        eventType: 'study_session',
        startTime: new Date(Date.now() + 3600_000).toISOString(),
        endTime: new Date(Date.now() + 7200_000).toISOString(),
        recurrence: 'weekly',
        recurrenceCount: 3,
      },
    });
    assert.equal(calCreate.status, 201);

    const calList = await reqJson('/api/calendar/events', { cookie: learnerCookie });
    assert.ok(calList.data.occurrences.some((o: { title: string; occurrence_index: number }) => o.title === 'Weekly Study Group' && o.occurrence_index === 2));

    // Library bookmark & progress
    const bmk = await reqJson('/api/library/lib_exam_integrity/bookmark', {
      method: 'POST',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: {},
    });
    assert.equal(bmk.status, 200);
    assert.equal(bmk.data.bookmarked, true);

    const prog = await reqJson('/api/library/lib_exam_integrity/progress', {
      method: 'PUT',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: { progressPercent: 80, lastNote: 'Finished reading policy' },
    });
    assert.equal(prog.status, 200);
    assert.equal(prog.data.progressPercent, 80);

    // Protected Digital Notes samples & server-side download block
    const protectedNotes = await reqJson('/api/library?category=protected_notes', { cookie: learnerCookie });
    assert.equal(protectedNotes.status, 200);
    assert.ok(protectedNotes.data.resources.length >= 5);
    assert.ok(protectedNotes.data.resources.every((r: { allow_download: number; prevent_screenshot_deterrent: number }) => r.allow_download === 0 && r.prevent_screenshot_deterrent === 1));

    // Instructor uploads a view-only file and learner download is blocked with 403
    const loginInst = await reqJson('/api/auth/login', {
      method: 'POST',
      json: { email: 'instructor@celestialmeet.edu', password: 'InstructorPass!2026' },
    });
    const instCookie = extractSessionCookie(loginInst.setCookie);
    const instCsrf = loginInst.data.csrfToken;
    const noDlUpload = await reqJson('/api/library', {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: {
        title: 'View-Only Note With Attachment',
        category: 'material',
        contentMarkdown: '# Secret Note',
        allowDownload: false,
        preventScreenshotDeterrent: true,
        fileBase64: Buffer.from('Protected file bytes').toString('base64'),
        fileName: 'notes.txt',
        mimeType: 'text/plain',
      },
    });
    assert.equal(noDlUpload.status, 201);
    const dlAttempt = await reqJson(`/api/library/${noDlUpload.data.resource.id}/file`, { cookie: learnerCookie });
    assert.equal(dlAttempt.status, 403);
    assert.equal(dlAttempt.data.error.code, 'DOWNLOAD_DISABLED');

    const detEvent = await reqJson(`/api/library/${noDlUpload.data.resource.id}/deterrent-event`, {
      method: 'POST',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: { trigger: 'printscreen_key' },
    });
    assert.equal(detEvent.status, 201);

    // Transactional Scheduler booking
    const slotTime = new Date(Date.now() + 48 * 3600_000).toISOString();
    const booked = await reqJson('/api/scheduler/profiles/sch_dr_chen/book', {
      method: 'POST',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: { slotStart: slotTime, notes: 'Thesis review' },
    });
    assert.equal(booked.status, 201);
    assert.ok(booked.data.booking.meeting_id);
    assert.ok(booked.data.booking.calendar_event_id);
  });

  it('tracks live meeting attendance, supports roster sync, manual roll call, learner self check-in, and CSV export', async () => {
    const loginInst = await reqJson('/api/auth/login', {
      method: 'POST',
      json: { email: 'instructor@celestialmeet.edu', password: 'InstructorPass!2026' },
    });
    const instCookie = extractSessionCookie(loginInst.setCookie);
    const instCsrf = loginInst.data.csrfToken;

    const loginLearner = await reqJson('/api/auth/login', {
      method: 'POST',
      json: { email: 'learner@celestialmeet.edu', password: 'LearnerPass!2026' },
    });
    const learnerCookie = extractSessionCookie(loginLearner.setCookie);
    const learnerCsrf = loginLearner.data.csrfToken;

    // Learner cannot mark others or export CSV
    const forbiddenMark = await reqJson('/api/attendance/mark', {
      method: 'POST',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: { meetingId: 'mtg_cs301_live', attendeeName: 'Other Student', status: 'present' },
    });
    assert.equal(forbiddenMark.status, 403);

    const forbiddenExport = await reqJson('/api/attendance/export?meetingId=mtg_cs301_live', { cookie: learnerCookie });
    assert.equal(forbiddenExport.status, 403);

    // Roster sync marks absent learners, then learner self check-in promotes status to present
    const syncedOffice = await reqJson('/api/attendance/sync-roster', {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: { meetingId: 'mtg_office_hours' },
    });
    assert.equal(syncedOffice.status, 200);
    const absentBefore = syncedOffice.data.records.find((r: { attendee_email: string }) => r.attendee_email === 'learner@celestialmeet.edu');
    assert.equal(absentBefore?.status, 'absent');

    const promotedCheckin = await reqJson('/api/attendance/checkin', {
      method: 'POST',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: { meetingId: 'mtg_office_hours' },
    });
    assert.equal(promotedCheckin.status, 200);
    assert.equal(promotedCheckin.data.record.status, 'present');

    // Learner self check-in on live meeting succeeds
    const selfCheckin = await reqJson('/api/attendance/checkin', {
      method: 'POST',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: { meetingId: 'mtg_cs301_live' },
    });
    assert.equal(selfCheckin.status, 200);
    assert.equal(selfCheckin.data.record.meeting_id, 'mtg_cs301_live');

    const learnerView = await reqJson('/api/attendance', { cookie: learnerCookie });
    assert.equal(learnerView.status, 200);
    assert.equal(learnerView.data.mode, 'learner');
    assert.ok(learnerView.data.records.length >= 1);

    // Instructor syncs roster, marks formula-prefixed entry safely, and exports CSV
    const synced = await reqJson('/api/attendance/sync-roster', {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: { meetingId: 'mtg_cs301_live' },
    });
    assert.equal(synced.status, 200);
    assert.ok(Array.isArray(synced.data.records));

    const marked = await reqJson('/api/attendance/mark', {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: {
        meetingId: 'mtg_cs301_live',
        attendeeName: 'Jordan Lee',
        attendeeEmail: 'jordan.lee@celestialmeet.edu',
        status: 'excused',
        notes: '=HYPERLINK("http://evil")',
      },
    });
    assert.equal(marked.status, 200);
    assert.equal(marked.data.record.status, 'excused');

    const csvRes = await reqJson('/api/attendance/export?meetingId=mtg_cs301_live', { cookie: instCookie });
    assert.equal(csvRes.status, 200);
    assert.match(String(csvRes.data), /Jordan Lee/);
    assert.match(String(csvRes.data), /'=HYPERLINK/);
  });

  it('supports WhatsApp-style direct chats, replies, reactions, and message deletion RBAC', async () => {
    const loginLearner = await reqJson('/api/auth/login', {
      method: 'POST',
      json: { email: 'learner@celestialmeet.edu', password: 'LearnerPass!2026' },
    });
    const learnerCookie = extractSessionCookie(loginLearner.setCookie);
    const learnerCsrf = loginLearner.data.csrfToken;

    const loginInst = await reqJson('/api/auth/login', {
      method: 'POST',
      json: { email: 'instructor@celestialmeet.edu', password: 'InstructorPass!2026' },
    });
    const instCookie = extractSessionCookie(loginInst.setCookie);
    const instCsrf = loginInst.data.csrfToken;

    const listRes = await reqJson('/api/chat/channels', { cookie: learnerCookie });
    assert.equal(listRes.status, 200);
    assert.ok(Array.isArray(listRes.data.contacts));
    assert.ok(listRes.data.contacts.some((c: { id: string }) => c.id === 'usr_instructor_demo'));

    // Learner starts direct chat with instructor
    const dmRes = await reqJson('/api/chat/direct', {
      method: 'POST',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: { targetUserId: 'usr_instructor_demo' },
    });
    assert.equal(dmRes.status, 200);
    const dmChannelId = dmRes.data.channel.id;

    // Instructor sends parent message, learner replies and reacts
    const msg1 = await reqJson(`/api/chat/channels/${dmChannelId}/messages`, {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: { body: 'Office hours start in 5 mins!' },
    });
    assert.equal(msg1.status, 201);

    const msg2 = await reqJson(`/api/chat/channels/${dmChannelId}/messages`, {
      method: 'POST',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: { body: 'Thanks, joining now!', replyToId: msg1.data.message.id },
    });
    assert.equal(msg2.status, 201);
    const preview = JSON.parse(msg2.data.message.reply_preview_json);
    assert.equal(preview.senderName, 'Dr. Marcus Chen');

    const react = await reqJson(`/api/chat/messages/${msg1.data.message.id}/react`, {
      method: 'POST',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: { emoji: '👍' },
    });
    assert.equal(react.status, 200);
    assert.match(react.data.reactionsJson, /usr_learner_demo/);

    // Learner cannot delete instructor's message, but can delete own reply
    const forbiddenDel = await reqJson(`/api/chat/messages/${msg1.data.message.id}`, {
      method: 'DELETE',
      cookie: learnerCookie,
      csrf: learnerCsrf,
    });
    assert.equal(forbiddenDel.status, 403);

    const ownDel = await reqJson(`/api/chat/messages/${msg2.data.message.id}`, {
      method: 'DELETE',
      cookie: learnerCookie,
      csrf: learnerCsrf,
    });
    assert.equal(ownDel.status, 200);
  });

  it('sends mail to any typed email address and saves contacts for autocomplete', async () => {
    const loginInst = await reqJson('/api/auth/login', {
      method: 'POST',
      json: { email: 'instructor@celestialmeet.edu', password: 'InstructorPass!2026' },
    });
    const instCookie = extractSessionCookie(loginInst.setCookie);
    const instCsrf = loginInst.data.csrfToken;

    const sendExternal = await reqJson('/api/mail', {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: {
        recipientEmail: 'Dr. Guest <guest.speaker@stanford.edu>',
        subject: 'Guest Lecture Invitation',
        body: 'Welcome to join CS 301 this Friday.',
      },
    });
    assert.equal(sendExternal.status, 201);
    assert.equal(sendExternal.data.deliveryMode, 'external_saved');

    const sentRes = await reqJson('/api/mail?box=sent', { cookie: instCookie });
    assert.equal(sentRes.status, 200);
    const extMsg = sentRes.data.messages.find((m: { other_email: string }) => m.other_email === 'guest.speaker@stanford.edu');
    assert.ok(extMsg);
    assert.equal(extMsg.other_name, 'Dr. Guest');
    assert.ok(sentRes.data.contacts.some((c: { email: string; source: string }) => c.email === 'guest.speaker@stanford.edu' && c.source === 'saved'));

    const contactsRes = await reqJson('/api/mail/contacts?q=stanford', { cookie: instCookie });
    assert.equal(contactsRes.status, 200);
    assert.equal(contactsRes.data.contacts.length, 1);
    assert.equal(contactsRes.data.contacts[0].email, 'guest.speaker@stanford.edu');
  });

  it('supports WhatsApp/Telegram-style chat audio, video, and file attachments', async () => {
    const loginInst = await reqJson('/api/auth/login', {
      method: 'POST',
      json: { email: 'instructor@celestialmeet.edu', password: 'InstructorPass!2026' },
    });
    const instCookie = extractSessionCookie(loginInst.setCookie);
    const instCsrf = loginInst.data.csrfToken;

    const audioPayload = Buffer.from('FAKE_WEBM_AUDIO_BYTES_123456');
    const upRes = await fetch(
      `${baseUrl}/api/chat/channels/ch_cs301/attachments?kind=audio&fileName=voice_test.webm&caption=Audio%20test`,
      {
        method: 'POST',
        headers: {
          Cookie: instCookie,
          'x-csrf-token': instCsrf,
          'Content-Type': 'audio/webm',
        },
        body: audioPayload,
      }
    );
    assert.equal(upRes.status, 201);
    const uploaded = await upRes.json();
    assert.equal(uploaded.message.attachment_kind, 'audio');
    assert.equal(uploaded.message.attachment_name, 'voice_test.webm');

    const streamRes = await fetch(`${baseUrl}/api/chat/attachments/${uploaded.message.id}`, {
      headers: { Cookie: instCookie, Range: 'bytes=0-9' },
    });
    assert.equal(streamRes.status, 206);
    const chunk = Buffer.from(await streamRes.arrayBuffer());
    assert.equal(chunk.toString(), 'FAKE_WEBM_');

    const delRes = await reqJson(`/api/chat/messages/${uploaded.message.id}`, {
      method: 'DELETE',
      cookie: instCookie,
      csrf: instCsrf,
    });
    assert.equal(delRes.status, 200);
  });

  it('updates and deletes user profile image avatar via API', async () => {
    const loginInst = await reqJson('/api/auth/login', {
      method: 'POST',
      json: { email: 'instructor@celestialmeet.edu', password: 'InstructorPass!2026' },
    });
    const instCookie = extractSessionCookie(loginInst.setCookie);
    const instCsrf = loginInst.data.csrfToken;
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

    const up = await reqJson('/api/auth/avatar', {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: { mime: 'image/png', dataBase64: pngBase64 },
    });
    assert.equal(up.status, 200);
    assert.ok(String(up.data.user.avatar_url).startsWith('/api/auth/avatar/'));

    const meRes = await reqJson('/api/auth/me', { cookie: instCookie });
    assert.equal(meRes.status, 200);
    assert.equal(meRes.data.user.avatar_url, up.data.user.avatar_url);

    const imgRes = await fetch(`${baseUrl}${up.data.user.avatar_url}`);
    assert.equal(imgRes.status, 200);
    assert.equal(imgRes.headers.get('content-type'), 'image/png');
    const bytes = Buffer.from(await imgRes.arrayBuffer());
    assert.equal(bytes.toString('base64'), pngBase64);

    const rem = await reqJson('/api/auth/avatar', {
      method: 'DELETE',
      cookie: instCookie,
      csrf: instCsrf,
    });
    assert.equal(rem.status, 200);
    assert.equal(rem.data.user.avatar_url, '');
  });

  it('allows learners to list/stream ready recordings, restricts exam attendance to learners, and supports batch sheet import', async () => {
    const loginInst = await reqJson('/api/auth/login', {
      method: 'POST',
      json: { email: 'instructor@celestialmeet.edu', password: 'InstructorPass!2026' },
    });
    const instCookie = extractSessionCookie(loginInst.setCookie);
    const instCsrf = loginInst.data.csrfToken;

    const loginLearner = await reqJson('/api/auth/login', {
      method: 'POST',
      json: { email: 'learner@celestialmeet.edu', password: 'LearnerPass!2026' },
    });
    const learnerCookie = extractSessionCookie(loginLearner.setCookie);
    const learnerCsrf = loginLearner.data.csrfToken;

    // Learner sees & streams ready recordings uploaded by instructors
    const recList = await reqJson('/api/recordings', { cookie: learnerCookie });
    assert.equal(recList.status, 200);
    assert.ok(Array.isArray(recList.data.recordings) && recList.data.recordings.length >= 1);
    const readyRec = recList.data.recordings.find((r) => r.status === 'ready');
    assert.ok(readyRec);
    const learnerStream = await reqJson(`/api/recordings/${readyRec.id}/stream`, { cookie: learnerCookie });
    assert.equal(learnerStream.status, 200);

    // Create exam shell & batch import questions (Google-Sheet / PDF workflow)
    const createEx = await reqJson('/api/exams', {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: {
        title: 'Sheet Imported Quiz',
        durationMinutes: 20,
        maxAttempts: 1,
        questions: [],
      },
    });
    assert.equal(createEx.status, 201);
    const examId = createEx.data.exam.id;

    const batchRes = await reqJson(`/api/exams/${examId}/questions/batch`, {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: {
        questions: [
          { type: 'multiple_choice', prompt: 'HTTP 403 means?', options: ['OK', 'Forbidden', 'Not Found', 'Timeout'], correctAnswer: 1, points: 5 },
          { type: 'multiple_choice', prompt: 'Default port for HTTPS?', options: ['80', '22', '443', '8080'], correctAnswer: 2, points: 5 },
        ],
      },
    });
    assert.equal(batchRes.status, 201);
    assert.equal(batchRes.data.added, 2);

    // Instructor must be blocked from attending an exam (students-only enforcement)
    const instAtt = await reqJson(`/api/exams/${examId}/attempts`, {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: {},
    });
    assert.equal(instAtt.status, 403);
    assert.equal(instAtt.data.error.code, 'LEARNERS_ONLY');

    // Learner attends & gets instant published score on submit
    const learnerAtt = await reqJson(`/api/exams/${examId}/attempts`, {
      method: 'POST',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: {},
    });
    assert.equal(learnerAtt.status, 201);
    const attId = learnerAtt.data.attempt.id;
    const qs = learnerAtt.data.questions;
    const saveAns = await reqJson(`/api/attempts/${attId}/answers`, {
      method: 'PUT',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: {
        answers: [
          { questionId: qs[0].id, response: 1 },
          { questionId: qs[1].id, response: 2 },
        ],
      },
    });
    assert.equal(saveAns.status, 200);

    const subRes = await reqJson(`/api/attempts/${attId}/submit`, {
      method: 'POST',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: {},
    });
    assert.equal(subRes.status, 200);
    assert.equal(subRes.data.attempt.status, 'graded');
    assert.equal(subRes.data.attempt.objective_score, 10);
    assert.equal(subRes.data.attempt.total_score, 10);
    assert.equal(subRes.data.attempt.max_score, 10);

    // Instant published breakdown is immediately visible to the learner on GET /api/attempts/:id
    const detailRes = await reqJson(`/api/attempts/${attId}`, { cookie: learnerCookie });
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.data.items.length, 2);
    assert.equal(detailRes.data.items[0].isCorrect, 1);
    assert.equal(detailRes.data.items[1].isCorrect, 1);
  });

  it('serves /admin-login and persists admin login toggle settings via /api/auth/providers and /api/admin/settings', async () => {
    const pageRes = await fetch(`${baseUrl}/admin-login`);
    assert.equal(pageRes.status, 200);

    const provDefault = await reqJson('/api/auth/providers');
    assert.equal(provDefault.status, 200);
    assert.equal(provDefault.data.adminLoginConfig.showLoginToggle, true);
    assert.equal(provDefault.data.adminLoginConfig.showEasyRoleLogins, true);

    const loginAdmin = await reqJson('/api/auth/login', {
      method: 'POST',
      json: { email: 'admin@celestialmeet.edu', password: 'AdminPass!2026' },
    });
    assert.equal(loginAdmin.status, 200);
    const adminCookie = extractSessionCookie(loginAdmin.setCookie);
    const adminCsrf = loginAdmin.data.csrfToken;

    const upd = await reqJson('/api/admin/settings', {
      method: 'PUT',
      cookie: adminCookie,
      csrf: adminCsrf,
      json: {
        securityPolicy: {
          allowPublicSignup: true,
          requireRecordingConsent: true,
          examDefaultDeterrentNotice: true,
          showAdminLoginToggle: false,
          showAdminEasyRoles: true,
        },
      },
    });
    assert.equal(upd.status, 200);

    const provAfter = await reqJson('/api/auth/providers');
    assert.equal(provAfter.status, 200);
    assert.equal(provAfter.data.adminLoginConfig.showLoginToggle, false);
    assert.equal(provAfter.data.adminLoginConfig.showEasyRoleLogins, true);

    // Admin-only /api/admin/switch-user switches into learner safely; learner cannot call it (403)
    const swRes = await reqJson('/api/admin/switch-user', {
      method: 'POST',
      cookie: adminCookie,
      csrf: adminCsrf,
      json: { email: 'learner@celestialmeet.edu' },
    });
    assert.equal(swRes.status, 200);
    assert.equal(swRes.data.user.role, 'learner');
    const switchedCookie = extractSessionCookie(swRes.setCookie);
    const switchedCsrf = swRes.data.csrfToken;

    const blockedSw = await reqJson('/api/admin/switch-user', {
      method: 'POST',
      cookie: switchedCookie,
      csrf: switchedCsrf,
      json: { email: 'admin@celestialmeet.edu' },
    });
    assert.equal(blockedSw.status, 403);
  });

  it('supports Zoom parity room lock, host participant bulk controls, instant calling, ring, and DM peer_user_id', async () => {
    const loginInst = await reqJson('/api/auth/login', {
      method: 'POST',
      json: { email: 'instructor@celestialmeet.edu', password: 'InstructorPass!2026' },
    });
    assert.equal(loginInst.status, 200);
    const instCookie = extractSessionCookie(loginInst.setCookie);
    const instCsrf = loginInst.data.csrfToken;

    const loginLearner = await reqJson('/api/auth/login', {
      method: 'POST',
      json: { email: 'learner@celestialmeet.edu', password: 'LearnerPass!2026' },
    });
    assert.equal(loginLearner.status, 200);
    const learnerCookie = extractSessionCookie(loginLearner.setCookie);
    const learnerCsrf = loginLearner.data.csrfToken;
    const learnerId = loginLearner.data.user.id;

    // 1. Create meeting with waitingRoomEnabled + passcode, then lock it
    const mtgRes = await reqJson('/api/meetings', {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: {
        title: 'Zoom Parity Lecture',
        passcode: '654321',
        waitingRoomEnabled: true,
        allowGuests: true,
        startImmediately: true,
        createInviteLink: true,
      },
    });
    assert.equal(mtgRes.status, 201);
    const mtgId = mtgRes.data.meeting.id;
    const invToken = mtgRes.data.inviteToken;

    const lockRes = await reqJson(`/api/meetings/${mtgId}/settings`, {
      method: 'PATCH',
      cookie: instCookie,
      csrf: instCsrf,
      json: { isLocked: true },
    });
    assert.equal(lockRes.status, 200);
    assert.equal(lockRes.data.meeting.is_locked, 1);

    const lockedJoin = await reqJson(`/api/meetings/${mtgId}/join`, {
      method: 'POST',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: { passcode: '654321' },
    });
    assert.equal(lockedJoin.status, 403);
    assert.equal(lockedJoin.data.error.code, 'MEETING_LOCKED');

    const lockedInviteJoin = await reqJson('/api/meetings/join-by-invite', {
      method: 'POST',
      json: { token: invToken, displayName: 'Locked Guest', passcode: '654321' },
    });
    assert.equal(lockedInviteJoin.status, 403);
    assert.equal(lockedInviteJoin.data.error.code, 'MEETING_LOCKED');

    // Unlock allows learner join into waiting room
    const unlockRes = await reqJson(`/api/meetings/${mtgId}/settings`, {
      method: 'PATCH',
      cookie: instCookie,
      csrf: instCsrf,
      json: { isLocked: false },
    });
    assert.equal(unlockRes.status, 200);
    assert.equal(unlockRes.data.meeting.is_locked, 0);

    const unlockedJoin = await reqJson(`/api/meetings/${mtgId}/join`, {
      method: 'POST',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: { passcode: '654321' },
    });
    assert.equal(unlockedJoin.status, 200);
    assert.equal(unlockedJoin.data.status, 'waiting');
    const learnerPartId = unlockedJoin.data.participantId;

    // 2. Bulk Admit All, Mute All, Ask Unmute, Lower All Hands
    const admitAll = await reqJson(`/api/meetings/${mtgId}/participants/__all__/action`, {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: { action: 'admit_all' },
    });
    assert.equal(admitAll.status, 200);

    const muteAll = await reqJson(`/api/meetings/${mtgId}/participants/__all__/action`, {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: { action: 'mute_all' },
    });
    assert.equal(muteAll.status, 200);

    const askUnmute = await reqJson(`/api/meetings/${mtgId}/participants/${learnerPartId}/action`, {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: { action: 'ask_unmute' },
    });
    assert.equal(askUnmute.status, 200);

    const lowerHands = await reqJson(`/api/meetings/${mtgId}/participants/__all__/action`, {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: { action: 'lower_all_hands' },
    });
    assert.equal(lowerHands.status, 200);

    // 3. Instant call, Ring, and Call Response
    const callRes = await reqJson('/api/meetings/instant-call', {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: { targetUserId: learnerId, callMode: 'video', title: '1:1 Study Help' },
    });
    assert.equal(callRes.status, 201);
    assert.equal(callRes.data.ringedUserIds[0], learnerId);
    const callMtgId = callRes.data.meeting.id;

    const ringRes = await reqJson(`/api/meetings/${callMtgId}/ring`, {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: { targetUserId: learnerId, callMode: 'audio' },
    });
    assert.equal(ringRes.status, 200);

    const respRes = await reqJson(`/api/meetings/${callMtgId}/call-response`, {
      method: 'POST',
      cookie: learnerCookie,
      csrf: learnerCsrf,
      json: { status: 'accepted', callerUserId: loginInst.data.user.id },
    });
    assert.equal(respRes.status, 200);
    assert.equal(respRes.data.status, 'accepted');

    const ringAgainRes = await reqJson(`/api/meetings/${callMtgId}/ring`, {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: { targetUserId: learnerId, callMode: 'video' },
    });
    assert.equal(ringAgainRes.status, 200);

    const cancelRingRes = await reqJson(`/api/meetings/${callMtgId}/cancel-ring`, {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: {},
    });
    assert.equal(cancelRingRes.status, 200);
    assert.equal(cancelRingRes.data.cancelledUserIds[0], learnerId);

    // 4. DM channel creation exposes peer_user_id on GET /api/chat/channels
    const dmRes = await reqJson('/api/chat/direct', {
      method: 'POST',
      cookie: instCookie,
      csrf: instCsrf,
      json: { targetUserId: learnerId },
    });
    assert.equal(dmRes.status, 200);

    const chRes = await reqJson('/api/chat/channels', { cookie: instCookie });
    assert.equal(chRes.status, 200);
    const dmCh = chRes.data.channels.find((c: Record<string, unknown>) => c.peer_user_id === learnerId);
    assert.ok(dmCh, 'DM channel must expose peer_user_id');

    // 5. Video clip upload, stream, list, and delete
    const clipUp = await fetch(`${baseUrl}/api/clips?title=Audit+Demo+Clip`, {
      method: 'POST',
      headers: {
        'content-type': 'video/webm',
        cookie: instCookie,
        'x-csrf-token': instCsrf,
      },
      body: Buffer.from('WEBM_DEMO_CLIP_BYTES'),
    });
    assert.equal(clipUp.status, 201);
    const clipData = await clipUp.json() as { clip: { id: string } };
    const clipStream = await fetch(`${baseUrl}/api/clips/${clipData.clip.id}/stream`, {
      headers: { cookie: learnerCookie },
    });
    assert.equal(clipStream.status, 200);
    const clipDel = await reqJson(`/api/clips/${clipData.clip.id}`, {
      method: 'DELETE',
      cookie: instCookie,
      csrf: instCsrf,
    });
    assert.equal(clipDel.status, 200);
  });
});
