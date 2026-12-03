import { apiFetch, esc, formatDateTime, showToast } from '../api.js';
import { renderIcon } from '../components/logo.js';

export async function renderExamsPage(container, ctx) {
  const { user, navigate, query } = ctx;
  const isStaff = user.role === 'instructor' || user.role === 'admin';
  container.innerHTML = `<div class="card"><div class="boot-spinner"></div><p>Loading exam portal…</p></div>`;

  const data = await apiFetch('/api/exams');
  let activeTab = 'assessments'; // 'assessments' | 'history'
  let showCreateModal = false;
  let selectedExamDetail = null;
  let selectedAttemptReview = null;
  const initialCode = query.get('code') || '';

  async function openExamDetail(examId) {
    selectedExamDetail = await apiFetch(`/api/exams/${encodeURIComponent(examId)}`);
    selectedAttemptReview = null;
    draw();
  }

  async function openAttemptReview(attemptId) {
    selectedAttemptReview = await apiFetch(`/api/attempts/${encodeURIComponent(attemptId)}`);
    draw();
  }

  function closeCreateModal() {
    showCreateModal = false;
    document.getElementById('exam-create-modal')?.remove();
  }

  function openCreateModal() {
    document.getElementById('exam-create-modal')?.remove();
    if (!showCreateModal || !isStaff) return;

    const backdrop = document.createElement('div');
    backdrop.id = 'exam-create-modal';
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `
      <div class="modal-card" style="max-width:680px;" role="dialog" aria-modal="true" aria-labelledby="ex-modal-title">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
          <div>
            <span class="badge badge-red">Exam Builder</span>
            <h2 id="ex-modal-title" style="margin:6px 0 0;font-size:20px;">Create Timed Online Exam</h2>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="close-ex-modal" aria-label="Close">✕</button>
        </div>

        <form id="create-exam-form" class="form-grid">
          <div class="form-row">
            <div class="field">
              <label for="ex-title">Exam Title</label>
              <input id="ex-title" class="input" required minlength="3" placeholder="Cloud Security Final Exam" />
            </div>
            <div class="field">
              <label for="ex-course">Course / Subject</label>
              <input id="ex-course" class="input" value="CS 301 · Systems" />
            </div>
          </div>

          <div class="form-row">
            <div class="field">
              <label for="ex-dur">Duration (minutes)</label>
              <input id="ex-dur" class="input" type="number" min="5" max="360" value="30" />
            </div>
            <div class="field">
              <label for="ex-max-att">Max Attempts</label>
              <input id="ex-max-att" class="input" type="number" min="1" max="10" value="1" />
            </div>
          </div>

          <div class="field">
            <label for="ex-desc">Candidate Instructions</label>
            <textarea id="ex-desc" class="textarea" style="min-height:70px;" placeholder="Assessment rules, allowed resources, and grading policy…"></textarea>
          </div>

          <div class="card" style="background:var(--cm-bg);padding:12px 14px;">
            <strong style="font-size:13px;display:block;margin-bottom:8px;">Security &amp; Workspace Tools</strong>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;">
              <label class="checkbox-row"><input type="checkbox" id="ex-fs" checked /> Browser Fullscreen Deterrent</label>
              <label class="checkbox-row"><input type="checkbox" id="ex-id" /> Require Identity Verification</label>
              <label class="checkbox-row"><input type="checkbox" id="ex-calc" checked /> Built-in Calculator</label>
              <label class="checkbox-row"><input type="checkbox" id="ex-scratch" checked /> Built-in Scratchpad</label>
            </div>
          </div>

          <div class="card" style="padding:14px;">
            <strong style="font-size:13px;display:block;margin-bottom:10px;">Starter Question (Multiple Choice)</strong>
            <div class="form-grid">
              <div class="field">
                <label for="ex-q1">Question Prompt</label>
                <input id="ex-q1" class="input" required placeholder="Enter first question prompt…" />
              </div>
              <div class="form-row">
                <div class="field">
                  <label for="ex-q1-opts">Choices (comma-separated)</label>
                  <input id="ex-q1-opts" class="input" value="True, False" />
                </div>
                <div class="field">
                  <label for="ex-q1-ans">Correct Choice Index (0 = first)</label>
                  <input id="ex-q1-ans" class="input" type="number" min="0" value="0" />
                </div>
              </div>
            </div>
          </div>

          <div style="display:flex;justify-content:flex-end;gap:10px;">
            <button type="button" class="btn btn-secondary" id="cancel-ex-modal">Cancel</button>
            <button type="submit" class="btn btn-primary">Publish Exam &amp; Generate Key</button>
          </div>
        </form>
      </div>
    `;

    document.body.appendChild(backdrop);
    const close = () => { document.removeEventListener('keydown', onEsc); closeCreateModal(); };
    const onEsc = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onEsc);
    backdrop.querySelector('#close-ex-modal').addEventListener('click', close);
    backdrop.querySelector('#cancel-ex-modal').addEventListener('click', close);
    backdrop.addEventListener('click', (ev) => { if (ev.target === backdrop) close(); });

    backdrop.querySelector('#create-exam-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const opts = backdrop.querySelector('#ex-q1-opts').value.split(',').map((s) => s.trim()).filter(Boolean);
        const created = await apiFetch('/api/exams', {
          method: 'POST',
          json: {
            title: backdrop.querySelector('#ex-title').value,
            courseName: backdrop.querySelector('#ex-course').value,
            description: backdrop.querySelector('#ex-desc').value,
            durationMinutes: Number(backdrop.querySelector('#ex-dur').value),
            maxAttempts: Number(backdrop.querySelector('#ex-max-att').value),
            requireFullscreenDeterrent: backdrop.querySelector('#ex-fs').checked,
            requireIdentityCheck: backdrop.querySelector('#ex-id').checked,
            allowCalculator: backdrop.querySelector('#ex-calc').checked,
            allowScratchpad: backdrop.querySelector('#ex-scratch').checked,
            questions: [
              {
                type: 'multiple_choice',
                prompt: backdrop.querySelector('#ex-q1').value,
                options: opts,
                correctAnswer: Number(backdrop.querySelector('#ex-q1-ans').value),
                points: 5,
              },
            ],
          },
        });
        close();
        showToast(`Exam published! Code: ${created.exam.exam_code}`);
        renderExamsPage(container, ctx);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  function draw() {
    if (selectedAttemptReview) {
      const { attempt, items, events } = selectedAttemptReview;
      container.innerHTML = `
        <div class="page-header">
          <div>
            <span class="badge badge-blue">${esc(attempt.exam_code)}</span>
            <h1 style="margin-top:6px;">Attempt Review · ${esc(attempt.exam_title)}</h1>
            <p>Candidate: ${esc(attempt.student_name)} (${esc(attempt.student_email)}) · Status: <strong>${esc(attempt.status.toUpperCase())}</strong></p>
          </div>
          <button type="button" class="btn btn-secondary" id="back-to-exam-list">← Back to Exam Lobby</button>
        </div>

        <div class="stats-grid">
          <div class="stat-card"><div class="stat-label">Objective Score</div><div class="stat-value">${attempt.objective_score}</div></div>
          <div class="stat-card"><div class="stat-label">Manual Score</div><div class="stat-value">${attempt.manual_score}</div></div>
          <div class="stat-card"><div class="stat-label">Total Score</div><div class="stat-value">${attempt.total_score} / ${attempt.max_score}</div></div>
          <div class="stat-card"><div class="stat-label">Identity Status</div><div class="stat-value" style="font-size:18px;">${esc(attempt.identity_status.replace(/_/g, ' ').toUpperCase())}</div></div>
        </div>

        ${attempt.identity_note ? `
          <div class="card-soft-blue" style="margin-bottom:16px;">
            <strong>Candidate Identity Verification Note:</strong> ${esc(attempt.identity_note)}
          </div>
        ` : ''}

        <div class="grid-2" style="align-items:start;">
          <section class="card">
            <h2 style="margin:0 0 14px;font-size:17px;">Responses &amp; ${isStaff ? 'Manual Grading' : 'Feedback'}</h2>
            <form id="grade-attempt-form" class="list-stack">
              ${items.map((item) => {
                const isManual = item.type === 'short_answer' || item.type === 'essay';
                let displayResp = 'No answer submitted';
                if (item.response !== null && item.response !== undefined) {
                  if (item.type === 'multiple_choice') displayResp = item.options[Number(item.response)] ?? String(item.response);
                  else if (item.type === 'multi_select' && Array.isArray(item.response)) displayResp = item.response.map((i) => item.options[Number(i)] ?? i).join(', ');
                  else displayResp = String(item.response);
                }
                return `
                  <div class="list-row" style="flex-direction:column;align-items:stretch;">
                    <div style="display:flex;justify-content:space-between;gap:8px;">
                      <strong>Q${item.position}. ${esc(item.prompt)}</strong>
                      <span class="badge ${item.pointsAwarded !== null ? 'badge-blue' : 'badge-red'}">${item.pointsAwarded ?? 'Pending'} / ${item.points} pts</span>
                    </div>
                    <div style="background:var(--cm-bg);padding:10px;border-radius:8px;font-size:13.5px;">
                      <strong>Answer:</strong> ${esc(displayResp)}
                    </div>
                    ${item.instructorFeedback ? `<div style="font-size:13px;color:var(--cm-blue);"><strong>Instructor Feedback:</strong> ${esc(item.instructorFeedback)}</div>` : ''}
                    ${isStaff && isManual ? `
                      <div class="form-row" style="margin-top:6px;">
                        <div class="field">
                          <label>Award Points (max ${item.points})</label>
                          <input class="input grade-pts" data-qid="${esc(item.questionId)}" type="number" step="0.5" min="0" max="${item.points}" value="${item.pointsAwarded ?? 0}" />
                        </div>
                        <div class="field">
                          <label>Feedback</label>
                          <input class="input grade-fb" data-qid="${esc(item.questionId)}" type="text" value="${esc(item.instructorFeedback || '')}" placeholder="Grading notes" />
                        </div>
                      </div>
                    ` : ''}
                  </div>
                `;
              }).join('')}

              ${isStaff ? `
                <div class="form-row" style="margin-top:8px;">
                  <div class="field">
                    <label for="id-verify-sel">Supervisor Identity Review</label>
                    <select id="id-verify-sel" class="select">
                      <option value="not_required" ${attempt.identity_status === 'not_required' ? 'selected' : ''}>Not Required</option>
                      <option value="pending" ${attempt.identity_status === 'pending' ? 'selected' : ''}>Pending</option>
                      <option value="verified" ${attempt.identity_status === 'verified' ? 'selected' : ''}>Verified</option>
                      <option value="flagged" ${attempt.identity_status === 'flagged' ? 'selected' : ''}>Flagged</option>
                    </select>
                  </div>
                  <div class="field">
                    <label for="sup-note">Supervisor Note</label>
                    <input id="sup-note" class="input" value="${esc(attempt.supervisor_note || '')}" placeholder="Review comments" />
                  </div>
                </div>
                <button type="submit" class="btn btn-primary">Save Grading &amp; Supervisor Review</button>
              ` : ''}
            </form>
          </section>

          <section class="card">
            <h2 style="margin:0 0 12px;font-size:17px;">Recorded Attempt Audit Events (${events.length})</h2>
            <p style="font-size:12.5px;color:var(--cm-text-muted);margin:0 0 12px;">
              Focus changes and fullscreen exits are deterrent signals only and do not guarantee a tamper-proof device.
            </p>
            <div class="list-stack">
              ${events.map((ev) => `
                <div class="list-row" style="padding:8px 10px;">
                  <div>
                    <span class="badge ${ev.severity === 'warning' || ev.severity === 'alert' ? 'badge-red' : 'badge-neutral'}">${esc(ev.event_type)}</span>
                    <div style="font-size:11.5px;color:var(--cm-text-muted);margin-top:2px;">${esc(formatDateTime(ev.created_at))}</div>
                  </div>
                </div>
              `).join('')}
            </div>
          </section>
        </div>
      `;

      document.getElementById('back-to-exam-list')?.addEventListener('click', () => { selectedAttemptReview = null; draw(); });
      document.getElementById('grade-attempt-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!isStaff) return;
        try {
          const grades = [];
          container.querySelectorAll('.grade-pts').forEach((inp) => {
            const qid = inp.getAttribute('data-qid');
            const fb = container.querySelector(`.grade-fb[data-qid="${qid}"]`)?.value || '';
            grades.push({ questionId: qid, pointsAwarded: Number(inp.value), feedback: fb });
          });
          await apiFetch(`/api/attempts/${encodeURIComponent(attempt.id)}/grade`, {
            method: 'POST',
            json: {
              grades,
              identityStatus: document.getElementById('id-verify-sel').value,
              supervisorNote: document.getElementById('sup-note').value,
            },
          });
          showToast('Grades and supervisor review saved!');
          await openAttemptReview(attempt.id);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      return;
    }

    if (selectedExamDetail) {
      const { exam, questions, myAttempts, allAttempts } = selectedExamDetail;
      container.innerHTML = `
        <div class="dash-banner" style="margin-bottom:18px;border-top:3px solid var(--cm-red);">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
            <div>
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                <span class="badge badge-red">${esc(exam.exam_code)}</span>
                <span class="badge badge-blue">${exam.duration_minutes} mins</span>
                <span style="font-size:12.5px;color:#9CA4B5;">${esc(exam.course_name)}</span>
              </div>
              <h1>${esc(exam.title)}</h1>
              <p style="margin:0;color:#AEB6C4;font-size:14px;">Instructor: ${esc(exam.instructor_name)} · Max attempts: ${exam.max_attempts} · Questions: ${questions.length}</p>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" id="detail-back-btn">← All Exams</button>
          </div>
        </div>

        <div class="card-soft-red" style="margin-bottom:18px;">
          <strong>Exam Integrity Notice:</strong>
          <span style="font-size:13px;margin-left:6px;">
            Browser fullscreen and focus monitoring act as deterrents and audit logs. They cannot guarantee that any external device is tamper-proof.
          </span>
        </div>

        <div class="grid-2" style="align-items:start;">
          <section class="card">
            <h2 style="margin:0 0 10px;font-size:17px;">Exam Lobby &amp; Instructions</h2>
            <p style="color:var(--cm-text-muted);font-size:14px;">${esc(exam.description)}</p>
            <div class="list-stack" style="margin-top:12px;">
              <div class="list-row" style="padding:9px 12px;"><span>Availability Window</span><strong style="font-size:12.5px;">${esc(formatDateTime(exam.available_from))} → ${esc(formatDateTime(exam.available_until))}</strong></div>
              <div class="list-row" style="padding:9px 12px;"><span>Identity Verification</span><strong>${exam.require_identity_check ? 'Required' : 'Optional'}</strong></div>
              <div class="list-row" style="padding:9px 12px;"><span>Workspace Tools</span><strong>${[exam.allow_scratchpad && 'Scratchpad', exam.allow_calculator && 'Calculator'].filter(Boolean).join(' · ') || 'None'}</strong></div>
            </div>
            ${exam.status === 'published' ? `
              <div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--cm-border);">
                ${exam.require_identity_check ? `
                  <div class="field" style="margin-bottom:10px;">
                    <label for="id-verify-input">Identity Verification (Full Name / Student ID)</label>
                    <input id="id-verify-input" class="input" type="text" placeholder="e.g. Maya Patel · ID #2026-881" value="${esc(user.name)}" />
                  </div>
                ` : ''}
                <button type="button" class="btn btn-danger btn-lg" id="launch-exam-btn">
                  ${myAttempts.some((a) => a.status === 'in_progress') ? 'Resume Active Exam' : 'Start Timed Exam Workspace'}
                </button>
              </div>
            ` : ''}
          </section>

          <section class="card">
            <h2 style="margin:0 0 12px;font-size:17px;">${isStaff ? `Attempts &amp; Grading (${allAttempts.length})` : `Your Attempts (${myAttempts.length})`}</h2>
            ${(isStaff ? allAttempts : myAttempts).length === 0 ? `<div class="empty-state">No attempts recorded yet.</div>` : `
              <div class="list-stack">
                ${(isStaff ? allAttempts : myAttempts).map((a) => `
                  <div class="list-row">
                    <div>
                      <strong>${isStaff ? esc(a.student_name) : `Attempt #${a.attempt_number}`}</strong>
                      <div style="font-size:12.5px;color:var(--cm-text-muted);">
                        Status: <strong>${esc(a.status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()))}</strong> · Score: ${a.total_score}/${a.max_score}
                        ${a.alert_count ? `· <span style="color:var(--cm-red);">${a.alert_count} focus alerts</span>` : ''}
                      </div>
                    </div>
                    <button type="button" class="btn btn-secondary btn-sm" data-rev-att="${esc(a.id)}">${isStaff ? 'Grade / Inspect' : 'View Result'}</button>
                  </div>
                `).join('')}
              </div>
            `}
          </section>
        </div>

        ${isStaff ? `
          <section class="card" style="margin-top:18px;">
            <h2 style="margin:0 0 12px;font-size:17px;">Add Question to Exam</h2>
            <form id="add-q-form" class="form-grid">
              <div class="form-row">
                <div class="field">
                  <label for="aq-type">Question Type</label>
                  <select id="aq-type" class="select">
                    <option value="multiple_choice">Multiple Choice</option>
                    <option value="short_answer">Short Answer (Manual Grading)</option>
                    <option value="essay">Essay (Manual Grading)</option>
                  </select>
                </div>
                <div class="field">
                  <label for="aq-pts">Points</label>
                  <input id="aq-pts" class="input" type="number" min="1" max="100" value="5" />
                </div>
              </div>
              <div class="field">
                <label for="aq-prompt">Question Prompt</label>
                <textarea id="aq-prompt" class="textarea" required placeholder="Write the question prompt…"></textarea>
              </div>
              <div class="form-row" id="aq-mc-fields">
                <div class="field">
                  <label for="aq-opts">Options (comma-separated)</label>
                  <input id="aq-opts" class="input" value="Option A, Option B, Option C, Option D" />
                </div>
                <div class="field">
                  <label for="aq-correct">Correct Option Index (0-based)</label>
                  <input id="aq-correct" class="input" type="number" min="0" value="0" />
                </div>
              </div>
              <button type="submit" class="btn btn-primary" style="justify-self:start;">Add Question</button>
            </form>
          </section>
        ` : ''}
      `;

      document.getElementById('detail-back-btn')?.addEventListener('click', () => { selectedExamDetail = null; draw(); });
      document.getElementById('launch-exam-btn')?.addEventListener('click', async () => {
        try {
          const identityNote = document.getElementById('id-verify-input')?.value || '';
          const started = await apiFetch(`/api/exams/${encodeURIComponent(exam.id)}/attempts`, {
            method: 'POST',
            json: { identityNote },
          });
          sessionStorage.setItem(`cm_attempt_${started.attempt.id}`, JSON.stringify(started));
          navigate(`/app/exam-take/${encodeURIComponent(started.attempt.id)}`);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      container.querySelectorAll('[data-rev-att]').forEach((btn) => {
        btn.addEventListener('click', () => openAttemptReview(btn.getAttribute('data-rev-att')));
      });

      document.getElementById('aq-type')?.addEventListener('change', (e) => {
        const mcBox = document.getElementById('aq-mc-fields');
        if (mcBox) mcBox.style.display = e.target.value === 'multiple_choice' ? 'grid' : 'none';
      });

      document.getElementById('add-q-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const type = document.getElementById('aq-type').value;
          const opts = type === 'multiple_choice'
            ? document.getElementById('aq-opts').value.split(',').map((s) => s.trim()).filter(Boolean)
            : [];
          const correctAnswer = type === 'multiple_choice' ? Number(document.getElementById('aq-correct').value) : null;
          await apiFetch(`/api/exams/${encodeURIComponent(exam.id)}/questions`, {
            method: 'POST',
            json: {
              type,
              prompt: document.getElementById('aq-prompt').value,
              points: Number(document.getElementById('aq-pts').value),
              options: opts,
              correctAnswer,
            },
          });
          showToast('Question added to exam.');
          await openExamDetail(exam.id);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      return;
    }

    const totalStudentAttempts = data.exams.reduce((sum, e) => sum + Number(e.total_attempts_count || 0), 0);

    container.innerHTML = `
      <section class="exam-hero-grid" aria-label="Exam Portal Command Center">
        <div class="exam-dark-hero">
          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
              <span class="badge badge-red"><span class="pulse-dot"></span> SECURE ASSESSMENT PORTAL</span>
              ${isStaff ? `<button type="button" class="btn btn-primary btn-sm" id="toggle-create-exam">+ Create Timed Exam</button>` : ''}
            </div>
            <h1>Secure Online Exams</h1>
            <p style="margin:0;color:#AEB6C4;font-size:14px;">
              Server-timed distraction-free assessment workspace with live autosave, built-in scratchpad &amp; calculator, and integrity audit logging.
            </p>
          </div>

          <div class="exam-key-box">
            <label for="exam-code-input" style="font-size:12.5px;font-weight:700;color:#E2E8F0;text-transform:uppercase;letter-spacing:0.05em;">
              Student Exam Key Entry
            </label>
            <form id="exam-code-form" style="display:flex;gap:10px;flex-wrap:wrap;">
              <input id="exam-code-input" class="exam-key-input" placeholder="Exam key (e.g. CM-401SEC)" value="${esc(initialCode)}" required />
              <button type="submit" class="btn btn-danger">Open Exam Lobby</button>
            </form>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;color:#9CA4B5;">
              <span>Try sample keys:</span>
              <button type="button" class="exam-quick-chip" data-fill-code="CM-401SEC">CM-401SEC</button>
              <button type="button" class="exam-quick-chip" data-fill-code="CM-102PRAC">CM-102PRAC</button>
            </div>
          </div>
        </div>

        <div class="dash-kpi-grid" aria-label="Assessment metrics">
          <button type="button" class="dash-kpi-card" data-ex-tab="assessments">
            <div class="dash-kpi-head">
              <span class="dash-kpi-icon red">${renderIcon('exams', 18)}</span>
              <span class="badge badge-red">Published</span>
            </div>
            <div>
              <div class="dash-kpi-num">${data.exams.length}</div>
              <div class="dash-kpi-label">Available Assessments</div>
            </div>
            <div class="dash-kpi-foot">View Exam List →</div>
          </button>

          <button type="button" class="dash-kpi-card" data-ex-tab="history">
            <div class="dash-kpi-head">
              <span class="dash-kpi-icon">${renderIcon('dashboard', 18)}</span>
              <span class="badge badge-blue">Records</span>
            </div>
            <div>
              <div class="dash-kpi-num">${isStaff ? totalStudentAttempts : data.myAttempts.length}</div>
              <div class="dash-kpi-label">${isStaff ? 'Total Attempts Recorded' : 'Your Exam Attempts'}</div>
            </div>
            <div class="dash-kpi-foot">Open History →</div>
          </button>

          <div class="dash-kpi-card" style="cursor:default;">
            <div class="dash-kpi-head">
              <span class="dash-kpi-icon dark">${renderIcon('admin', 18)}</span>
              <span class="badge badge-neutral">Server Enforced</span>
            </div>
            <div>
              <div class="dash-kpi-num" style="font-size:18px;">Timer &amp; Autosave</div>
              <div class="dash-kpi-label">Single-attempt locks &amp; server expiration</div>
            </div>
            <div class="dash-kpi-foot" style="color:var(--cm-text-muted);">Focus logs = deterrents</div>
          </div>

          <div class="dash-kpi-card" style="cursor:default;">
            <div class="dash-kpi-head">
              <span class="dash-kpi-icon">${renderIcon('whiteboard', 18)}</span>
              <span class="badge badge-blue">Tools</span>
            </div>
            <div>
              <div class="dash-kpi-num" style="font-size:18px;">Scratchpad + Calc</div>
              <div class="dash-kpi-label">Built into distraction-free exam mode</div>
            </div>
            <div class="dash-kpi-foot" style="color:var(--cm-text-muted);">Auto-graded + Manual review</div>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="mtg-tabs-bar">
          <div class="mtg-tab-group" role="tablist" aria-label="Exam sections">
            <button type="button" role="tab" aria-selected="${activeTab === 'assessments'}" class="mtg-tab-btn ${activeTab === 'assessments' ? 'active' : ''}" data-ex-tab="assessments">
              Available Assessments (${data.exams.length})
            </button>
            <button type="button" role="tab" aria-selected="${activeTab === 'history'}" class="mtg-tab-btn ${activeTab === 'history' ? 'active' : ''}" data-ex-tab="history">
              Your Exam History (${data.myAttempts.length})
            </button>
          </div>
          <span style="font-size:12.5px;color:var(--cm-text-muted);">Browser fullscreen &amp; focus logs act as deterrents and cannot guarantee tamper-proof devices.</span>
        </div>

        ${activeTab === 'assessments' ? `
          <div class="exam-card-grid">
            ${data.exams.map((ex) => `
              <article class="exam-item-card">
                <div>
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                      <span class="badge badge-red">${esc(ex.exam_code)}</span>
                      <span class="badge badge-neutral">${ex.duration_minutes} mins</span>
                      ${ex.max_attempts === 1 ? `<span class="badge badge-blue">Single Attempt</span>` : `<span class="badge badge-neutral">${ex.max_attempts} Attempts</span>`}
                    </div>
                    <span style="font-size:12px;font-weight:700;color:var(--cm-text-muted);">${ex.total_points} pts</span>
                  </div>
                  <h2 style="margin:10px 0 4px;font-size:17px;">${esc(ex.title)}</h2>
                  <div style="font-size:12.5px;color:var(--cm-text-muted);margin-bottom:8px;">${esc(ex.course_name)} · ${ex.question_count} questions · Instructor: ${esc(ex.instructor_name)}</div>
                  <p style="margin:0;font-size:13px;color:var(--cm-text-muted);">${esc(ex.description || 'Timed assessment in Celestial Exam Workspace.')}</p>
                </div>
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding-top:10px;border-top:1px solid var(--cm-bg);">
                  <span style="font-size:12px;color:var(--cm-text-muted);">
                    ${isStaff ? `${ex.total_attempts_count} total attempts` : `Your attempts: ${ex.my_attempts_count}/${ex.max_attempts}`}
                  </span>
                  <button type="button" class="btn btn-primary btn-sm" data-open-exam="${esc(ex.id)}">
                    ${isStaff ? 'Manage &amp; Grade' : 'Open Exam Lobby'}
                  </button>
                </div>
              </article>
            `).join('')}
          </div>
        ` : (
          data.myAttempts.length === 0
            ? `<div class="empty-state">You have not started any exams yet. Enter an exam key above or open an assessment to begin.</div>`
            : `<div class="list-stack">
                ${data.myAttempts.map((a) => `
                  <div class="list-row">
                    <div style="min-width:200px;flex:1;">
                      <div style="display:flex;gap:8px;align-items:center;">
                        <span class="badge ${a.status === 'graded' ? 'badge-blue' : a.status === 'in_progress' ? 'badge-red' : 'badge-neutral'}">${esc(a.status.replace(/_/g, ' ').toUpperCase())}</span>
                        <code>${esc(a.exam_code)}</code>
                      </div>
                      <strong style="display:block;margin-top:6px;">${esc(a.exam_title)}</strong>
                      <span style="font-size:12.5px;color:var(--cm-text-muted);">Score: ${a.total_score}/${a.max_score} · ${esc(formatDateTime(a.started_at))}</span>
                    </div>
                    <button type="button" class="btn btn-secondary btn-sm" data-view-att="${esc(a.id)}">Review</button>
                  </div>
                `).join('')}
              </div>`
        )}
      </section>
    `;

    document.getElementById('toggle-create-exam')?.addEventListener('click', () => {
      showCreateModal = true;
      openCreateModal();
    });

    container.querySelectorAll('[data-fill-code]').forEach((b) => {
      b.addEventListener('click', () => {
        document.getElementById('exam-code-input').value = b.getAttribute('data-fill-code');
      });
    });

    container.querySelectorAll('[data-ex-tab]').forEach((b) => {
      b.addEventListener('click', () => { activeTab = b.getAttribute('data-ex-tab'); draw(); });
    });

    document.getElementById('exam-code-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = document.getElementById('exam-code-input').value.trim().toUpperCase();
      try {
        const res = await apiFetch(`/api/exams/lookup?code=${encodeURIComponent(code)}`);
        await openExamDetail(res.exam.id);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    container.querySelectorAll('[data-open-exam]').forEach((btn) => {
      btn.addEventListener('click', () => openExamDetail(btn.getAttribute('data-open-exam')));
    });

    container.querySelectorAll('[data-view-att]').forEach((btn) => {
      btn.addEventListener('click', () => openAttemptReview(btn.getAttribute('data-view-att')));
    });

    if (showCreateModal) openCreateModal();
  }

  draw();
}
