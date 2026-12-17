let csrfTokenCache = null;

export function setCsrfToken(token) {
  csrfTokenCache = token || null;
}

export function getCsrfToken() {
  return csrfTokenCache;
}

export function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function showToast(message, variant = 'info') {
  const region = document.getElementById('toast-region');
  if (!region) return;
  const el = document.createElement('div');
  el.className = `toast ${variant === 'error' ? 'error' : ''}`;
  el.textContent = message;
  region.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

export async function apiFetch(url, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const headers = { ...(options.headers || {}) };
  if (csrfTokenCache && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    headers['x-csrf-token'] = csrfTokenCache;
  }
  if (options.json !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(url, {
    ...options,
    method,
    headers,
    body: options.json !== undefined ? JSON.stringify(options.json) : options.body,
    credentials: 'same-origin',
  });

  if (options.rawResponse) return res;

  let data = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    data = await res.json();
  }
  if (!res.ok) {
    const msg = data?.error?.message || `Request failed (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    err.code = data?.error?.code || 'ERROR';
    throw err;
  }
  return data;
}

export function formatDateTime(iso, tz) {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
      ...(tz ? { timeZone: tz } : {}),
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toLocaleString();
  }
}

export function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = Number(bytes);
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function getTheme() {
  try {
    return localStorage.getItem('cm_theme') === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function themeButtonInner(theme) {
  const isDark = theme === 'dark';
  const sunSvg = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`;
  const moonSvg = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;
  return `${isDark ? sunSvg : moonSvg}<span class="cm-theme-lbl">${isDark ? 'Light' : 'Dark'}</span>`;
}

export function syncThemeToggles(theme = getTheme()) {
  const isDark = theme === 'dark';
  document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
    btn.innerHTML = themeButtonInner(theme);
    btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
    btn.setAttribute('aria-label', isDark ? 'Switch to light theme' : 'Switch to dark theme');
    btn.setAttribute('title', isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode');
  });
}

export function applyTheme(theme) {
  const resolved = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', resolved);
  try {
    localStorage.setItem('cm_theme', resolved);
  } catch { /* ignore storage quota errors */ }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', resolved === 'dark' ? '#090C14' : '#FFFFFF');
  syncThemeToggles(resolved);
  window.dispatchEvent(new CustomEvent('cm:themechange', { detail: { theme: resolved } }));
  return resolved;
}

export function toggleTheme() {
  return applyTheme(getTheme() === 'dark' ? 'light' : 'dark');
}

export function renderThemeToggleBtn({ extraClass = '' } = {}) {
  const theme = getTheme();
  const isDark = theme === 'dark';
  return `<button type="button" class="cm-theme-toggle ${extraClass}" data-theme-toggle aria-pressed="${isDark ? 'true' : 'false'}" aria-label="${isDark ? 'Switch to light theme' : 'Switch to dark theme'}" title="${isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}">${themeButtonInner(theme)}</button>`;
}

let themeListenersBound = false;
export function initThemeSystem() {
  applyTheme(getTheme());
  if (themeListenersBound) return;
  themeListenersBound = true;
  document.addEventListener('click', (ev) => {
    const btn = ev.target?.closest?.('[data-theme-toggle]');
    if (!btn) return;
    ev.preventDefault();
    toggleTheme();
  });
}

let appGuardsBound = false;
export function initAppSecurityAndViewport() {
  if (appGuardsBound) return;
  appGuardsBound = true;

  // Prevent browser pinch / gesture / wheel zoom across web, tablet, and mobile
  const preventZoom = (ev) => ev.preventDefault();
  document.addEventListener('gesturestart', preventZoom, { passive: false });
  document.addEventListener('gesturechange', preventZoom, { passive: false });
  document.addEventListener('gestureend', preventZoom, { passive: false });
  window.addEventListener('wheel', (ev) => {
    if (ev.ctrlKey || ev.metaKey) ev.preventDefault();
  }, { passive: false });
  document.addEventListener('touchmove', (ev) => {
    if (ev.touches && ev.touches.length > 1) ev.preventDefault();
  }, { passive: false });
  window.addEventListener('keydown', (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ['+', '-', '=', '0'].includes(ev.key)) {
      ev.preventDefault();
    }
  });

  // Global browser capture & recording deterrents across website, tablet, and app pages
  const triggerGlobalVeil = (reason) => {
    let overlay = document.getElementById('cm-global-shield');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'cm-global-shield';
      overlay.className = 'cm-global-shield';
      overlay.innerHTML = `
        <div class="cm-global-shield-card">
          <span class="badge badge-red">PROTECTED CONTENT · CAPTURE BLOCKED</span>
          <h2 style="margin:10px 0 6px;font-size:18px;">Screenshots &amp; Screen Recording Disabled</h2>
          <p id="cm-global-shield-msg" style="margin:0 0 14px;font-size:13.5px;color:var(--cm-text-muted);"></p>
          <button type="button" class="btn btn-primary btn-sm cm-pill-btn" id="cm-global-shield-resume">OK, Resume</button>
        </div>
      `;
      document.body.appendChild(overlay);
      overlay.querySelector('#cm-global-shield-resume')?.addEventListener('click', () => {
        document.body.classList.remove('cm-global-veiled');
        overlay.style.display = 'none';
      });
    }
    const msgEl = overlay.querySelector('#cm-global-shield-msg');
    if (msgEl) msgEl.textContent = reason;
    document.body.classList.add('cm-global-veiled');
    overlay.style.display = 'flex';
    showToast('Security Warning: Screen capture & screenshots are disabled.', 'error');
  };

  const handleCaptureKey = (ev) => {
    const key = String(ev.key || '');
    const lower = key.toLowerCase();
    const isScreenshotKey = key === 'PrintScreen'
      || ev.keyCode === 44
      || ((ev.metaKey || ev.ctrlKey) && ev.shiftKey && ['3', '4', '5', '6', 's'].includes(lower));
    const isScreenRecKey = (ev.metaKey || ev.ctrlKey) && ev.altKey && lower === 'r';
    const isPrintKey = (ev.ctrlKey || ev.metaKey) && lower === 'p';
    if (isScreenshotKey || isScreenRecKey || isPrintKey) {
      ev.preventDefault();
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText('').catch(() => {});
      triggerGlobalVeil('Warning: Taking screenshots, video captures, or printing pages is restricted across Celestial Meet.');
    }
  };
  window.addEventListener('keydown', handleCaptureKey, true);
  window.addEventListener('keyup', (ev) => {
    if (ev.key === 'PrintScreen' || ev.keyCode === 44) handleCaptureKey(ev);
  }, true);

  window.addEventListener('beforeprint', (ev) => {
    ev.preventDefault();
    triggerGlobalVeil('Warning: Printing or saving this page as PDF is restricted.');
  });

  document.addEventListener('contextmenu', (ev) => {
    const tag = String(ev.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || ev.target?.isContentEditable) return;
    ev.preventDefault();
  });

  document.addEventListener('dragstart', (ev) => {
    const tag = String(ev.target?.tagName || '').toLowerCase();
    if (tag === 'img' || tag === 'video' || tag === 'canvas') ev.preventDefault();
  });

  if (navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function') {
    const origGetDisplayMedia = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getDisplayMedia = async (constraints) => {
      if (!window.location.pathname.startsWith('/app/room/')) {
        triggerGlobalVeil('Warning: Screen recording and screen capture outside an authorized meeting room are blocked.');
        throw new DOMException('Screen capture is restricted on Celestial Meet pages.', 'NotAllowedError');
      }
      return origGetDisplayMedia(constraints);
    };
  }
}

