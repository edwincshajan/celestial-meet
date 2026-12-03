import { apiFetch, esc, formatBytes, showToast } from '../api.js';
import { renderIcon } from '../components/logo.js';

export async function renderLibraryPage(container, ctx) {
  const { user, query } = ctx;
  const isStaff = user.role === 'instructor' || user.role === 'admin';

  let searchQuery = '';
  let category = query?.get('category') || 'all';
  let bookmarkedOnly = false;
  let allResources = [];
  let resources = [];
  let activeResource = null;
  let isFullPreview = false;
  let showUploadModal = false;
  let readerVeiled = false;
  let veilReason = '';
  let activeProtectionCleanup = null;

  function cleanupProtections() {
    if (activeProtectionCleanup) {
      activeProtectionCleanup();
      activeProtectionCleanup = null;
    }
  }

  function isProtectedNote(r) {
    return Boolean(r && (Number(r.allow_download) === 0 || Number(r.prevent_screenshot_deterrent) === 1));
  }

  async function loadLibrary() {
    const params = new URLSearchParams();
    if (searchQuery) params.set('q', searchQuery);
    if (category !== 'all') params.set('category', category);
    if (bookmarkedOnly) params.set('bookmarked', '1');

    const [filteredData, fullData] = await Promise.all([
      apiFetch(`/api/library?${params.toString()}`),
      (searchQuery || category !== 'all' || bookmarkedOnly) ? apiFetch('/api/library') : Promise.resolve(null),
    ]);
    resources = filteredData.resources;
    allResources = fullData ? fullData.resources : filteredData.resources;

    if (activeResource) {
      activeResource = resources.find((r) => r.id === activeResource.id) || allResources.find((r) => r.id === activeResource.id) || null;
    }
    draw();
  }

  function renderMarkdownPreview(md) {
    return esc(md || '')
      .replace(/^### (.+)$/gm, '<h4 style="margin:18px 0 6px;">$1</h4>')
      .replace(/^## (.+)$/gm, '<h3 style="margin:22px 0 8px;">$1</h3>')
      .replace(/^# (.+)$/gm, '<h2 style="margin:0 0 12px;font-size:22px;">$1</h2>')
      .replace(/^> (.+)$/gm, '<blockquote style="margin:12px 0;padding:10px 14px;border-left:3px solid var(--cm-blue);background:var(--cm-blue-soft);border-radius:6px;">$1</blockquote>')
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code style="background:#EEF1F6;padding:2px 6px;border-radius:4px;font-size:0.9em;">$1</code>')
      .replace(/\n/g, '<br/>');
  }

  function triggerVeil(reason, resourceId) {
    if (readerVeiled) return;
    readerVeiled = true;
    veilReason = reason;
    apiFetch(`/api/library/${encodeURIComponent(resourceId)}/deterrent-event`, {
      method: 'POST',
      json: { trigger: reason },
    }).catch(() => {});
    document.querySelectorAll('.js-protected-body').forEach((el) => el.classList.add('veiled'));
    document.querySelectorAll('.js-protected-reason').forEach((el) => { el.textContent = reason; });
    document.querySelectorAll('.js-protected-shield').forEach((el) => { el.style.display = 'flex'; });
  }

  function clearVeil() {
    readerVeiled = false;
    veilReason = '';
    document.querySelectorAll('.js-protected-body').forEach((el) => el.classList.remove('veiled'));
    document.querySelectorAll('.js-protected-shield').forEach((el) => { el.style.display = 'none'; });
  }

  function attachProtectionListeners(res) {
    cleanupProtections();
    if (!isProtectedNote(res)) return;

    const onKeyDown = (e) => {
      if (!document.querySelector('.js-protected-body')) {
        cleanupProtections();
        return;
      }
      const key = (e.key || '').toLowerCase();
      const mod = e.metaKey || e.ctrlKey;
      const isPrintScreen = e.key === 'PrintScreen' || e.code === 'PrintScreen';
      const isMacShot = e.metaKey && e.shiftKey && ['3', '4', '5'].includes(key);
      const isWinSnip = e.metaKey && e.shiftKey && key === 's';
      const isCopyOrSaveOrPrint = mod && ['c', 'x', 's', 'p', 'u'].includes(key);

      if (isPrintScreen || isMacShot || isWinSnip) {
        e.preventDefault();
        triggerVeil('Screen capture shortcut detected. Protected note content has been hidden.', res.id);
        showToast('Screen capture is not allowed on protected digital notes.', 'error');
      } else if (isCopyOrSaveOrPrint) {
        e.preventDefault();
        showToast('Copying, saving, and printing are disabled for protected digital notes.', 'error');
      }
    };

    const onVisibility = () => {
      if (!document.querySelector('.js-protected-body')) {
        cleanupProtections();
        return;
      }
      if (document.hidden) {
        triggerVeil('Tab focus lost. Protected note content is hidden until you resume.', res.id);
      }
    };

    const onBlur = () => {
      if (!document.querySelector('.js-protected-body')) {
        cleanupProtections();
        return;
      }
      triggerVeil('Window lost focus (screen capture / external app switch deterrent).', res.id);
    };

    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);

    activeProtectionCleanup = () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
    };
  }

  function closeUploadModal() {
    showUploadModal = false;
    document.getElementById('lib-upload-modal')?.remove();
  }

  function openUploadModal() {
    document.getElementById('lib-upload-modal')?.remove();
    if (!showUploadModal || !isStaff) return;

    const backdrop = document.createElement('div');
    backdrop.id = 'lib-upload-modal';
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `
      <div class="modal-card" style="max-width:660px;" role="dialog" aria-modal="true" aria-labelledby="lib-up-title">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
          <div>
            <span class="badge badge-blue">Private Repository</span>
            <h2 id="lib-up-title" style="margin:6px 0 0;font-size:20px;">Publish Library Resource</h2>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="close-lib-modal" aria-label="Close">✕</button>
        </div>
        <form id="lib-upload-form" class="form-grid">
          <div class="form-row">
            <div class="field">
              <label for="lib-title">Title</label>
              <input id="lib-title" class="input" required minlength="2" placeholder="Operating Systems Lecture Notes" />
            </div>
            <div class="field">
              <label for="lib-author">Author</label>
              <input id="lib-author" class="input" value="${esc(user.name)}" />
            </div>
          </div>
          <div class="form-row">
            <div class="field">
              <label for="lib-cat">Category</label>
              <select id="lib-cat" class="select">
                <option value="material">Digital Notes / Material</option>
                <option value="book">Book</option>
                <option value="guide">Guide</option>
                <option value="course">Course</option>
              </select>
            </div>
            <div class="field">
              <label for="lib-sub">Subject</label>
              <input id="lib-sub" class="input" value="Computer Science" />
            </div>
            <div class="field">
              <label for="lib-vis">Visibility</label>
              <select id="lib-vis" class="select">
                <option value="all">All Users</option>
                <option value="instructors_only">Instructors &amp; Admins Only</option>
              </select>
            </div>
          </div>
          <div class="field">
            <label for="lib-desc">Summary</label>
            <input id="lib-desc" class="input" placeholder="Short description of this resource" />
          </div>
          <div class="field">
            <label for="lib-md">Reader Content (Markdown / Text)</label>
            <textarea id="lib-md" class="textarea" placeholder="# Chapter 1..."></textarea>
          </div>
          <div class="card" style="background:var(--cm-bg);padding:12px;">
            <strong style="font-size:12.5px;display:block;margin-bottom:8px;">Protection Controls</strong>
            <div style="display:flex;gap:18px;flex-wrap:wrap;">
              <label class="checkbox-row"><input type="checkbox" id="lib-no-dl" checked /> Disable File Download (View-Only Digital Note)</label>
              <label class="checkbox-row"><input type="checkbox" id="lib-no-shot" checked /> Enable Screenshot &amp; Copy Deterrent</label>
            </div>
          </div>
          <div class="field">
            <label for="lib-file">Optional Private Attachment (PDF, TXT, PNG, JPG ≤10MB)</label>
            <input id="lib-file" class="input" type="file" accept=".pdf,.txt,.md,.png,.jpg,.jpeg" />
          </div>
          <div style="display:flex;justify-content:flex-end;gap:10px;">
            <button type="button" class="btn btn-secondary" id="cancel-lib-modal">Cancel</button>
            <button type="submit" class="btn btn-primary">Save to Private Library</button>
          </div>
        </form>
      </div>
    `;
    document.body.appendChild(backdrop);

    const close = () => { document.removeEventListener('keydown', onEsc); closeUploadModal(); };
    const onEsc = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onEsc);
    backdrop.querySelector('#close-lib-modal').addEventListener('click', close);
    backdrop.querySelector('#cancel-lib-modal').addEventListener('click', close);
    backdrop.addEventListener('click', (ev) => { if (ev.target === backdrop) close(); });

    backdrop.querySelector('#lib-upload-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fileInput = backdrop.querySelector('#lib-file');
      let fileBase64 = '';
      let fileName = '';
      let mimeType = '';
      if (fileInput.files && fileInput.files[0]) {
        const file = fileInput.files[0];
        fileName = file.name;
        mimeType = file.type || 'application/octet-stream';
        fileBase64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            const result = String(reader.result || '');
            resolve(result.includes(',') ? result.split(',')[1] : result);
          };
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
      }
      const noDownload = backdrop.querySelector('#lib-no-dl').checked;
      const noScreenshot = backdrop.querySelector('#lib-no-shot').checked;
      await apiFetch('/api/library', {
        method: 'POST',
        json: {
          title: backdrop.querySelector('#lib-title').value,
          author: backdrop.querySelector('#lib-author').value,
          category: backdrop.querySelector('#lib-cat').value,
          subject: backdrop.querySelector('#lib-sub').value,
          visibility: backdrop.querySelector('#lib-vis').value,
          description: backdrop.querySelector('#lib-desc').value,
          contentMarkdown: backdrop.querySelector('#lib-md').value,
          allowDownload: !noDownload,
          preventScreenshotDeterrent: noScreenshot,
          fileBase64,
          fileName,
          mimeType,
        },
      });
      close();
      showToast('Resource published to Digital Library.');
      await loadLibrary();
    });
  }

  function closeFullPreviewModal() {
    document.getElementById('full-preview-modal')?.remove();
    isFullPreview = false;
  }

  function renderFullPreviewModal() {
    document.getElementById('full-preview-modal')?.remove();
    if (!isFullPreview || !activeResource) return;

    const prot = isProtectedNote(activeResource);
    const modal = document.createElement('div');
    modal.id = 'full-preview-modal';
    modal.className = 'full-preview-backdrop';
    modal.innerHTML = `
      <div class="full-preview-dialog ${prot ? 'is-protected' : ''}" role="dialog" aria-modal="true" aria-labelledby="fp-title">
        <div class="full-preview-header">
          <div style="min-width:0;">
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <span class="badge badge-blue">${esc(activeResource.category[0].toUpperCase() + activeResource.category.slice(1))}</span>
              ${activeResource.is_sample ? `<span class="badge badge-neutral">Sample Content</span>` : ''}
              ${prot ? `<span class="badge badge-red">View-Only · No Download · Capture Deterred</span>` : ''}
            </div>
            <h2 id="fp-title" style="margin:6px 0 0;font-size:18px;color:#fff;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(activeResource.title)}</h2>
            <div style="font-size:12px;color:#9CA4B5;">By ${esc(activeResource.author)} · ${esc(activeResource.subject)}</div>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-shrink:0;">
            <button type="button" class="btn btn-secondary btn-sm" id="fp-bmk-btn">${activeResource.is_bookmarked ? '★ Saved' : '☆ Bookmark'}</button>
            ${activeResource.file_name && !prot ? `<a class="btn btn-primary btn-sm" href="/api/library/${encodeURIComponent(activeResource.id)}/file">Download</a>` : ''}
            <button type="button" class="btn btn-danger btn-sm" id="fp-close-btn">Close Preview</button>
          </div>
        </div>

        <div style="position:relative;flex:1;min-height:0;display:flex;flex-direction:column;">
          <div class="full-preview-body js-protected-body ${prot ? 'is-protected' : ''} ${prot && readerVeiled ? 'veiled' : ''}" id="fp-body">
            <div style="max-width:780px;margin:0 auto;">
              ${activeResource.content_markdown ? renderMarkdownPreview(activeResource.content_markdown) : '<p>No inline preview available.</p>'}
            </div>
          </div>
          ${prot ? `
            <div class="protected-watermark" aria-hidden="true">
              PROTECTED · ${esc(user.name)} (${esc(user.email)}) · NO DOWNLOAD
            </div>
            <div class="protected-shield js-protected-shield" style="display:${readerVeiled ? 'flex' : 'none'};">
              <span class="badge badge-red">Protected Digital Note Hidden</span>
              <p class="js-protected-reason" style="margin:0;font-size:14px;max-width:400px;">${esc(veilReason || 'Window focus changed or screen capture key detected.')}</p>
              <button type="button" class="btn btn-primary btn-sm js-resume-protected">Resume Protected Reading</button>
            </div>
          ` : ''}
        </div>

        <div class="full-preview-footer">
          <form id="fp-progress-form" style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;flex:1;">
            <label for="fp-prog-range" style="font-size:13px;font-weight:600;white-space:nowrap;">
              Progress: <span id="fp-prog-val">${activeResource.progress_percent}%</span>
            </label>
            <input id="fp-prog-range" type="range" min="0" max="100" value="${activeResource.progress_percent}" style="accent-color:var(--cm-blue);width:140px;" />
            <input id="fp-prog-note" class="input" style="flex:1;min-width:180px;max-width:340px;" value="${esc(activeResource.last_note || '')}" placeholder="Study note…" />
            <button type="submit" class="btn btn-primary btn-sm">Save Progress</button>
          </form>
          ${prot ? `<span style="font-size:11.5px;color:var(--cm-red);font-weight:600;">No Download · Copy/Print Blocked · Capture Deterred</span>` : ''}
        </div>
      </div>
    `;

    document.body.appendChild(modal);

    if (prot) {
      const fpBody = document.getElementById('fp-body');
      ['contextmenu', 'copy', 'cut', 'dragstart', 'selectstart'].forEach((evt) => {
        fpBody?.addEventListener(evt, (e) => {
          e.preventDefault();
          if (evt === 'copy' || evt === 'cut') {
            showToast('Copying is disabled on protected digital notes.', 'error');
          }
        });
      });
      modal.querySelector('.js-resume-protected')?.addEventListener('click', clearVeil);
    }

    const closeAll = () => {
      document.removeEventListener('keydown', onEsc);
      closeFullPreviewModal();
      draw();
    };
    const onEsc = (e) => { if (e.key === 'Escape') closeAll(); };
    document.addEventListener('keydown', onEsc);

    document.getElementById('fp-close-btn')?.addEventListener('click', closeAll);
    modal.addEventListener('click', (ev) => { if (ev.target === modal) closeAll(); });

    document.getElementById('fp-bmk-btn')?.addEventListener('click', async () => {
      const res = await apiFetch(`/api/library/${encodeURIComponent(activeResource.id)}/bookmark`, { method: 'POST', json: {} });
      showToast(res.bookmarked ? 'Added to bookmarks.' : 'Removed from bookmarks.');
      await loadLibrary();
    });

    document.getElementById('fp-prog-range')?.addEventListener('input', (e) => {
      document.getElementById('fp-prog-val').textContent = `${e.target.value}%`;
    });

    document.getElementById('fp-progress-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await apiFetch(`/api/library/${encodeURIComponent(activeResource.id)}/progress`, {
        method: 'PUT',
        json: {
          progressPercent: Number(document.getElementById('fp-prog-range').value),
          lastNote: document.getElementById('fp-prog-note').value,
        },
      });
      showToast('Reading progress saved.');
      await loadLibrary();
    });
  }

  function draw() {
    cleanupProtections();
    const activeProtected = isProtectedNote(activeResource);
    const totalCount = allResources.length;
    const protectedCount = allResources.filter(isProtectedNote).length;
    const bookmarkedCount = allResources.filter((r) => r.is_bookmarked).length;
    const avgProgress = totalCount > 0
      ? Math.round(allResources.reduce((acc, r) => acc + Number(r.progress_percent || 0), 0) / totalCount)
      : 0;

    container.innerHTML = `
      <section class="lib-hero-grid" aria-label="Digital Library Command Header">
        <div class="dash-banner" style="border-top:3px solid var(--cm-blue);">
          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
              <span class="badge badge-blue">CURATED KNOWLEDGE REPOSITORY</span>
              ${isStaff ? `<button type="button" class="btn btn-primary btn-sm" id="lib-toggle-upload">+ Add Learning Material</button>` : ''}
            </div>
            <h1>Digital Library</h1>
            <p style="margin:0;color:#AEB6C4;font-size:14px;">
              Search books, study guides, course modules, and view-only protected digital notes with full-page preview.
            </p>
          </div>

          <div class="lib-dark-search">
            <form id="lib-search-form" style="display:flex;gap:8px;flex-wrap:wrap;">
              <input id="lib-search" class="lib-dark-input" placeholder="Search titles, authors, or subjects…" value="${esc(searchQuery)}" aria-label="Search library" />
              <button type="submit" class="btn btn-primary btn-sm">Search Library</button>
              ${searchQuery ? `<button type="button" class="btn btn-secondary btn-sm" id="lib-clear-search">Clear</button>` : ''}
            </form>
          </div>
        </div>

        <div class="dash-kpi-grid" aria-label="Library metrics">
          <button type="button" class="dash-kpi-card" data-lib-cat="all">
            <div class="dash-kpi-head">
              <span class="dash-kpi-icon">${renderIcon('library', 18)}</span>
              <span class="badge badge-blue">Collection</span>
            </div>
            <div>
              <div class="dash-kpi-num">${totalCount}</div>
              <div class="dash-kpi-label">Total Library Items</div>
            </div>
            <div class="dash-kpi-foot">Show All →</div>
          </button>

          <button type="button" class="dash-kpi-card" data-lib-cat="protected_notes">
            <div class="dash-kpi-head">
              <span class="dash-kpi-icon red">${renderIcon('admin', 18)}</span>
              <span class="badge badge-red">No Download</span>
            </div>
            <div>
              <div class="dash-kpi-num">${protectedCount}</div>
              <div class="dash-kpi-label">Protected Digital Notes</div>
            </div>
            <div class="dash-kpi-foot" style="color:var(--cm-red);">Open Protected Notes →</div>
          </button>

          <button type="button" class="dash-kpi-card" id="lib-kpi-bmk">
            <div class="dash-kpi-head">
              <span class="dash-kpi-icon dark">${renderIcon('exams', 18)}</span>
              <span class="badge badge-neutral">Saved</span>
            </div>
            <div>
              <div class="dash-kpi-num">${bookmarkedCount}</div>
              <div class="dash-kpi-label">Bookmarked Items</div>
            </div>
            <div class="dash-kpi-foot">${bookmarkedOnly ? 'Showing Bookmarks' : 'Filter Bookmarks →'}</div>
          </button>

          <div class="dash-kpi-card" style="cursor:default;">
            <div class="dash-kpi-head">
              <span class="dash-kpi-icon">${renderIcon('dashboard', 18)}</span>
              <span class="badge badge-neutral">Study Tracker</span>
            </div>
            <div>
              <div class="dash-kpi-num">${avgProgress}%</div>
              <div class="dash-kpi-label">Avg. Reading Progress</div>
            </div>
            <div class="dash-kpi-foot" style="color:var(--cm-text-muted);">Synced per user</div>
          </div>
        </div>
      </section>

      <div class="card" style="margin-bottom:18px;padding:12px 16px;display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;">
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          ${[
            { id: 'all', label: 'All' },
            { id: 'protected_notes', label: 'Digital Notes (Protected)' },
            { id: 'book', label: 'Books' },
            { id: 'guide', label: 'Guides' },
            { id: 'course', label: 'Courses' },
            { id: 'material', label: 'Materials' },
          ].map((c) => `
            <button type="button" class="btn btn-sm ${category === c.id ? (c.id === 'protected_notes' ? 'btn-danger' : 'btn-primary') : 'btn-secondary'}" data-lib-cat="${c.id}">
              ${c.label}
            </button>
          `).join('')}
        </div>
        <div style="display:flex;align-items:center;gap:14px;">
          <label class="checkbox-row">
            <input type="checkbox" id="lib-bmk-only" ${bookmarkedOnly ? 'checked' : ''} /> Bookmarked Only
          </label>
          <span style="font-size:12.5px;color:var(--cm-text-muted);font-weight:600;">Showing ${resources.length}</span>
        </div>
      </div>

      <div class="grid-2" style="align-items:start;">
        <section class="list-stack">
          ${resources.length === 0 ? `<div class="empty-state">No library items match your filter.</div>` : resources.map((r) => {
            const prot = isProtectedNote(r);
            return `
              <article class="card" style="padding:18px;border-color:${activeResource?.id === r.id ? 'var(--cm-blue)' : 'var(--cm-border)'};">
                <div style="display:flex;justify-content:space-between;align-items:start;gap:8px;">
                  <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    <span class="badge badge-blue">${esc(r.category[0].toUpperCase() + r.category.slice(1))}</span>
                    <span class="badge badge-neutral">${esc(r.subject)}</span>
                    ${r.is_sample ? `<span class="badge badge-neutral">Sample Content</span>` : ''}
                    ${prot ? `<span class="badge badge-red">No Download · Protected</span>` : ''}
                  </div>
                  <button type="button" class="btn btn-ghost btn-sm" data-bmk-id="${esc(r.id)}" aria-label="Toggle bookmark">
                    ${r.is_bookmarked ? '★ Saved' : '☆ Bookmark'}
                  </button>
                </div>
                <h2 style="margin:10px 0 4px;font-size:16.5px;">${esc(r.title)}</h2>
                <div style="font-size:12.5px;color:var(--cm-text-muted);margin-bottom:8px;">By ${esc(r.author)} · Reading Progress: ${r.progress_percent}%</div>
                <div class="dash-progress-track" style="margin-bottom:10px;"><div class="dash-progress-fill" style="width:${r.progress_percent}%;"></div></div>
                <p style="margin:0 0 12px;font-size:13.5px;color:var(--cm-text-muted);">${esc(r.description)}</p>
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                  <button type="button" class="btn btn-primary btn-sm" data-full-res="${esc(r.id)}">${prot ? 'Open Full Preview' : 'Full Preview'}</button>
                  <button type="button" class="btn btn-secondary btn-sm" data-open-res="${esc(r.id)}">Side Reader</button>
                  ${r.file_name && Number(r.allow_download) !== 0
                    ? `<a class="btn btn-secondary btn-sm" href="/api/library/${encodeURIComponent(r.id)}/file">Download (${formatBytes(r.size_bytes)})</a>`
                    : prot
                      ? `<span style="font-size:12px;color:var(--cm-red);font-weight:600;">View-Only Mode</span>`
                      : ''}
                </div>
              </article>
            `;
          }).join('')}
        </section>

        <section class="card" style="position:sticky;top:76px;">
          ${!activeResource ? `
            <div class="empty-state" style="border:none;">
              <strong>Select a resource</strong>
              <p style="margin:6px 0 0;">Click <strong>Open Full Preview</strong> on any digital note for distraction-free reading, or use Side Reader.</p>
            </div>
          ` : `
            <div style="display:flex;justify-content:space-between;align-items:start;gap:8px;margin-bottom:10px;">
              <div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  ${activeResource.is_sample ? `<span class="badge badge-neutral">Sample Library Content</span>` : ''}
                  ${activeProtected ? `<span class="badge badge-red">View-Only · No Download · Capture Deterred</span>` : ''}
                </div>
                <h2 style="margin:8px 0 2px;font-size:19px;">${esc(activeResource.title)}</h2>
                <span style="font-size:12.5px;color:var(--cm-text-muted);">By ${esc(activeResource.author)} · ${esc(activeResource.subject)}</span>
              </div>
              <div style="display:flex;gap:6px;align-items:center;">
                <button type="button" class="btn btn-primary btn-sm" id="expand-full-preview-btn">⤢ Full Preview</button>
                ${(user.role === 'admin' || activeResource.uploaded_by === user.id) && !activeResource.is_sample
                  ? `<button type="button" class="btn btn-ghost btn-sm" style="color:var(--cm-red);" id="del-res-btn">Delete</button>`
                  : ''}
              </div>
            </div>

            ${activeProtected ? `
              <div class="protected-reader-wrap" id="protected-reader-wrap">
                <div class="protected-reader-content js-protected-body ${readerVeiled ? 'veiled' : ''}" id="protected-reader-body">
                  ${activeResource.content_markdown ? renderMarkdownPreview(activeResource.content_markdown) : '<p>View-only protected note.</p>'}
                </div>
                <div class="protected-watermark" aria-hidden="true">
                  PROTECTED · ${esc(user.name)} (${esc(user.email)}) · NO DOWNLOAD
                </div>
                <div class="protected-shield js-protected-shield" id="protected-shield-overlay" style="display:${readerVeiled ? 'flex' : 'none'};">
                  <span class="badge badge-red">Protected Digital Note Hidden</span>
                  <p id="protected-shield-reason" class="js-protected-reason" style="margin:0;font-size:13.5px;max-width:340px;">${esc(veilReason || 'Window focus changed or screen capture key detected.')}</p>
                  <button type="button" class="btn btn-primary btn-sm js-resume-protected" id="resume-protected-btn">Resume Protected Reading</button>
                </div>
              </div>
              <div class="card-soft-red" style="font-size:12px;margin-bottom:14px;">
                <strong>Content Protection Notice:</strong> Downloads, right-click, text copying, and printing are disabled for this note, and focus loss or capture shortcuts obscure the text with a user watermark. Browser protections act as deterrents and cannot block external cameras or OS-level hardware capture.
              </div>
            ` : `
              <div style="background:var(--cm-bg);border-radius:8px;padding:14px;max-height:320px;overflow-y:auto;font-size:14px;margin-bottom:16px;">
                ${activeResource.content_markdown ? renderMarkdownPreview(activeResource.content_markdown) : '<p>No inline markdown preview. Use Download to open the attached file.</p>'}
              </div>
            `}

            <form id="progress-form" class="form-grid" style="border-top:1px solid var(--cm-border);padding-top:14px;">
              <div class="field">
                <label for="prog-range">Reading Progress: <span id="prog-val">${activeResource.progress_percent}%</span></label>
                <input id="prog-range" type="range" min="0" max="100" value="${activeResource.progress_percent}" style="accent-color:var(--cm-blue);" />
              </div>
              <div class="field">
                <label for="prog-note">Study Note</label>
                <input id="prog-note" class="input" value="${esc(activeResource.last_note || '')}" placeholder="Chapter or page note…" />
              </div>
              <button type="submit" class="btn btn-primary btn-sm" style="justify-self:start;">Save Progress</button>
            </form>
          `}
        </section>
      </div>
    `;

    renderFullPreviewModal();

    if (activeProtected) {
      const bodyEl = document.getElementById('protected-reader-body');
      ['contextmenu', 'copy', 'cut', 'dragstart', 'selectstart'].forEach((evt) => {
        bodyEl?.addEventListener(evt, (e) => {
          e.preventDefault();
          if (evt === 'copy' || evt === 'cut') {
            showToast('Copying is disabled on protected digital notes.', 'error');
          }
        });
      });
      document.getElementById('resume-protected-btn')?.addEventListener('click', clearVeil);
      attachProtectionListeners(activeResource);
    }

    document.getElementById('lib-toggle-upload')?.addEventListener('click', () => {
      showUploadModal = true;
      openUploadModal();
    });

    document.getElementById('lib-search-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      searchQuery = document.getElementById('lib-search').value;
      loadLibrary();
    });
    document.getElementById('lib-clear-search')?.addEventListener('click', () => {
      searchQuery = '';
      loadLibrary();
    });
    document.getElementById('lib-bmk-only')?.addEventListener('change', (e) => {
      bookmarkedOnly = e.target.checked;
      loadLibrary();
    });
    document.getElementById('lib-kpi-bmk')?.addEventListener('click', () => {
      bookmarkedOnly = !bookmarkedOnly;
      loadLibrary();
    });
    container.querySelectorAll('[data-lib-cat]').forEach((b) => {
      b.addEventListener('click', () => {
        category = b.getAttribute('data-lib-cat');
        loadLibrary();
      });
    });

    container.querySelectorAll('[data-bmk-id]').forEach((b) => {
      b.addEventListener('click', async () => {
        const res = await apiFetch(`/api/library/${encodeURIComponent(b.getAttribute('data-bmk-id'))}/bookmark`, { method: 'POST', json: {} });
        showToast(res.bookmarked ? 'Added to bookmarks.' : 'Removed from bookmarks.');
        await loadLibrary();
      });
    });

    container.querySelectorAll('[data-open-res]').forEach((b) => {
      b.addEventListener('click', () => {
        readerVeiled = false;
        veilReason = '';
        isFullPreview = false;
        activeResource = resources.find((r) => r.id === b.getAttribute('data-open-res')) || null;
        draw();
      });
    });

    container.querySelectorAll('[data-full-res]').forEach((b) => {
      b.addEventListener('click', () => {
        readerVeiled = false;
        veilReason = '';
        isFullPreview = true;
        activeResource = resources.find((r) => r.id === b.getAttribute('data-full-res')) || null;
        draw();
      });
    });

    document.getElementById('expand-full-preview-btn')?.addEventListener('click', () => {
      isFullPreview = true;
      draw();
    });

    document.getElementById('prog-range')?.addEventListener('input', (e) => {
      document.getElementById('prog-val').textContent = `${e.target.value}%`;
    });

    document.getElementById('progress-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await apiFetch(`/api/library/${encodeURIComponent(activeResource.id)}/progress`, {
        method: 'PUT',
        json: {
          progressPercent: Number(document.getElementById('prog-range').value),
          lastNote: document.getElementById('prog-note').value,
        },
      });
      showToast('Reading progress saved.');
      await loadLibrary();
    });

    document.getElementById('del-res-btn')?.addEventListener('click', async () => {
      await apiFetch(`/api/library/${encodeURIComponent(activeResource.id)}`, { method: 'DELETE' });
      activeResource = null;
      isFullPreview = false;
      showToast('Resource deleted.');
      await loadLibrary();
    });

    if (showUploadModal) openUploadModal();
  }

  await loadLibrary();
}
