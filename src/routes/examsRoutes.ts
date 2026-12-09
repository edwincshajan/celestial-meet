import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from '../db/client.ts';
import { recordAuditEvent, requireAuth, requireRole } from '../security/auth.ts';
import { generateExamCode, newId } from '../security/crypto.ts';
import {
  HttpError,
  optionalBool,
  optionalString,
  requireEnum,
  requireInt,
  requireIsoDate,
  requireNumber,
  requireString,
} from '../security/validate.ts';
import { getClientIp, readJsonBody, sendJson } from './httpUtils.ts';

function gradeObjectiveQuestion(type: string, correctAnswerJson: string, responseJson: string, points: number): { isCorrect: number | null; pointsAwarded: number | null } {
  let correct: unknown;
  let resp: unknown;
  try {
    correct = JSON.parse(correctAnswerJson);
    resp = JSON.parse(responseJson);
  } catch {
    return { isCorrect: 0, pointsAwarded: 0 };
  }

  if (type === 'multiple_choice') {
    if (resp === null || resp === undefined) return { isCorrect: 0, pointsAwarded: 0 };
    const ok = Number(resp) === Number(correct);
    return { isCorrect: ok ? 1 : 0, pointsAwarded: ok ? points : 0 };
  }

  if (type === 'multi_select') {
    if (!Array.isArray(resp) || !Array.isArray(correct)) return { isCorrect: 0, pointsAwarded: 0 };
    const norm = (arr: unknown[]) => [...new Set(arr.map((x) => Number(x)))].sort((a, b) => a - b);
    const a = norm(resp);
    const b = norm(correct);
    const ok = a.length === b.length && a.every((v, i) => v === b[i]);
    return { isCorrect: ok ? 1 : 0, pointsAwarded: ok ? points : 0 };
  }

  // short_answer & essay require manual instructor grading
  return { isCorrect: null, pointsAwarded: null };
}

function finalizeAttemptInTx(db: DatabaseSync, attemptId: string, finalStatus: 'submitted' | 'expired'): Record<string, unknown> {
  const attempt = db.prepare('SELECT * FROM attempts WHERE id = ?').get(attemptId) as Record<string, unknown> | undefined;
  if (!attempt) throw new HttpError(404, 'ATTEMPT_NOT_FOUND', 'Exam attempt not found.');
  if (attempt.status !== 'in_progress') return attempt;

  const questions = db.prepare('SELECT * FROM questions WHERE exam_id = ? ORDER BY position ASC').all(String(attempt.exam_id)) as Array<Record<string, unknown>>;
  const answers = db.prepare('SELECT * FROM answers WHERE attempt_id = ?').all(attemptId) as Array<Record<string, unknown>>;
  const answerMap = new Map(answers.map((a) => [String(a.question_id), a]));

  let objectiveScore = 0;
  let maxScore = 0;
  let needsManual = false;

  for (const q of questions) {
    const pts = Number(q.points);
    maxScore += pts;
    const qType = String(q.type);
    const ans = answerMap.get(String(q.id));
    const respJson = ans ? String(ans.response_json) : 'null';

    if (qType === 'multiple_choice' || qType === 'multi_select') {
      const graded = gradeObjectiveQuestion(qType, String(q.correct_answer_json), respJson, pts);
      objectiveScore += graded.pointsAwarded ?? 0;
      if (ans) {
        db.prepare('UPDATE answers SET is_correct = ?, points_awarded = ? WHERE id = ?').run(
          graded.isCorrect,
          graded.pointsAwarded,
          String(ans.id)
        );
      } else {
        db.prepare(`
          INSERT INTO answers (id, attempt_id, question_id, response_json, is_correct, points_awarded)
          VALUES (?, ?, ?, 'null', 0, 0)
        `).run(newId('ans'), attemptId, String(q.id));
      }
    } else {
      needsManual = true;
    }
  }

  const submittedAt = new Date().toISOString();
  const statusAfter = finalStatus === 'expired' ? 'expired' : needsManual ? 'submitted' : 'graded';

  db.prepare(`
    UPDATE attempts
    SET status = ?, submitted_at = ?, objective_score = ?, total_score = ? + manual_score, max_score = ?
    WHERE id = ?
  `).run(statusAfter, submittedAt, objectiveScore, objectiveScore, maxScore, attemptId);

  return db.prepare('SELECT * FROM attempts WHERE id = ?').get(attemptId) as Record<string, unknown>;
}

