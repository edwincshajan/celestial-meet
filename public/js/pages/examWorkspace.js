import { apiFetch, esc, showToast } from '../api.js';

export async function renderExamWorkspacePage(container, ctx, attemptId) {
  const { navigate } = ctx;
  let boot = null;
  try {
    const raw = sessionStorage.getItem(`cm_attempt_${attemptId}`);
    if (raw) boot = JSON.parse(raw);
  } catch { boot = null; }

  if (!boot) {
    container.innerHTML = `<div class="card"><h2>Exam Session Not Loaded</h2><p>Return to the Exams portal to resume or view your attempt.</p><button class="btn btn-primary" id="ew-back">Back to Exams</button></div>`;
    document.getElementById('ew-back')?.addEventListener('click', () => navigate('/app/exams'));
    return;
  }

  const { attempt, questions, savedAnswers } = boot;
  const answersMap = new Map();
  for (const sa of savedAnswers || []) {
    try { answersMap.set(sa.question_id, JSON.parse(sa.response_json)); } catch { /* ignore */ }
  }

  let currentIdx = 0;
  let saveState = 'Saved';
  let showScratchpad = false;
  let showCalculator = false;
  let scratchpadText = localStorage.getItem(`cm_scratch_${attemptId}`) || '';
  let calcDisplay = '';
  let finished = false;
  let saveTimer = null;

  const expiresMs = Date.parse(attempt.expires_at);

  async function logExamEvent(eventType, details = {}) {
    if (finished) return;
    try {
      await apiFetch(`/api/attempts/${encodeURIComponent(attemptId)}/events`, {
        method: 'POST',
        json: { eventType, details },
      });
    } catch { /* ignore when offline */ }
  }

  const onVisChange = () => {
    logExamEvent(document.hidden ? 'focus_lost' : 'focus_restored', { hidden: document.hidden });
    if (document.hidden && !finished) {
      showToast('Focus change recorded in exam audit log.', 'error');
    }
  };
  const onOffline = () => { saveState = 'Offline — queued'; updateSaveBadge(); logExamEvent('connection_interrupted'); };
  const onOnline = () => { logExamEvent('connection_restored'); flushAnswers(); };

  document.addEventListener('visibilitychange', onVisChange);
  window.addEventListener('offline', onOffline);
  window.addEventListener('online', onOnline);

  function cleanupListeners() {
    clearInterval(timerInt);
    document.removeEventListener('visibilitychange', onVisChange);
    window.removeEventListener('offline', onOffline);
    window.removeEventListener('online', onOnline);
  }

  function updateSaveBadge() {
    const el = document.getElementById('exam-save-status');
    if (el) el.textContent = saveState;
  }

  async function flushAnswers() {
    if (finished) return;
    saveState = 'Saving…';
    updateSaveBadge();
    try {
      const payload = [...answersMap.entries()].map(([questionId, response]) => ({ questionId, response }));
      await apiFetch(`/api/attempts/${encodeURIComponent(attemptId)}/answers`, {
        method: 'PUT',
        json: { answers: payload },
      });
      saveState = `Saved at ${new Date().toLocaleTimeString()}`;
      updateSaveBadge();
    } catch (err) {
      if (err.code === 'ATTEMPT_EXPIRED') {
        await submitExam(true);
        return;
      }
      saveState = 'Save paused (offline)';
      updateSaveBadge();
    }
  }

  function scheduleAutosave() {
    saveState = 'Unsaved changes…';
    updateSaveBadge();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushAnswers, 600);
  }

  let isSubmitting = false;

  async function submitExam(autoExpired = false) {
    if (finished || isSubmitting) return;
    isSubmitting = true;
    clearTimeout(saveTimer);
    const activeFreeText = document.getElementById('free-text-ans');
    const currentQuestion = questions[currentIdx];
    if (activeFreeText && currentQuestion && (currentQuestion.type === 'short_answer' || currentQuestion.type === 'essay')) {
      answersMap.set(currentQuestion.id, activeFreeText.value);
    }
    try {
      await flushAnswers().catch(() => {});
      finished = true;
      cleanupListeners();
      const res = await apiFetch(`/api/attempts/${encodeURIComponent(attemptId)}/submit`, { method: 'POST', json: {} });
      sessionStorage.removeItem(`cm_attempt_${attemptId}`);
      const fin = res.attempt;
      let reviewData = null;
      try {
        reviewData = await apiFetch(`/api/attempts/${encodeURIComponent(attemptId)}`);
      } catch { /* ignore */ }
      const totalPts = Number(fin.total_score ?? fin.objective_score ?? 0);
      const maxPts = Math.max(1, Number(fin.max_score || 0));
      const pct = Math.round((totalPts / maxPts) * 100);
      container.innerHTML = `
        <div class="card" style="max-width:740px;margin:28px auto;padding:28px;">
          <div style="text-align:center;">
            <span class="badge ${autoExpired ? 'badge-red' : 'badge-blue'}">${autoExpired ? 'TIME EXPIRED — AUTO-PUBLISHED' : 'INSTANT RESULT PUBLISHED'}</span>
            <h1 style="margin:12px 0 6px;">${fin.status === 'graded' ? `Score: ${totalPts} / ${fin.max_score} (${pct}%)` : `Objective Score: ${fin.objective_score} / ${fin.max_score}`}</h1>
            <p style="color:var(--cm-text-muted);margin:0;">
              ${fin.status === 'submitted'
                ? 'Objective answers graded immediately. Written answers are queued for instructor review.'
                : 'Your final result is published below immediately.'}
            </p>
          </div>
          <div class="stats-grid" style="margin:20px 0;">
            <div class="stat-card"><div class="stat-label">Result Status</div><div class="stat-value" style="font-size:19px;">${esc(fin.status === 'graded' ? 'PUBLISHED' : fin.status.toUpperCase())}</div></div>
            <div class="stat-card"><div class="stat-label">Auto-Graded Score</div><div class="stat-value">${fin.objective_score} / ${fin.max_score}</div></div>
            <div class="stat-card"><div class="stat-label">Percentage</div><div class="stat-value">${pct}%</div></div>
          </div>
          ${reviewData?.items?.length ? `
            <div class="list-stack" style="margin:16px 0 22px;text-align:left;">
              ${reviewData.items.map((it) => `
                <div class="list-row" style="align-items:flex-start;">
                  <div style="flex:1;min-width:0;">
                    <strong>Q${it.position}. ${esc(it.prompt)}</strong>
                    <div style="font-size:12.5px;color:var(--cm-text-muted);margin-top:4px;">
                      Your answer: <strong>${esc(
                        it.response === null || it.response === undefined || it.response === ''
                          ? '(No answer submitted)'
                          : typeof it.response === 'number' && it.options?.[it.response]
                            ? it.options[it.response]
                            : typeof it.response === 'string'
                              ? it.response
                              : JSON.stringify(it.response)
                      )}</strong>
                      ${it.correctAnswer !== undefined && it.correctAnswer !== null && it.type === 'multiple_choice'
                        ? ` · Correct: <strong>${esc(it.options[it.correctAnswer] ?? String(it.correctAnswer))}</strong>`
                        : ''}
                    </div>
                  </div>
                  <span class="badge ${it.isCorrect === 1 ? 'badge-blue' : it.isCorrect === 0 ? 'badge-red' : 'badge-neutral'}">
                    ${it.pointsAwarded !== null && it.pointsAwarded !== undefined ? `${it.pointsAwarded}/${it.points} pts` : `${it.points} pts`}
                  </span>
                </div>
              `).join('')}
            </div>
          ` : ''}
          <div style="text-align:center;">
            <button type="button" class="btn btn-primary cm-pill-btn" id="done-exam-btn">Return to Exams Portal</button>
          </div>
        </div>
      `;
      document.getElementById('done-exam-btn')?.addEventListener('click', () => navigate('/app/exams'));
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function formatCountdown() {
    const remMs = Math.max(0, expiresMs - Date.now());
    const mins = Math.floor(remMs / 60_000);
    const secs = Math.floor((remMs % 60_000) / 1000);
    return {
      text: `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`,
      urgent: remMs < 120_000,
      remMs,
    };
  }

  const timerInt = setInterval(() => {
    const { text, urgent, remMs } = formatCountdown();
    const el = document.getElementById('exam-countdown');
    if (el) {
      el.textContent = text;
      el.classList.toggle('urgent', urgent);
    }
    if (remMs <= 0 && !finished) {
      submitExam(true);
    }
  }, 1000);

  function draw() {
    const q = questions[currentIdx];
    const currentAns = answersMap.get(q.id);
    const initialTimer = formatCountdown();

    container.innerHTML = `
      <div class="exam-workspace-bar">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <button type="button" class="call-btn" id="btn-exit-exam" style="padding:6px 10px;">← Exit</button>
          <span class="badge badge-red">EXAM MODE</span>
          <strong>Q${currentIdx + 1}/${questions.length}</strong>
          <span id="exam-save-status" style="font-size:12px;color:#AEB6C4;">${esc(saveState)}</span>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <button type="button" class="call-btn" id="btn-fs" style="padding:7px 11px;">Fullscreen</button>
          <button type="button" class="call-btn ${showScratchpad ? 'active-blue' : ''}" id="btn-scratch" style="padding:7px 11px;">Scratchpad</button>
          <button type="button" class="call-btn ${showCalculator ? 'active-blue' : ''}" id="btn-calc" style="padding:7px 11px;">Calculator</button>
          <div id="exam-countdown" class="exam-timer ${initialTimer.urgent ? 'urgent' : ''}">${initialTimer.text}</div>
          <button type="button" class="btn btn-danger btn-sm" id="btn-submit-exam">Submit Exam</button>
        </div>
      </div>

      <div class="exam-split">
        <section class="card" style="padding:28px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
            <span class="badge badge-neutral">${esc(q.type.replace('_', ' ').toUpperCase())}</span>
            <span style="font-size:13px;font-weight:700;">${q.points} points</span>
          </div>
          <h2 style="margin:0 0 18px;font-size:19px;line-height:1.45;">${esc(q.prompt)}</h2>

          <div id="q-input-area" class="list-stack">
            ${q.type === 'multiple_choice' ? q.options.map((opt, idx) => `
              <label class="list-row" style="cursor:pointer;justify-content:flex-start;">
                <input type="radio" name="mc_opt" value="${idx}" ${Number(currentAns) === idx ? 'checked' : ''} style="accent-color:var(--cm-blue);" />
                <span>${esc(opt)}</span>
              </label>
            `).join('') : ''}

            ${q.type === 'multi_select' ? q.options.map((opt, idx) => {
              const checked = Array.isArray(currentAns) && currentAns.includes(idx);
              return `
                <label class="list-row" style="cursor:pointer;justify-content:flex-start;">
                  <input type="checkbox" class="ms_opt" value="${idx}" ${checked ? 'checked' : ''} style="accent-color:var(--cm-blue);" />
                  <span>${esc(opt)}</span>
                </label>
              `;
            }).join('') : ''}

            ${q.type === 'short_answer' || q.type === 'essay' ? `
              <textarea id="free-text-ans" class="textarea" style="min-height:${q.type === 'essay' ? '220px' : '120px'};" placeholder="Type your response here (autosaved automatically)…">${esc(typeof currentAns === 'string' ? currentAns : '')}</textarea>
            ` : ''}
          </div>

          <div style="display:flex;justify-content:space-between;margin-top:24px;padding-top:16px;border-top:1px solid var(--cm-border);">
            <button type="button" class="btn btn-secondary" id="prev-q" ${currentIdx === 0 ? 'disabled' : ''}>← Previous</button>
            <button type="button" class="btn btn-primary" id="next-q" ${currentIdx === questions.length - 1 ? 'disabled' : ''}>Next →</button>
          </div>
        </section>

        <aside class="list-stack">
          <div class="card">
            <h3 style="margin:0 0 10px;font-size:15px;">Questions</h3>
            <div class="q-pill-grid">
              ${questions.map((item, idx) => {
                const answered = answersMap.has(item.id) && answersMap.get(item.id) !== '' && answersMap.get(item.id) !== null;
                return `<button type="button" class="q-pill ${idx === currentIdx ? 'current' : answered ? 'answered' : ''}" data-jump-q="${idx}">${idx + 1}</button>`;
              }).join('')}
            </div>
          </div>

          ${showScratchpad ? `
            <div class="card">
              <h3 style="margin:0 0 8px;font-size:15px;">Student Scratchpad</h3>
              <textarea id="scratchpad-area" class="textarea" style="min-height:150px;" placeholder="Local rough notes (not graded)…">${esc(scratchpadText)}</textarea>
            </div>
          ` : ''}

          ${showCalculator ? `
            <div class="card">
              <h3 style="margin:0 0 8px;font-size:15px;">Calculator</h3>
              <input id="calc-screen" class="input" style="font-family:var(--cm-mono);text-align:right;margin-bottom:8px;" value="${esc(calcDisplay)}" placeholder="0" />
              <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;">
                ${['7','8','9','/','4','5','6','*','1','2','3','-','0','.','C','+'].map((k) => `<button type="button" class="btn btn-secondary btn-sm" data-calc="${k}">${k}</button>`).join('')}
              </div>
              <button type="button" class="btn btn-primary btn-sm" style="width:100%;margin-top:6px;" id="calc-eq">=</button>
            </div>
          ` : ''}

          <div class="card-soft-red" style="font-size:12px;">
            <strong>Integrity Note:</strong> Focus changes and fullscreen exits are logged as audit signals. Browser controls are deterrents and do not guarantee tamper-proof hardware.
          </div>
        </aside>
      </div>
    `;

    // Bind question inputs
    container.querySelectorAll('input[name="mc_opt"]').forEach((r) => {
      r.addEventListener('change', () => {
        answersMap.set(q.id, Number(r.value));
        scheduleAutosave();
      });
    });

    container.querySelectorAll('.ms_opt').forEach(() => {
      const box = document.getElementById('q-input-area');
      box.onchange = () => {
        const selected = [...container.querySelectorAll('.ms_opt:checked')].map((c) => Number(c.value));
        answersMap.set(q.id, selected);
        scheduleAutosave();
      };
    });

    document.getElementById('free-text-ans')?.addEventListener('input', (e) => {
      answersMap.set(q.id, e.target.value);
      scheduleAutosave();
    });

    document.getElementById('prev-q')?.addEventListener('click', () => { if (currentIdx > 0) { currentIdx--; draw(); } });
    document.getElementById('next-q')?.addEventListener('click', () => { if (currentIdx < questions.length - 1) { currentIdx++; draw(); } });
    container.querySelectorAll('[data-jump-q]').forEach((b) => {
      b.addEventListener('click', () => { currentIdx = Number(b.getAttribute('data-jump-q')); draw(); });
    });

    document.getElementById('btn-fs')?.addEventListener('click', async () => {
      try {
        if (!document.fullscreenElement) {
          await document.documentElement.requestFullscreen();
          logExamEvent('fullscreen_entered');
        } else {
          await document.exitFullscreen();
          logExamEvent('fullscreen_exited');
        }
      } catch { /* ignore */ }
    });

    document.getElementById('btn-exit-exam')?.addEventListener('click', async () => {
      await flushAnswers().catch(() => {});
      cleanupListeners();
      navigate('/app/exams');
    });

    document.getElementById('btn-scratch')?.addEventListener('click', () => {
      showScratchpad = !showScratchpad;
      draw();
    });
    document.getElementById('btn-calc')?.addEventListener('click', () => {
      showCalculator = !showCalculator;
      draw();
    });

    document.getElementById('scratchpad-area')?.addEventListener('input', (e) => {
      scratchpadText = e.target.value;
      localStorage.setItem(`cm_scratch_${attemptId}`, scratchpadText);
    });

    container.querySelectorAll('[data-calc]').forEach((b) => {
      b.addEventListener('click', () => {
        const k = b.getAttribute('data-calc');
        if (k === 'C') calcDisplay = '';
        else calcDisplay += k;
        document.getElementById('calc-screen').value = calcDisplay;
      });
    });
    document.getElementById('calc-eq')?.addEventListener('click', () => {
      const raw = document.getElementById('calc-screen').value;
      if (/^[0-9+\-*/().\s]+$/.test(raw)) {
        try {
          calcDisplay = String(Function(`"use strict"; return (${raw})`)());
          document.getElementById('calc-screen').value = calcDisplay;
        } catch { calcDisplay = 'Err'; }
      }
    });

    document.getElementById('btn-submit-exam')?.addEventListener('click', () => {
      document.getElementById('exam-submit-modal')?.remove();
      const dlg = document.createElement('div');
      dlg.id = 'exam-submit-modal';
      dlg.className = 'modal-backdrop';
      dlg.innerHTML = `
        <div class="modal-card" style="max-width:440px;" role="dialog" aria-modal="true" aria-labelledby="ex-sub-title">
          <span class="badge badge-red">FINAL SUBMISSION</span>
          <h2 id="ex-sub-title" style="margin:10px 0 6px;font-size:20px;">Submit your exam now?</h2>
          <p style="margin:0 0 18px;font-size:13.5px;color:var(--cm-text-muted);">Once submitted, your answers are locked and auto-graded results will appear immediately.</p>
          <div style="display:flex;justify-content:flex-end;gap:10px;">
            <button type="button" class="btn btn-secondary" id="ex-sub-cancel">Review Answers</button>
            <button type="button" class="btn btn-danger" id="ex-sub-confirm">Confirm &amp; Submit</button>
          </div>
        </div>
      `;
      document.body.appendChild(dlg);
      dlg.querySelector('#ex-sub-cancel')?.addEventListener('click', () => dlg.remove());
      dlg.querySelector('#ex-sub-confirm')?.addEventListener('click', () => {
        dlg.remove();
        submitExam(false);
      });
    });
  }

  draw();
}