let sharedAudioCtx = null;
let activeRingTimer = null;

function getAudioContext() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new Ctx();
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

export function playZoomChime(kind = 'join') {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const seq =
      kind === 'doorbell' ? [[880, 0, 0.14, 0.08], [659.25, 0.15, 0.24, 0.08]] :
      kind === 'leave' ? [[587.33, 0, 0.11, 0.055], [440, 0.11, 0.18, 0.05]] :
      kind === 'ring' ? [[783.99, 0, 0.18, 0.09], [987.77, 0.18, 0.22, 0.09], [783.99, 0.48, 0.18, 0.09], [987.77, 0.66, 0.24, 0.09]] :
      kind === 'chime' ? [[740, 0, 0.14, 0.06], [880, 0.13, 0.22, 0.06]] :
      [[523.25, 0, 0.11, 0.065], [659.25, 0.1, 0.13, 0.07], [783.99, 0.21, 0.26, 0.075]];

    for (const [freq, offset, dur, peak] of seq) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = kind === 'ring' ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, now + offset);
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.exponentialRampToValueAtTime(peak, now + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + dur + 0.02);
    }
  } catch {
    // Ignore autoplay blocks cleanly
  }
}

export function stopZoomRingtone() {
  if (activeRingTimer) {
    clearInterval(activeRingTimer);
    activeRingTimer = null;
  }
}

export function startZoomRingtone() {
  stopZoomRingtone();
  playZoomChime('ring');
  activeRingTimer = setInterval(() => {
    playZoomChime('ring');
  }, 2400);
}