export async function handleExamsRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  db: DatabaseSync
): Promise<boolean> {
  const method = (req.method || 'GET').toUpperCase();
  const path = url.pathname;

  // Lookup exam by code (like exam.net exam key)
  if (path === '/api/exams/lookup' && method === 'GET') {
    const session = requireAuth(db, req);
    const code = requireString(url.searchParams.get('code'), 'code', { min: 3, max: 32 }).toUpperCase();
    const exam = db.prepare(`
      SELECT e.*, u.name as instructor_name,
        (SELECT COUNT(*) FROM questions q WHERE q.exam_id = e.id) as question_count
      FROM exams e JOIN users u ON u.id = e.created_by
      WHERE UPPER(e.exam_code) = ?
    `).get(code) as Record<string, unknown> | undefined;

    if (!exam || (exam.status === 'draft' && session.user.role === 'learner')) {
      throw new HttpError(404, 'EXAM_NOT_FOUND', `No published exam found for code "${code}".`);
    }
    sendJson(res, 200, { exam });
    return true;
  }

  // List exams
  if (path === '/api/exams' && method === 'GET') {
    const session = requireAuth(db, req);
    const isStaff = session.user.role === 'instructor' || session.user.role === 'admin';
    const exams = db.prepare(`
      SELECT e.*, u.name as instructor_name,
        (SELECT COUNT(*) FROM questions q WHERE q.exam_id = e.id) as question_count,
        (SELECT COALESCE(SUM(q.points), 0) FROM questions q WHERE q.exam_id = e.id) as total_points,
        (SELECT COUNT(*) FROM attempts a WHERE a.exam_id = e.id AND a.user_id = ?) as my_attempts_count,
        (SELECT COUNT(*) FROM attempts a WHERE a.exam_id = e.id) as total_attempts_count
      FROM exams e
      JOIN users u ON u.id = e.created_by
      ${isStaff ? '' : "WHERE e.status != 'draft'"}
      ORDER BY e.created_at DESC
    `).all(session.user_id);

    const myAttempts = db.prepare(`
      SELECT a.*, e.title as exam_title, e.exam_code, e.course_name
      FROM attempts a
      JOIN exams e ON e.id = a.exam_id
      WHERE a.user_id = ?
      ORDER BY a.started_at DESC
    `).all(session.user_id);

    sendJson(res, 200, { exams, myAttempts });
    return true;
  }

  // Create exam with optional initial questions
  if (path === '/api/exams' && method === 'POST') {
    const session = requireAuth(db, req);
    requireRole(session, ['instructor', 'admin']);
    const body = await readJsonBody(req);

    const title = requireString(body.title, 'title', { min: 3, max: 180 });
    const courseName = optionalString(body.courseName, 'courseName', 120) || 'General Assessment';
    const description = optionalString(body.description, 'description', 1500);
    const durationMinutes = requireInt(body.durationMinutes ?? 45, 'durationMinutes', 5, 360);
    const availableFrom = body.availableFrom ? requireIsoDate(body.availableFrom, 'availableFrom') : new Date(Date.now() - 3600_000).toISOString();
    const availableUntil = body.availableUntil ? requireIsoDate(body.availableUntil, 'availableUntil') : new Date(Date.now() + 30 * 24 * 3600_000).toISOString();
    const maxAttempts = requireInt(body.maxAttempts ?? 1, 'maxAttempts', 1, 10);
    const requireFullscreenDeterrent = optionalBool(body.requireFullscreenDeterrent, true) ? 1 : 0;
    const requireIdentityCheck = optionalBool(body.requireIdentityCheck, false) ? 1 : 0;
    const allowCalculator = optionalBool(body.allowCalculator, true) ? 1 : 0;
    const allowScratchpad = optionalBool(body.allowScratchpad, true) ? 1 : 0;
    const status = body.status ? requireEnum(body.status, 'status', ['draft', 'published'] as const) : 'published';

    const examId = newId('exm');
    const examCode = generateExamCode();
    const rawQuestions = Array.isArray(body.questions) ? body.questions : [];

    withTransaction(db, () => {
      db.prepare(`
        INSERT INTO exams (id, exam_code, title, course_name, description, created_by, duration_minutes, available_from, available_until, max_attempts, require_fullscreen_deterrent, require_identity_check, allow_calculator, allow_scratchpad, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        examId, examCode, title, courseName, description, session.user_id, durationMinutes,
        availableFrom, availableUntil, maxAttempts, requireFullscreenDeterrent, requireIdentityCheck,
        allowCalculator, allowScratchpad, status
      );

      rawQuestions.forEach((rawQ, idx) => {
        const q = rawQ as Record<string, unknown>;
        const qType = requireEnum(q.type, `questions[${idx}].type`, ['multiple_choice', 'multi_select', 'short_answer', 'essay'] as const);
        const prompt = requireString(q.prompt, `questions[${idx}].prompt`, { min: 3, max: 3000 });
        const points = requireNumber(q.points ?? 5, `questions[${idx}].points`, 0.5, 100);
        const options = Array.isArray(q.options) ? q.options.map((o) => String(o)) : [];
        const correctAnswer = q.correctAnswer !== undefined ? q.correctAnswer : null;
        const rubric = optionalString(q.rubric, 'rubric', 1000);

        db.prepare(`
          INSERT INTO questions (id, exam_id, position, type, prompt, options_json, correct_answer_json, points, rubric)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(newId('q'), examId, idx + 1, qType, prompt, JSON.stringify(options), JSON.stringify(correctAnswer), points, rubric);
      });

      recordAuditEvent(db, {
        actorUserId: session.user_id,
        entityType: 'exam',
        entityId: examId,
        eventType: 'exam_created',
        details: { title, examCode, questionCount: rawQuestions.length },
        ipAddress: getClientIp(req),
      });
    });

    const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(examId);
    sendJson(res, 201, { exam });
    return true;
  }

  // Get exam details (answer keys hidden from learners!)
  const detailMatch = path.match(/^\/api\/exams\/([^/]+)$/);
  if (detailMatch && method === 'GET') {
    const session = requireAuth(db, req);
    const examId = decodeURIComponent(detailMatch[1]);
    const exam = db.prepare(`
      SELECT e.*, u.name as instructor_name
      FROM exams e JOIN users u ON u.id = e.created_by
      WHERE e.id = ? OR UPPER(e.exam_code) = UPPER(?)
    `).get(examId, examId) as Record<string, unknown> | undefined;

    if (!exam) throw new HttpError(404, 'EXAM_NOT_FOUND', 'Exam not found.');
    const isStaff = session.user.role === 'admin' || exam.created_by === session.user_id || session.user.role === 'instructor';
    if (exam.status === 'draft' && !isStaff) {
      throw new HttpError(403, 'FORBIDDEN', 'This exam is still in draft.');
    }

    const rawQuestions = db.prepare('SELECT * FROM questions WHERE exam_id = ? ORDER BY position ASC').all(String(exam.id)) as Array<Record<string, unknown>>;
    const questions = rawQuestions.map((q) => ({
      id: q.id,
      position: q.position,
      type: q.type,
      prompt: q.prompt,
      options: JSON.parse(String(q.options_json || '[]')),
      points: q.points,
      ...(isStaff ? { correct_answer: JSON.parse(String(q.correct_answer_json || 'null')), rubric: q.rubric } : {}),
    }));

    const myAttempts = db.prepare('SELECT * FROM attempts WHERE exam_id = ? AND user_id = ? ORDER BY attempt_number DESC').all(String(exam.id), session.user_id);
    const allAttempts = isStaff
      ? db.prepare(`
          SELECT a.*, u.name as student_name, u.email as student_email,
            (SELECT COUNT(*) FROM audit_events ae WHERE ae.attempt_id = a.id AND ae.severity IN ('warning', 'alert')) as alert_count
          FROM attempts a JOIN users u ON u.id = a.user_id
          WHERE a.exam_id = ?
          ORDER BY a.started_at DESC
        `).all(String(exam.id))
      : [];

    sendJson(res, 200, { exam, questions, myAttempts, allAttempts, isStaff });
    return true;
  }

  // Add question to exam
  const addQMatch = path.match(/^\/api\/exams\/([^/]+)\/questions$/);
  if (addQMatch && method === 'POST') {
    const session = requireAuth(db, req);
    requireRole(session, ['instructor', 'admin']);
    const examId = decodeURIComponent(addQMatch[1]);
    const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(examId) as Record<string, unknown> | undefined;
    if (!exam) throw new HttpError(404, 'EXAM_NOT_FOUND', 'Exam not found.');
    if (exam.created_by !== session.user_id && session.user.role !== 'admin') {
      throw new HttpError(403, 'FORBIDDEN', 'Only the exam author or administrator can add questions.');
    }

    const body = await readJsonBody(req);
    const qType = requireEnum(body.type, 'type', ['multiple_choice', 'multi_select', 'short_answer', 'essay'] as const);
    const prompt = requireString(body.prompt, 'prompt', { min: 3, max: 3000 });
    const points = requireNumber(body.points ?? 5, 'points', 0.5, 100);
    const options = Array.isArray(body.options) ? body.options.map((o) => String(o)) : [];
    const correctAnswer = body.correctAnswer !== undefined ? body.correctAnswer : null;
    const rubric = optionalString(body.rubric, 'rubric', 1000);

    const maxPosRow = db.prepare('SELECT COALESCE(MAX(position), 0) as max_pos FROM questions WHERE exam_id = ?').get(examId) as { max_pos: number };
    const qId = newId('q');
    db.prepare(`
      INSERT INTO questions (id, exam_id, position, type, prompt, options_json, correct_answer_json, points, rubric)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(qId, examId, maxPosRow.max_pos + 1, qType, prompt, JSON.stringify(options), JSON.stringify(correctAnswer), points, rubric);

    sendJson(res, 201, { id: qId, position: maxPosRow.max_pos + 1 });
    return true;
  }

  // Batch add questions to exam (Google-Sheet / PDF importer)
  const batchQMatch = path.match(/^\/api\/exams\/([^/]+)\/questions\/batch$/);
  if (batchQMatch && method === 'POST') {
    const session = requireAuth(db, req);
    requireRole(session, ['instructor', 'admin']);
    const examId = decodeURIComponent(batchQMatch[1]);
    const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(examId) as Record<string, unknown> | undefined;
    if (!exam) throw new HttpError(404, 'EXAM_NOT_FOUND', 'Exam not found.');
    if (exam.created_by !== session.user_id && session.user.role !== 'admin') {
      throw new HttpError(403, 'FORBIDDEN', 'Only the exam author or administrator can add questions.');
    }

    const body = await readJsonBody(req);
    const rawQuestions = Array.isArray(body.questions) ? body.questions : [];
    if (rawQuestions.length === 0) {
      throw new HttpError(400, 'EMPTY_QUESTIONS', 'Provide at least one question.');
    }

    let maxPos = (db.prepare('SELECT COALESCE(MAX(position), 0) as max_pos FROM questions WHERE exam_id = ?').get(examId) as { max_pos: number }).max_pos;
    withTransaction(db, () => {
      rawQuestions.forEach((rawQ, idx) => {
        const q = rawQ as Record<string, unknown>;
        const qType = requireEnum(q.type || 'multiple_choice', `questions[${idx}].type`, ['multiple_choice', 'multi_select', 'short_answer', 'essay'] as const);
        const prompt = requireString(q.prompt, `questions[${idx}].prompt`, { min: 2, max: 3000 });
        const points = requireNumber(q.points ?? 5, `questions[${idx}].points`, 0.5, 100);
        const options = Array.isArray(q.options) ? q.options.map((o) => String(o)) : [];
        const correctAnswer = q.correctAnswer !== undefined ? q.correctAnswer : null;
        const rubric = optionalString(q.rubric, 'rubric', 1000);
        maxPos += 1;
        db.prepare(`
          INSERT INTO questions (id, exam_id, position, type, prompt, options_json, correct_answer_json, points, rubric)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(newId('q'), examId, maxPos, qType, prompt, JSON.stringify(options), JSON.stringify(correctAnswer), points, rubric);
      });
    });

    sendJson(res, 201, { added: rawQuestions.length });
    return true;
  }

  // Start or resume attempt (students / learners only; server-created with server-side expiration)
  const startAttemptMatch = path.match(/^\/api\/exams\/([^/]+)\/attempts$/);
  if (startAttemptMatch && method === 'POST') {
    const session = requireAuth(db, req);
    if (session.user.role !== 'learner') {
      throw new HttpError(403, 'LEARNERS_ONLY', 'Only students can attend exams.');
    }
    const examId = decodeURIComponent(startAttemptMatch[1]);
    const body = await readJsonBody(req);
    const identityNote = optionalString(body.identityNote, 'identityNote', 500);

    const result = withTransaction(db, () => {
      const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(examId) as Record<string, unknown> | undefined;
      if (!exam) throw new HttpError(404, 'EXAM_NOT_FOUND', 'Exam not found.');
      if (exam.status !== 'published') throw new HttpError(403, 'EXAM_UNAVAILABLE', 'This exam is not currently open for attempts.');

      const nowMs = Date.now();
      const fromMs = Date.parse(String(exam.available_from));
      const untilMs = Date.parse(String(exam.available_until));
      if (nowMs < fromMs || nowMs > untilMs) {
        throw new HttpError(403, 'OUTSIDE_WINDOW', 'This exam is outside its scheduled availability window.');
      }

      if (exam.require_identity_check && !identityNote) {
        throw new HttpError(400, 'IDENTITY_REQUIRED', 'Please enter your student ID / verification confirmation before starting.');
      }

      const existingAttempts = db.prepare('SELECT * FROM attempts WHERE exam_id = ? AND user_id = ? ORDER BY attempt_number DESC').all(examId, session.user_id) as Array<Record<string, unknown>>;

      // Check if an attempt is currently in progress
      const inProgress = existingAttempts.find((a) => a.status === 'in_progress');
      if (inProgress) {
        if (Date.parse(String(inProgress.expires_at)) > nowMs) {
          const savedAnswers = db.prepare('SELECT question_id, response_json FROM answers WHERE attempt_id = ?').all(String(inProgress.id));
          return { attempt: inProgress, savedAnswers, resumed: true };
        }
        // Expire stale attempt before checking max_attempts
        finalizeAttemptInTx(db, String(inProgress.id), 'expired');
      }

      const updatedCount = db.prepare('SELECT COUNT(*) as c FROM attempts WHERE exam_id = ? AND user_id = ?').get(examId, session.user_id) as { c: number };
      if (updatedCount.c >= Number(exam.max_attempts)) {
        throw new HttpError(409, 'MAX_ATTEMPTS_REACHED', `Maximum attempts (${exam.max_attempts}) reached for this exam.`);
      }

      const attemptId = newId('att');
      const attemptNumber = updatedCount.c + 1;
      const startedAt = new Date(nowMs).toISOString();
      const durationEnd = nowMs + Number(exam.duration_minutes) * 60_000;
      const expiresAt = new Date(Math.min(durationEnd, untilMs)).toISOString();
      const maxScoreRow = db.prepare('SELECT COALESCE(SUM(points), 0) as total FROM questions WHERE exam_id = ?').get(examId) as { total: number };
      const identityStatus = exam.require_identity_check ? 'pending' : 'not_required';

      db.prepare(`
        INSERT INTO attempts (id, exam_id, user_id, attempt_number, status, started_at, expires_at, max_score, identity_note, identity_status)
        VALUES (?, ?, ?, ?, 'in_progress', ?, ?, ?, ?, ?)
      `).run(attemptId, examId, session.user_id, attemptNumber, startedAt, expiresAt, maxScoreRow.total, identityNote, identityStatus);

      recordAuditEvent(db, {
        actorUserId: session.user_id,
        entityType: 'attempt',
        entityId: attemptId,
        attemptId,
        eventType: 'attempt_started',
        severity: 'info',
        details: { examId, attemptNumber, expiresAt },
        ipAddress: getClientIp(req),
      });

      const attempt = db.prepare('SELECT * FROM attempts WHERE id = ?').get(attemptId) as Record<string, unknown>;
      return { attempt, savedAnswers: [], resumed: false };
    });

    const rawQuestions = db.prepare('SELECT id, position, type, prompt, options_json, points FROM questions WHERE exam_id = ? ORDER BY position ASC').all(examId) as Array<Record<string, unknown>>;
    const questions = rawQuestions.map((q) => ({
      id: q.id,
      position: q.position,
      type: q.type,
      prompt: q.prompt,
      options: JSON.parse(String(q.options_json || '[]')),
      points: q.points,
    }));

    sendJson(res, result.resumed ? 200 : 201, { ...result, questions, serverNow: new Date().toISOString() });
    return true;
  }

  // Autosave answers
  const saveAnsMatch = path.match(/^\/api\/attempts\/([^/]+)\/answers$/);
  if (saveAnsMatch && method === 'PUT') {
    const session = requireAuth(db, req);
    const attemptId = decodeURIComponent(saveAnsMatch[1]);
    const body = await readJsonBody(req);
    const answersList = Array.isArray(body.answers) ? body.answers : [];

    withTransaction(db, () => {
      const attempt = db.prepare('SELECT * FROM attempts WHERE id = ?').get(attemptId) as Record<string, unknown> | undefined;
      if (!attempt) throw new HttpError(404, 'ATTEMPT_NOT_FOUND', 'Attempt not found.');
      if (attempt.user_id !== session.user_id) throw new HttpError(403, 'FORBIDDEN', 'You can only save answers to your own attempt.');
      if (attempt.status !== 'in_progress') throw new HttpError(409, 'ATTEMPT_CLOSED', 'This exam attempt has already been submitted.');

      const nowMs = Date.now();
      const expiresMs = Date.parse(String(attempt.expires_at));
      if (nowMs > expiresMs + 5000) {
        finalizeAttemptInTx(db, attemptId, 'expired');
        throw new HttpError(409, 'ATTEMPT_EXPIRED', 'Time has expired; your recorded answers have been finalized.');
      }

      const validQuestions = new Set(
        (db.prepare('SELECT id FROM questions WHERE exam_id = ?').all(String(attempt.exam_id)) as Array<{ id: string }>).map((q) => q.id)
      );

      const upsert = db.prepare(`
        INSERT INTO answers (id, attempt_id, question_id, response_json, updated_at)
        VALUES (?, ?, ?, ?, datetime('now'))
        ON CONFLICT(attempt_id, question_id) DO UPDATE SET response_json = excluded.response_json, updated_at = datetime('now')
      `);

      for (const item of answersList) {
        const entry = item as Record<string, unknown>;
        const qId = requireString(entry.questionId, 'questionId', { min: 2, max: 120 });
        if (!validQuestions.has(qId)) {
          throw new HttpError(400, 'INVALID_QUESTION', `Question ${qId} does not belong to this exam.`);
        }
        upsert.run(newId('ans'), attemptId, qId, JSON.stringify(entry.response ?? null));
      }
    });

    sendJson(res, 200, { savedAt: new Date().toISOString() });
    return true;
  }

  // Record integrity/audit events during attempt
  const eventMatch = path.match(/^\/api\/attempts\/([^/]+)\/events$/);
  if (eventMatch && method === 'POST') {
    const session = requireAuth(db, req);
    const attemptId = decodeURIComponent(eventMatch[1]);
    const attempt = db.prepare('SELECT * FROM attempts WHERE id = ?').get(attemptId) as Record<string, unknown> | undefined;
    if (!attempt) throw new HttpError(404, 'ATTEMPT_NOT_FOUND', 'Attempt not found.');
    if (attempt.user_id !== session.user_id) throw new HttpError(403, 'FORBIDDEN', 'Forbidden.');

    const body = await readJsonBody(req);
    const eventType = requireEnum(body.eventType, 'eventType', [
      'focus_lost',
      'focus_restored',
      'fullscreen_exited',
      'fullscreen_entered',
      'connection_interrupted',
      'connection_restored',
    ] as const);
    const severity = eventType === 'focus_lost' || eventType === 'fullscreen_exited' ? 'warning' : 'info';

    recordAuditEvent(db, {
      actorUserId: session.user_id,
      entityType: 'attempt',
      entityId: attemptId,
      attemptId,
      eventType,
      severity,
      details: typeof body.details === 'object' && body.details ? (body.details as Record<string, unknown>) : {},
      ipAddress: getClientIp(req),
    });

    sendJson(res, 201, { ok: true });
    return true;
  }

  // Submit attempt
  const submitMatch = path.match(/^\/api\/attempts\/([^/]+)\/submit$/);
  if (submitMatch && method === 'POST') {
    const session = requireAuth(db, req);
    const attemptId = decodeURIComponent(submitMatch[1]);

    const finalized = withTransaction(db, () => {
      const attempt = db.prepare('SELECT * FROM attempts WHERE id = ?').get(attemptId) as Record<string, unknown> | undefined;
      if (!attempt) throw new HttpError(404, 'ATTEMPT_NOT_FOUND', 'Attempt not found.');
      if (attempt.user_id !== session.user_id) throw new HttpError(403, 'FORBIDDEN', 'Forbidden.');
      if (attempt.status !== 'in_progress') return attempt;

      const expired = Date.now() > Date.parse(String(attempt.expires_at)) + 5000;
      const done = finalizeAttemptInTx(db, attemptId, expired ? 'expired' : 'submitted');

      recordAuditEvent(db, {
        actorUserId: session.user_id,
        entityType: 'attempt',
        entityId: attemptId,
        attemptId,
        eventType: expired ? 'attempt_expired_submit' : 'attempt_submitted',
        severity: expired ? 'warning' : 'info',
        details: { objectiveScore: done.objective_score, maxScore: done.max_score },
        ipAddress: getClientIp(req),
      });
      return done;
    });

    sendJson(res, 200, { attempt: finalized });
    return true;
  }

  // View attempt details (for student review or instructor grading)
  const attemptDetailMatch = path.match(/^\/api\/attempts\/([^/]+)$/);
  if (attemptDetailMatch && method === 'GET') {
    const session = requireAuth(db, req);
    const attemptId = decodeURIComponent(attemptDetailMatch[1]);
    const attempt = db.prepare(`
      SELECT a.*, u.name as student_name, u.email as student_email, e.title as exam_title, e.exam_code, e.created_by as exam_owner
      FROM attempts a
      JOIN users u ON u.id = a.user_id
      JOIN exams e ON e.id = a.exam_id
      WHERE a.id = ?
    `).get(attemptId) as Record<string, unknown> | undefined;

    if (!attempt) throw new HttpError(404, 'ATTEMPT_NOT_FOUND', 'Attempt not found.');
    const isStaff = session.user.role === 'admin' || session.user.role === 'instructor';
    if (attempt.user_id !== session.user_id && !isStaff) {
      throw new HttpError(403, 'FORBIDDEN', 'You are not authorized to view this exam attempt.');
    }

    const questions = db.prepare('SELECT * FROM questions WHERE exam_id = ? ORDER BY position ASC').all(String(attempt.exam_id)) as Array<Record<string, unknown>>;
    const answers = db.prepare('SELECT * FROM answers WHERE attempt_id = ?').all(attemptId) as Array<Record<string, unknown>>;
    const events = db.prepare('SELECT * FROM audit_events WHERE attempt_id = ? ORDER BY created_at ASC').all(attemptId);

    const showCorrect = isStaff || attempt.status !== 'in_progress';
    const items = questions.map((q) => {
      const ans = answers.find((a) => a.question_id === q.id);
      return {
        questionId: q.id,
        position: q.position,
        type: q.type,
        prompt: q.prompt,
        options: JSON.parse(String(q.options_json || '[]')),
        points: q.points,
        rubric: isStaff ? q.rubric : undefined,
        correctAnswer: showCorrect ? JSON.parse(String(q.correct_answer_json || 'null')) : undefined,
        response: ans ? JSON.parse(String(ans.response_json || 'null')) : null,
        isCorrect: ans ? ans.is_correct : null,
        pointsAwarded: ans ? ans.points_awarded : null,
        instructorFeedback: ans ? ans.instructor_feedback : '',
      };
    });

    sendJson(res, 200, { attempt, items, events, isStaff });
    return true;
  }

  // Instructor grades manual questions & updates identity verification status
  const gradeMatch = path.match(/^\/api\/attempts\/([^/]+)\/grade$/);
  if (gradeMatch && method === 'POST') {
    const session = requireAuth(db, req);
    requireRole(session, ['instructor', 'admin']);
    const attemptId = decodeURIComponent(gradeMatch[1]);
    const body = await readJsonBody(req);

    const updated = withTransaction(db, () => {
      const attempt = db.prepare('SELECT * FROM attempts WHERE id = ?').get(attemptId) as Record<string, unknown> | undefined;
      if (!attempt) throw new HttpError(404, 'ATTEMPT_NOT_FOUND', 'Attempt not found.');
      if (attempt.status === 'in_progress') {
        finalizeAttemptInTx(db, attemptId, 'submitted');
      }

      const grades = Array.isArray(body.grades) ? body.grades : [];
      for (const g of grades) {
        const entry = g as Record<string, unknown>;
        const qId = requireString(entry.questionId, 'questionId', { min: 2, max: 120 });
        const q = db.prepare('SELECT * FROM questions WHERE id = ? AND exam_id = ?').get(qId, String(attempt.exam_id)) as Record<string, unknown> | undefined;
        if (!q) throw new HttpError(400, 'INVALID_QUESTION', 'Invalid question ID.');
        const pts = requireNumber(entry.pointsAwarded, 'pointsAwarded', 0, Number(q.points));
        const feedback = optionalString(entry.feedback, 'feedback', 1000);

        db.prepare(`
          INSERT INTO answers (id, attempt_id, question_id, response_json, points_awarded, instructor_feedback, updated_at)
          VALUES (?, ?, ?, 'null', ?, ?, datetime('now'))
          ON CONFLICT(attempt_id, question_id) DO UPDATE SET points_awarded = excluded.points_awarded, instructor_feedback = excluded.instructor_feedback, updated_at = datetime('now')
        `).run(newId('ans'), attemptId, qId, pts, feedback);
      }

      const identityStatus = body.identityStatus
        ? requireEnum(body.identityStatus, 'identityStatus', ['not_required', 'pending', 'verified', 'flagged'] as const)
        : String(attempt.identity_status);
      const supervisorNote = body.supervisorNote !== undefined
        ? optionalString(body.supervisorNote, 'supervisorNote', 1000)
        : String(attempt.supervisor_note || '');

      const manualSumRow = db.prepare(`
        SELECT COALESCE(SUM(a.points_awarded), 0) as manual_sum
        FROM answers a JOIN questions q ON q.id = a.question_id
        WHERE a.attempt_id = ? AND q.type IN ('short_answer', 'essay')
      `).get(attemptId) as { manual_sum: number };

      const refreshed = db.prepare('SELECT objective_score FROM attempts WHERE id = ?').get(attemptId) as { objective_score: number };
      const totalScore = refreshed.objective_score + manualSumRow.manual_sum;

      db.prepare(`
        UPDATE attempts
        SET manual_score = ?, total_score = ?, status = 'graded', identity_status = ?, supervisor_note = ?
        WHERE id = ?
      `).run(manualSumRow.manual_sum, totalScore, identityStatus, supervisorNote, attemptId);

      recordAuditEvent(db, {
        actorUserId: session.user_id,
        entityType: 'attempt',
        entityId: attemptId,
        attemptId,
        eventType: 'attempt_graded',
        details: { manualScore: manualSumRow.manual_sum, totalScore, identityStatus },
        ipAddress: getClientIp(req),
      });

      return db.prepare('SELECT * FROM attempts WHERE id = ?').get(attemptId);
    });

    sendJson(res, 200, { attempt: updated });
    return true;
  }

  return false;
}
