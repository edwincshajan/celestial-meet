import { apiFetch, esc, formatBytes, renderThemeToggleBtn, showToast } from '../api.js';
import { renderIcon } from '../components/logo.js';

export async function renderLibraryPage(container, ctx) {
  const { user, query } = ctx;
  const isStaff = user.role === 'instructor' || user.role === 'admin';

  let searchQuery = '';
  let category = query?.get('category') || 'all';
  let bookmarkedOnly = query?.get('bookmarked') === '1';
  let allResources = [];
  let resources = [];
  let activeResource = null;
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
    const target = allResources.find((r) => r.id === resourceId) || activeResource;
    if (isProtectedNote(target)) {
      apiFetch(`/api/library/${encodeURIComponent(resourceId)}/deterrent-event`, {
        method: 'POST',
        json: { trigger: reason },
      }).catch(() => {});
    }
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
    if (!res) return;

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
      setTimeout(() => {
        if (!document.querySelector('.js-protected-body')) return;
        if (document.activeElement && document.activeElement.tagName === 'IFRAME') return;
        triggerVeil('Window lost focus (screen capture / external app switch deterrent).', res.id);
      }, 0);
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

  function draw() {
    cleanupProtections();
    const totalCount = allResources.length;
    const protectedCount = allResources.filter(isProtectedNote).length;
    const bookmarkedCount = allResources.filter((r) => r.is_bookmarked).length;
    const avgProgress = totalCount > 0
      ? Math.round(allResources.reduce((acc, r) => acc + Number(r.progress_percent || 0), 0) / totalCount)
      : 0;

    if (activeResource) {
      const prot = isProtectedNote(activeResource);
      const mime = String(activeResource.mime_type || '').toLowerCase();
      const fname = String(activeResource.file_name || '').toLowerCase();
      const isPdfFile = Boolean(activeResource.file_name && Number(activeResource.allow_download) !== 0 && (mime === 'application/pdf' || fname.endsWith('.pdf')));
      const isImgFile = Boolean(activeResource.file_name && Number(activeResource.allow_download) !== 0 && mime.startsWith('image/'));
      const fileInlineUrl = `/api/library/${encodeURIComponent(activeResource.id)}/file?inline=1`;

      container.innerHTML = `
        <section class="lib-full-reader" aria-label="${esc(activeResource.title)}">
          <header class="lib-full-reader-head">
            <div style="display:flex;align-items:center;gap:12px;min-width:0;flex:1;">
              <button type="button" class="btn btn-secondary btn-sm cm-pill-btn" id="lib-reader-back">← Back to Library</button>
              <div style="min-width:0;">
                <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:4px;">
                  <span class="badge badge-blue">${esc(activeResource.category[0].toUpperCase() + activeResource.category.slice(1))}</span>
                  ${activeResource.is_sample ? `<span class="badge badge-neutral">Sample</span>` : ''}
                  <span class="badge badge-red">Protected Reader · Capture Deterred</span>
                </div>
                <h1 style="margin:0;font-size:20px;color:var(--cm-text);line-height:1.25;">${esc(activeResource.title)}</h1>
                <div style="font-size:12.5px;color:var(--cm-text-muted);margin-top:2px;">By ${esc(activeResource.author)} · ${esc(activeResource.subject)}</div>
              </div>
            </div>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;flex-shrink:0;">
              ${renderThemeToggleBtn({ extraClass: 'cm-mob-only-btn' })}
              <button type="button" class="btn btn-secondary btn-sm cm-pill-btn" id="lib-reader-bmk">
                ${activeResource.is_bookmarked ? '♥ Saved' : '♡ Bookmark'}
              </button>
              ${activeResource.file_name && Number(activeResource.allow_download) !== 0
                ? `<a class="btn btn-secondary btn-sm cm-pill-btn" href="/api/library/${encodeURIComponent(activeResource.id)}/file">Download (${formatBytes(activeResource.size_bytes)})</a>`
                : ''}
              ${(user.role === 'admin' || activeResource.uploaded_by === user.id) && !activeResource.is_sample
                ? `<button type="button" class="btn btn-ghost btn-sm" style="color:var(--cm-red);" id="del-res-btn">Delete</button>`
                : ''}
            </div>
          </header>

          <div class="lib-full-reader-stage">
            <div class="lib-reader-viewport js-protected-body ${readerVeiled ? 'veiled' : ''}" id="protected-reader-body">
              ${isPdfFile ? `
                <iframe
                  class="lib-pdf-frame"
                  src="${fileInlineUrl}#toolbar=0&navpanes=0&scrollbar=1"
                  title="${esc(activeResource.title)}"
                ></iframe>
              ` : isImgFile ? `
                <div class="lib-reader-article" style="text-align:center;">
                  <img class="lib-img-frame" src="${fileInlineUrl}" alt="${esc(activeResource.title)}" />
                  ${activeResource.content_markdown ? `<div style="text-align:left;margin-top:20px;">${renderMarkdownPreview(activeResource.content_markdown)}</div>` : ''}
                </div>
              ` : `
                <article class="lib-reader-article">
                  ${activeResource.content_markdown
                    ? renderMarkdownPreview(activeResource.content_markdown)
                    : `<p style="color:var(--cm-text-muted);">${prot ? 'View-only protected note.' : 'No inline reading content attached to this entry.'}</p>`}
                </article>
              `}
            </div>

            <div class="protected-watermark" aria-hidden="true">
              PROTECTED VIEW · ${esc(user.name)} (${esc(user.email)}) · NO COPY OR CAPTURE
            </div>

            <div class="protected-shield js-protected-shield" id="protected-shield-overlay" style="display:${readerVeiled ? 'flex' : 'none'};">
              <span class="badge badge-blue">Protected Reading Paused</span>
              <p id="protected-shield-reason" class="js-protected-reason" style="margin:0;font-size:14px;color:var(--cm-text);max-width:420px;">${esc(veilReason || 'Window focus changed or capture key detected.')}</p>
              <button type="button" class="btn btn-primary btn-sm cm-pill-btn js-resume-protected" id="resume-protected-btn">Resume Reading</button>
            </div>
          </div>

          <footer class="lib-full-reader-foot">
            <form id="progress-form" style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;flex:1;">
              <label for="prog-range" style="font-size:13px;font-weight:700;white-space:nowrap;">
                Progress: <span id="prog-val" style="color:var(--cm-blue);">${activeResource.progress_percent}%</span>
              </label>
              <input id="prog-range" type="range" min="0" max="100" value="${activeResource.progress_percent}" style="accent-color:var(--cm-blue);width:140px;" />
              <input id="prog-note" class="input" style="flex:1;min-width:180px;max-width:340px;" value="${esc(activeResource.last_note || '')}" placeholder="Chapter or page note…" />
              <button type="submit" class="btn btn-primary btn-sm cm-pill-btn">Save Progress</button>
            </form>
            <span style="font-size:11.5px;color:var(--cm-text-muted);">
              Copying, right-click, printing &amp; capture shortcuts are deterred with watermark &amp; focus veil; browsers cannot guarantee OS hardware locks.
            </span>
          </footer>
        </section>
      `;

      const bodyEl = document.getElementById('protected-reader-body');
      ['contextmenu', 'copy', 'cut', 'dragstart', 'selectstart'].forEach((evt) => {
        bodyEl?.addEventListener(evt, (e) => {
          e.preventDefault();
          if (evt === 'copy' || evt === 'cut') {
            showToast('Copying is disabled inside Protected Reader.', 'error');
          }
        });
      });
      document.getElementById('resume-protected-btn')?.addEventListener('click', clearVeil);
      attachProtectionListeners(activeResource);

      document.getElementById('lib-reader-back')?.addEventListener('click', () => {
        cleanupProtections();
        readerVeiled = false;
        veilReason = '';
        activeResource = null;
        draw();
      });

      document.getElementById('lib-reader-bmk')?.addEventListener('click', async () => {
        const res = await apiFetch(`/api/library/${encodeURIComponent(activeResource.id)}/bookmark`, { method: 'POST', json: {} });
        showToast(res.bookmarked ? 'Added to bookmarks.' : 'Removed from bookmarks.');
        await loadLibrary();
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
        cleanupProtections();
        activeResource = null;
        showToast('Resource deleted.');
        await loadLibrary();
      });
      return;
    }

    container.innerHTML = `
      <header class="cm-home-top" style="margin-bottom:14px;">
        <div style="display:flex;align-items:center;gap:10px;">
          <button type="button" class="cm-icon-circle-btn cm-mob-only-btn" id="lib-back-home" aria-label="Back to Home">
            ${renderIcon('chevronLeft', 18)}
          </button>
          <div>
            <h1 style="margin:0;font-size:22px;font-weight:800;letter-spacing:-0.02em;">${bookmarkedOnly ? 'Favorites &amp; Saved Notes' : 'Digital Library'}</h1>
            <p style="margin:2px 0 0;font-size:13px;color:var(--cm-text-muted);">
              ${totalCount} resources · ${protectedCount} protected notes · Avg. ${avgProgress}% read
            </p>
          </div>
        </div>
        <div class="cm-home-actions">
          ${renderThemeToggleBtn({ extraClass: 'cm-mob-only-btn' })}
          ${isStaff ? `<button type="button" class="btn btn-primary btn-sm cm-pill-btn" id="lib-toggle-upload">+ Add</button>` : ''}
        </div>
      </header>

      <form id="lib-search-form" class="cm-search-row">
        <div class="cm-search-pill">
          <span class="cm-search-pill-icon">${renderIcon('search', 18)}</span>
          <input id="lib-search" class="cm-pill-input" placeholder="Search PDF, books, notes, or authors…" value="${esc(searchQuery)}" aria-label="Search library" />
          ${searchQuery ? `<button type="button" class="cm-search-clear-btn" id="lib-clear-search" aria-label="Clear search">✕</button>` : ''}
        </div>
        <button type="submit" class="btn btn-primary btn-sm cm-pill-btn" style="height:46px;padding:0 18px;">Search</button>
      </form>

      <div class="cm-chip-rail cm-chip-wrap" aria-label="Library categories">
        ${[
          { id: 'all', label: 'All' },
          { id: 'protected_notes', label: 'Protected Notes' },
          { id: 'book', label: 'Books' },
          { id: 'guide', label: 'Guides' },
          { id: 'course', label: 'Courses' },
          { id: 'material', label: 'Materials' },
        ].map((c) => `
          <button type="button" class="cm-chip ${category === c.id ? (c.id === 'protected_notes' ? 'active-red' : 'active') : ''}" data-lib-cat="${c.id}">
            ${c.label}
          </button>
        `).join('')}
        <button type="button" class="cm-chip ${bookmarkedOnly ? 'active-blue' : ''}" id="lib-kpi-bmk">
          ${bookmarkedOnly ? '♥ Favorites' : '♡ Favorites'} (${bookmarkedCount})
        </button>
      </div>

      ${(!bookmarkedOnly && category === 'all' && !searchQuery && allResources.length > 0) ? `
        <section aria-label="Recommended Library Shelf" style="margin-bottom:20px;">
          <div class="cm-sec-head">
            <h2>Recommend</h2>
            <button type="button" class="cm-see-all" data-lib-cat="protected_notes">Protected Notes</button>
          </div>
          <div class="cm-visual-grid-3">
            ${allResources.slice(0, 3).map((r, idx) => {
              const prot = isProtectedNote(r);
              const tone = prot ? 'tone-red' : idx === 1 ? 'tone-blue' : 'tone-soft';
              const isLight = tone === 'tone-soft';
              return `
                <button type="button" class="cm-visual-card" data-open-res="${esc(r.id)}">
                  <div class="cm-visual-cover cm-visual-cover-tall ${tone}">
                    <div style="display:flex;justify-content:space-between;align-items:center;">
                      <span class="badge" style="font-size:10px;${isLight ? 'background:#FFFFFF;color:var(--cm-blue);border:1px solid #C9DBFF;' : 'background:rgba(255,255,255,0.2);color:#FFFFFF;'}">
                        ${esc(r.category.toUpperCase())}
                      </span>
                      ${r.is_bookmarked ? `<span style="color:${isLight ? 'var(--cm-blue)' : '#FFFFFF'};">${renderIcon('heartFilled', 15)}</span>` : ''}
                    </div>
                    <div style="font-size:12px;opacity:0.9;font-weight:600;">${esc(r.subject)}</div>
                  </div>
                  <div class="cm-visual-bar">
                    <span class="cm-visual-bar-title">${esc(r.title)}</span>
                  </div>
                </button>
              `;
            }).join('')}
          </div>
        </section>
      ` : ''}

      <section>
        <div class="cm-sec-head">
          <h2>${bookmarkedOnly ? 'Saved Favorites' : 'Library Collection'}</h2>
          <span style="font-size:12.5px;color:var(--cm-text-muted);font-weight:600;">${resources.length} items · Click any book or PDF to read full-page</span>
        </div>
        <div class="cm-library-grid">
          ${resources.length === 0 ? `<div class="empty-state">No library items match your filter.</div>` : resources.map((r) => {
            const prot = isProtectedNote(r);
            const thumbTone = prot ? 'red' : r.category === 'book' ? 'blue' : 'soft';
            return `
              <article class="cm-row-card lib-clickable-card" data-open-res="${esc(r.id)}" tabindex="0" role="button" aria-label="Read ${esc(r.title)}">
                <div class="cm-row-thumb ${thumbTone}">
                  ${renderIcon('library', 22)}
                  <span>${esc(r.category[0].toUpperCase() + r.category.slice(1))}</span>
                </div>
                <div class="cm-row-body">
                  <div class="cm-row-head">
                    <h2 class="cm-row-title" style="font-size:15.5px;">${esc(r.title)}</h2>
                    <button type="button" class="cm-heart-btn ${r.is_bookmarked ? 'saved' : ''}" data-bmk-id="${esc(r.id)}" aria-label="Toggle favorite">
                      ${renderIcon(r.is_bookmarked ? 'heartFilled' : 'heart', 18)}
                    </button>
                  </div>
                  <p class="cm-row-desc">${esc(r.description)}</p>
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:11.5px;color:var(--cm-text-muted);margin-top:2px;">
                    <span>${esc(r.author)}</span>
                    <span>·</span>
                    <span>${r.progress_percent}% read</span>
                    ${r.file_name ? `<span class="badge badge-blue" style="font-size:10px;">${esc(r.file_name)}</span>` : ''}
                    ${prot ? `<span class="badge badge-red" style="font-size:10px;">View-Only</span>` : ''}
                  </div>
                </div>
              </article>
            `;
          }).join('')}
        </div>
      </section>
    `;

    document.getElementById('lib-back-home')?.addEventListener('click', () => ctx.navigate('/app'));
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
      b.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        const res = await apiFetch(`/api/library/${encodeURIComponent(b.getAttribute('data-bmk-id'))}/bookmark`, { method: 'POST', json: {} });
        showToast(res.bookmarked ? 'Added to bookmarks.' : 'Removed from bookmarks.');
        await loadLibrary();
      });
    });

    container.querySelectorAll('[data-open-res]').forEach((el) => {
      const openItem = () => {
        readerVeiled = false;
        veilReason = '';
        activeResource = resources.find((r) => r.id === el.getAttribute('data-open-res'))
          || allResources.find((r) => r.id === el.getAttribute('data-open-res'))
          || null;
        draw();
      };
      el.addEventListener('click', openItem);
      el.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          openItem();
        }
      });
    });

    if (showUploadModal) openUploadModal();
  }

  await loadLibrary();
}
