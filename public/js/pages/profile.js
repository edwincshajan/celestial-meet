import { apiFetch, esc, getTheme, renderThemeToggleBtn, setCsrfToken, showToast, toggleTheme } from '../api.js';
import { renderIcon } from '../components/logo.js';
import { openMobileInstallModal } from '../components/pwaInstall.js';

function getProfileGreetingName(fullName) {
  const parts = String(fullName || 'User').trim().split(/\s+/).filter(Boolean);
  if (parts.length > 1 && /\.$/.test(parts[0])) {
    return `${parts[0]} ${parts[1]}`;
  }
  return parts[0] || 'User';
}

function renderAvatarInner(user, initials) {
  return user?.avatar_url
    ? `<img class="cm-av-img" src="${esc(user.avatar_url)}" alt="${esc(user.name || 'Profile')}" />`
    : esc(initials);
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Invalid image file.'));
    el.src = src;
  });
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });
}

export function renderProfilePage(container, ctx) {
  const { user, navigate, setUser } = ctx;
  let currentUser = user;
  const firstName = getProfileGreetingName(currentUser.name);
  const initials = (currentUser.name || 'U').split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();

  function openPreferencesModal() {
    document.getElementById('cm-profile-modal')?.remove();
    const backdrop = document.createElement('div');
    backdrop.id = 'cm-profile-modal';
    backdrop.className = 'modal-backdrop';
    let uploading = false;
    let cropSession = null; // { img, rawDataUrl, mime, zoom, offsetX, offsetY }

    const drawCropCanvas = () => {
      if (!cropSession) return;
      const canvas = backdrop.querySelector('#prof-crop-canvas');
      if (!canvas) return;
      const size = canvas.width;
      const ctx2d = canvas.getContext('2d');
      ctx2d.clearRect(0, 0, size, size);
      ctx2d.fillStyle = '#0B0F1A';
      ctx2d.fillRect(0, 0, size, size);

      const { img, zoom, offsetX, offsetY } = cropSession;
      const baseScale = Math.max(size / (img.width || size), size / (img.height || size));
      const scale = baseScale * zoom;
      const drawW = img.width * scale;
      const drawH = img.height * scale;
      const maxPanX = Math.max(0, (drawW - size) / 2);
      const maxPanY = Math.max(0, (drawH - size) / 2);
      cropSession.offsetX = Math.max(-maxPanX, Math.min(maxPanX, offsetX));
      cropSession.offsetY = Math.max(-maxPanY, Math.min(maxPanY, offsetY));
      const dx = (size - drawW) / 2 + cropSession.offsetX;
      const dy = (size - drawH) / 2 + cropSession.offsetY;
      ctx2d.drawImage(img, dx, dy, drawW, drawH);
    };

    const exportCroppedPayload = () => {
      const { img, zoom, offsetX, offsetY } = cropSession;
      const previewSize = 220;
      const outSize = 256;
      const ratio = outSize / previewSize;
      const canvas = document.createElement('canvas');
      canvas.width = outSize;
      canvas.height = outSize;
      const ctx2d = canvas.getContext('2d');
      const baseScale = Math.max(outSize / (img.width || outSize), outSize / (img.height || outSize));
      const scale = baseScale * zoom;
      const drawW = img.width * scale;
      const drawH = img.height * scale;
      const dx = (outSize - drawW) / 2 + offsetX * ratio;
      const dy = (outSize - drawH) / 2 + offsetY * ratio;
      ctx2d.drawImage(img, dx, dy, drawW, drawH);
      const outUrl = canvas.toDataURL('image/jpeg', 0.9);
      return { mime: 'image/jpeg', dataBase64: outUrl.split(',')[1] || '' };
    };

    const renderModal = () => {
      const hasPhoto = Boolean(currentUser.avatar_url);
      backdrop.innerHTML = `
        <div class="modal-card" style="max-width:480px;border-radius:20px;" role="dialog" aria-modal="true" aria-labelledby="prof-modal-title">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">
            <h2 id="prof-modal-title" style="margin:0;font-size:19px;">${cropSession ? 'Crop &amp; Fit Profile Photo' : 'Account &amp; Preferences'}</h2>
            <button type="button" class="btn btn-ghost btn-sm" id="close-prof-modal" aria-label="Close">✕</button>
          </div>
          ${cropSession ? `
            <div class="cm-crop-panel">
              <div class="cm-crop-stage" id="prof-crop-stage" title="Drag image to position inside circle">
                <canvas id="prof-crop-canvas" width="220" height="220"></canvas>
                <div class="cm-crop-circle-guide" aria-hidden="true"></div>
              </div>
              <div class="cm-crop-controls">
                <label for="prof-crop-zoom" style="font-size:12.5px;font-weight:700;color:var(--cm-text);">Zoom &amp; Fit (${Math.round(cropSession.zoom * 100)}%)</label>
                <div style="display:flex;align-items:center;gap:10px;">
                  <input id="prof-crop-zoom" type="range" min="1" max="3" step="0.05" value="${cropSession.zoom}" style="flex:1;accent-color:var(--cm-blue);" />
                  <button type="button" class="btn btn-secondary btn-sm cm-pill-btn" id="prof-crop-reset">Center</button>
                </div>
                <span style="font-size:11.5px;color:var(--cm-text-muted);">Drag photo inside the circle to align your face cleanly.</span>
              </div>
              <div style="display:flex;justify-content:flex-end;gap:10px;width:100%;margin-top:6px;">
                <button type="button" class="btn btn-secondary cm-pill-btn" id="prof-crop-cancel" ${uploading ? 'disabled' : ''}>Cancel</button>
                <button type="button" class="btn btn-primary cm-pill-btn" id="prof-crop-save" ${uploading ? 'disabled' : ''}>
                  ${uploading ? 'Saving…' : 'Save Cropped Photo'}
                </button>
              </div>
            </div>
          ` : `
            <div class="cm-prof-photo-editor">
              <div class="cm-profile-av cm-prof-modal-av" style="background:${esc(currentUser.avatar_color || '#155EEF')};overflow:hidden;">
                ${renderAvatarInner(currentUser, initials)}
              </div>
              <div style="display:flex;flex-direction:column;gap:8px;min-width:0;">
                <strong style="font-size:14px;color:var(--cm-black);">Profile Photo</strong>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                  <input type="file" id="prof-photo-input" accept="image/png,image/jpeg,image/webp,image/gif" hidden />
                  <button type="button" class="btn btn-primary btn-sm cm-pill-btn" id="prof-photo-upload-btn" ${uploading ? 'disabled' : ''}>
                    ${uploading ? 'Saving…' : (hasPhoto ? 'Change & Crop Photo' : 'Upload Photo')}
                  </button>
                  ${hasPhoto ? `
                    <button type="button" class="btn btn-secondary btn-sm cm-pill-btn" id="prof-photo-remove-btn" ${uploading ? 'disabled' : ''}>Remove</button>
                  ` : ''}
                </div>
                <span style="font-size:11.5px;color:var(--cm-text-muted);">Supports crop, zoom &amp; circular fit (PNG, JPG, WebP)</span>
              </div>
            </div>
            <div class="form-grid" style="margin-top:14px;">
              <div class="field">
                <label>Full Name</label>
                <input class="cm-pill-input" value="${esc(currentUser.name)}" disabled />
              </div>
              <div class="field">
                <label>Email Address</label>
                <input class="cm-pill-input" value="${esc(currentUser.email)}" disabled />
              </div>
              <div class="form-row">
                <div class="field">
                  <label>Role</label>
                  <input class="cm-pill-input" value="${esc(currentUser.role[0].toUpperCase() + currentUser.role.slice(1))}" disabled />
                </div>
                <div class="field">
                  <label>Department</label>
                  <input class="cm-pill-input" value="${esc(currentUser.department)}" disabled />
                </div>
              </div>
              <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:6px;">
                <button type="button" class="btn btn-primary cm-pill-btn" id="cancel-prof-modal">Done</button>
              </div>
            </div>
          `}
        </div>
      `;
      const close = () => backdrop.remove();
      backdrop.querySelector('#close-prof-modal').addEventListener('click', close);
      backdrop.querySelector('#cancel-prof-modal')?.addEventListener('click', close);

      if (cropSession) {
        drawCropCanvas();
        const stage = backdrop.querySelector('#prof-crop-stage');
        let dragging = false;
        let lastX = 0;
        let lastY = 0;
        stage?.addEventListener('pointerdown', (ev) => {
          dragging = true;
          lastX = ev.clientX;
          lastY = ev.clientY;
          stage.setPointerCapture?.(ev.pointerId);
        });
        stage?.addEventListener('pointermove', (ev) => {
          if (!dragging || !cropSession) return;
          cropSession.offsetX += ev.clientX - lastX;
          cropSession.offsetY += ev.clientY - lastY;
          lastX = ev.clientX;
          lastY = ev.clientY;
          drawCropCanvas();
        });
        const stopDrag = () => { dragging = false; };
        stage?.addEventListener('pointerup', stopDrag);
        stage?.addEventListener('pointercancel', stopDrag);

        backdrop.querySelector('#prof-crop-zoom')?.addEventListener('input', (ev) => {
          cropSession.zoom = Number(ev.target.value || 1);
          const lbl = backdrop.querySelector('label[for="prof-crop-zoom"]');
          if (lbl) lbl.textContent = `Zoom & Fit (${Math.round(cropSession.zoom * 100)}%)`;
          drawCropCanvas();
        });
        backdrop.querySelector('#prof-crop-reset')?.addEventListener('click', () => {
          cropSession.zoom = 1;
          cropSession.offsetX = 0;
          cropSession.offsetY = 0;
          renderModal();
        });
        backdrop.querySelector('#prof-crop-cancel')?.addEventListener('click', () => {
          cropSession = null;
          renderModal();
        });
        backdrop.querySelector('#prof-crop-save')?.addEventListener('click', async () => {
          uploading = true;
          renderModal();
          try {
            const payload = exportCroppedPayload();
            const res = await apiFetch('/api/auth/avatar', { method: 'POST', json: payload });
            currentUser = res.user;
            setUser(res.user);
            cropSession = null;
            showToast('Cropped profile photo saved.');
            draw();
          } catch (err) {
            showToast(err.message || 'Could not save cropped photo.', 'error');
          } finally {
            uploading = false;
            renderModal();
          }
        });
        return;
      }

      const fileInp = backdrop.querySelector('#prof-photo-input');
      backdrop.querySelector('#prof-photo-upload-btn')?.addEventListener('click', () => fileInp?.click());
      fileInp?.addEventListener('change', async (ev) => {
        const file = ev.target.files?.[0];
        if (!file) return;
        const allowed = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
        const mime = (file.type || '').toLowerCase();
        if (!allowed.has(mime)) {
          showToast('Please choose a PNG, JPEG, WebP, or GIF image.', 'error');
          return;
        }
        try {
          const rawDataUrl = await readFileAsDataUrl(file);
          if (mime === 'image/gif') {
            uploading = true;
            renderModal();
            const res = await apiFetch('/api/auth/avatar', {
              method: 'POST',
              json: { mime, dataBase64: rawDataUrl.split(',')[1] || '' },
            });
            currentUser = res.user;
            setUser(res.user);
            showToast('Profile photo updated.');
            draw();
            uploading = false;
            renderModal();
            return;
          }
          const img = await loadImageElement(rawDataUrl);
          cropSession = { img, rawDataUrl, mime, zoom: 1, offsetX: 0, offsetY: 0 };
          renderModal();
        } catch (err) {
          showToast(err.message || 'Could not load selected image.', 'error');
          uploading = false;
          renderModal();
        }
      });
      backdrop.querySelector('#prof-photo-remove-btn')?.addEventListener('click', async () => {
        uploading = true;
        renderModal();
        try {
          const res = await apiFetch('/api/auth/avatar', { method: 'DELETE' });
          currentUser = res.user;
          setUser(res.user);
          showToast('Profile photo removed.');
          draw();
        } catch (err) {
          showToast(err.message || 'Could not remove photo.', 'error');
        } finally {
          uploading = false;
          renderModal();
        }
      });
    };

    backdrop.addEventListener('click', (ev) => { if (ev.target === backdrop) backdrop.remove(); });
    document.body.appendChild(backdrop);
    renderModal();
  }

  function draw() {
    const isDark = getTheme() === 'dark';
    const roleLabel = currentUser.role ? currentUser.role[0].toUpperCase() + currentUser.role.slice(1) : 'Member';

    container.innerHTML = `
      <section class="cm-profile-wrap" aria-label="My Profile">
        <div class="cm-profile-topbar">
          <button type="button" class="cm-icon-circle-btn" id="prof-back-btn" aria-label="Back to Home">
            ${renderIcon('chevronLeft', 18)}
          </button>
          <h1>My Profile</h1>
          <div style="display:flex;align-items:center;gap:8px;">
            <button type="button" class="cm-icon-circle-btn" id="prof-account-quick-btn" aria-label="Edit Account & Profile Photo" title="Edit Profile & Photo">
              ${renderIcon('settings', 18)}
            </button>
            ${renderThemeToggleBtn({ extraClass: 'cm-mob-only-btn' })}
          </div>
        </div>

        <div class="cm-profile-hero">
          <button type="button" class="cm-profile-av-box cm-av-trigger" id="prof-avatar-trigger" aria-label="Change profile photo" title="Edit Profile Photo">
            <div class="cm-profile-av" style="background:${esc(currentUser.avatar_color || '#155EEF')};overflow:hidden;">${renderAvatarInner(currentUser, initials)}</div>
            <span class="cm-profile-cam" aria-hidden="true">${renderIcon('camera', 13)}</span>
          </button>
          <div style="min-width:0;flex:1;">
            <h2 style="margin:0 0 2px;font-size:21px;font-weight:800;color:var(--cm-black);">Hi, ${esc(firstName)}</h2>
            <div style="font-size:13px;color:var(--cm-text-muted);margin-bottom:4px;overflow:hidden;text-overflow:ellipsis;">${esc(currentUser.email)}</div>
            <div style="font-size:12px;color:var(--cm-blue);font-weight:600;margin-bottom:10px;">${esc(roleLabel)} · ${esc(currentUser.department || 'Academic Workspace')}</div>
            <button type="button" class="btn btn-primary btn-sm cm-pill-btn" id="prof-edit-btn">Edit Profile</button>
          </div>
        </div>

        <div class="cm-profile-section-lbl">Preferences &amp; Account</div>
        <div class="cm-profile-group" aria-label="Preferences and account">
          <button type="button" class="cm-profile-row" id="prof-theme-row">
            <span class="cm-profile-row-left">
              <span class="cm-settings-tile-icon">${renderIcon('settings', 17)}</span>
              <span>
                <strong style="display:block;font-size:14.5px;">Appearance</strong>
                <span class="cm-profile-row-sub">${isDark ? 'Full Dark Theme active' : 'Light White &amp; Blue active'}</span>
              </span>
            </span>
            <span class="badge badge-blue" style="font-size:11.5px;">${isDark ? 'Dark' : 'Light'}</span>
          </button>

          <button type="button" class="cm-profile-row" id="prof-account-btn">
            <span class="cm-profile-row-left">
              <span class="cm-settings-tile-icon">${renderIcon('user', 17)}</span>
              <span>
                <strong style="display:block;font-size:14.5px;">Account Details</strong>
                <span class="cm-profile-row-sub">${esc(roleLabel)} · ${esc(currentUser.department || 'General')} · Profile Photo</span>
              </span>
            </span>
            ${renderIcon('chevronRight', 18)}
          </button>

          <button type="button" class="cm-profile-row" id="prof-favorites-btn">
            <span class="cm-profile-row-left">
              <span class="cm-settings-tile-icon red">${renderIcon('heart', 17)}</span>
              <span>
                <strong style="display:block;font-size:14.5px;">Favorites</strong>
                <span class="cm-profile-row-sub">Bookmarked library guides &amp; notes</span>
              </span>
            </span>
            ${renderIcon('chevronRight', 18)}
          </button>

          <button type="button" class="cm-profile-row" id="prof-downloads-btn">
            <span class="cm-profile-row-left">
              <span class="cm-settings-tile-icon">${renderIcon('download', 17)}</span>
              <span>
                <strong style="display:block;font-size:14.5px;">Downloads &amp; Mobile App</strong>
                <span class="cm-profile-row-sub">Install iOS, Android &amp; QR quick access</span>
              </span>
            </span>
            ${renderIcon('chevronRight', 18)}
          </button>

          <button type="button" class="cm-profile-row" id="prof-clear-cache-btn">
            <span class="cm-profile-row-left">
              <span class="cm-settings-tile-icon black">${renderIcon('trash', 17)}</span>
              <span>
                <strong style="display:block;font-size:14.5px;">Clear Cache</strong>
                <span class="cm-profile-row-sub">Refresh offline storage &amp; app assets</span>
              </span>
            </span>
            ${renderIcon('chevronRight', 18)}
          </button>
        </div>

        <div class="cm-profile-group">
          <button type="button" class="cm-profile-row danger" id="prof-logout-btn">
            <span class="cm-profile-row-left">
              <span class="cm-settings-tile-icon red">${renderIcon('logout', 18)}</span>
              <span><strong>Log Out</strong></span>
            </span>
            ${renderIcon('chevronRight', 18)}
          </button>
        </div>

        <div class="cm-profile-ver">Celestial Meet · Version 1.2</div>
      </section>
    `;

    document.getElementById('prof-back-btn')?.addEventListener('click', () => navigate('/app'));
    document.getElementById('prof-theme-row')?.addEventListener('click', () => {
      toggleTheme();
      draw();
    });
    document.getElementById('prof-edit-btn')?.addEventListener('click', openPreferencesModal);
    document.getElementById('prof-avatar-trigger')?.addEventListener('click', openPreferencesModal);
    document.getElementById('prof-account-btn')?.addEventListener('click', openPreferencesModal);
    document.getElementById('prof-account-quick-btn')?.addEventListener('click', openPreferencesModal);
    document.getElementById('prof-favorites-btn')?.addEventListener('click', () => navigate('/app/library?bookmarked=1'));
    document.getElementById('prof-downloads-btn')?.addEventListener('click', openMobileInstallModal);

    container.querySelectorAll('[data-prof-nav]').forEach((btn) => {
      btn.addEventListener('click', () => navigate(btn.getAttribute('data-prof-nav')));
    });

    document.getElementById('prof-clear-cache-btn')?.addEventListener('click', async () => {
      try {
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map((k) => caches.delete(k)));
        }
        showToast('App cache cleared cleanly.');
      } catch {
        showToast('App cache refreshed.');
      }
    });

    document.getElementById('prof-logout-btn')?.addEventListener('click', async () => {
      try {
        await apiFetch('/api/auth/logout', { method: 'POST', json: {} });
      } catch { /* ignore */ } finally {
        setCsrfToken(null);
        setUser(null);
        showToast('Signed out.');
        navigate('/');
      }
    });
  }

  draw();

  const onExternalThemeChange = () => {
    const themeRow = document.getElementById('prof-theme-row');
    if (!themeRow) return;
    draw();
  };
  window.addEventListener('cm:themechange', onExternalThemeChange);
  const prevUnmount = window.__cmPageUnmount;
  window.__cmPageUnmount = () => {
    window.removeEventListener('cm:themechange', onExternalThemeChange);
    if (typeof prevUnmount === 'function') prevUnmount();
  };
}
