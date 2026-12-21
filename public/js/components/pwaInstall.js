import { apiFetch, esc, showToast } from '../api.js';
import { renderQrSvg } from './qrCode.js';

let deferredInstallPrompt = null;
let swRegistration = null;
let connectInfo = null;
let shareRoute = '/app/mobile'; // '/app/mobile' | '/' | '/signin'
const CUSTOM_ORIGIN_KEY = 'cm_public_share_origin';
const installListeners = new Set();

function notifyListeners() {
  for (const fn of installListeners) {
    try { fn(); } catch { /* ignore */ }
  }
}

export function initPwaRuntime() {
  if (typeof window === 'undefined') return;

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    notifyListeners();
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    showToast('Celestial Meet installed as an app!');
    notifyListeners();
  });

  if ('serviceWorker' in navigator) {
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    });
    navigator.serviceWorker.register('/sw.js', { scope: '/' })
      .then((reg) => {
        swRegistration = reg;
        reg.update().catch(() => {});
        notifyListeners();
      })
      .catch(() => { /* silent in unsupported contexts */ });
  }
}

export function onPwaStateChange(listener) {
  installListeners.add(listener);
  return () => installListeners.delete(listener);
}

async function refreshConnectInfo() {
  try {
    connectInfo = await apiFetch('/api/mobile/connect-info');
    notifyListeners();
  } catch { /* fallback to current origin */ }
}

function getCustomOrigin() {
  try {
    const raw = (localStorage.getItem(CUSTOM_ORIGIN_KEY) || '').trim();
    if (!raw) return '';
    const u = new URL(raw);
    return (u.protocol === 'http:' || u.protocol === 'https:') ? u.origin : '';
  } catch {
    return '';
  }
}

function getPhoneTargets() {
  const browserOrigin = window.location.origin;
  const isLocalHost = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(browserOrigin);
  const customOrigin = getCustomOrigin();
  const lanOrigin = connectInfo?.lanOrigins?.[0] || null;
  const phoneOrigin = customOrigin || ((isLocalHost && lanOrigin) ? lanOrigin : browserOrigin);
  const targetPath = shareRoute === '/' ? '' : shareRoute;
  const shareUrl = `${phoneOrigin}${targetPath}`;
  const phoneAppUrl = `${phoneOrigin}/app/mobile`;
  const iosClipUrl = `/api/mobile/ios-profile.mobileconfig?origin=${encodeURIComponent(phoneOrigin)}`;
  return {
    phoneOrigin,
    customOrigin,
    lanOrigin,
    shareUrl,
    phoneAppUrl,
    iosClipUrl,
    isPublicHost: !isLocalHost,
    lanAccessible: Boolean(connectInfo?.lanAccessible),
  };
}

export function getPwaStatus() {
  const ua = navigator.userAgent || '';
  const isIos = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);
  const isStandalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
  const canPromptAndroid = Boolean(deferredInstallPrompt);
  const swReady = Boolean(swRegistration?.active || navigator.serviceWorker?.controller);
  return { isIos, isAndroid, isStandalone, canPromptAndroid, swReady };
}

export async function triggerAndroidInstall() {
  if (!deferredInstallPrompt) return { outcome: 'manual' };
  deferredInstallPrompt.prompt();
  const res = await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  notifyListeners();
  return res;
}

function bindPhoneLinkControls(scopeEl, targets) {
  scopeEl.querySelectorAll('[data-share-route]').forEach((btn) => {
    btn.addEventListener('click', () => {
      shareRoute = btn.getAttribute('data-share-route') || '/app/mobile';
      notifyListeners();
    });
  });

  scopeEl.querySelector('#mobile-copy-url-btn')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(targets.shareUrl);
      showToast('Share link copied!');
    } catch {
      showToast(`Share URL: ${targets.shareUrl}`);
    }
  });

  scopeEl.querySelector('#mobile-native-share-btn')?.addEventListener('click', async () => {
    const shareTitle = shareRoute === '/' ? 'Celestial Meet Website' : 'Celestial Meet App (iOS & Android)';
    if (navigator.share) {
      try {
        await navigator.share({
          title: shareTitle,
          text: 'Join live meetings, online exams, attendance, calendar, and chat on Celestial Meet.',
          url: targets.shareUrl,
        });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(targets.shareUrl);
      showToast('Share link copied! Paste in WhatsApp, Telegram, or iMessage.');
    } catch {
      showToast(`Share link: ${targets.shareUrl}`);
    }
  });

  scopeEl.querySelector('#mobile-custom-origin-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const inp = scopeEl.querySelector('#mobile-custom-origin');
    const val = (inp?.value || '').trim();
    if (!val) {
      try { localStorage.removeItem(CUSTOM_ORIGIN_KEY); } catch { /* ignore */ }
      showToast('Reset to local Wi-Fi link.');
      notifyListeners();
      return;
    }
    try {
      const parsed = new URL(val);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        showToast('Enter an http:// or https:// URL.', 'error');
        return;
      }
      localStorage.setItem(CUSTOM_ORIGIN_KEY, parsed.origin);
      showToast('Public share link updated!');
      notifyListeners();
    } catch {
      showToast('Enter a valid URL (e.g. https://meet.example.com).', 'error');
    }
  });
}

function renderQrBanner(targets) {
  return `
    <div class="pwa-qr-card">
      <div class="pwa-qr-frame" id="mobile-qr-box">
        ${renderQrSvg(targets.shareUrl, 168)}
      </div>
      <div class="pwa-qr-details">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
          <span class="badge ${targets.customOrigin ? 'badge-blue' : targets.lanAccessible ? 'badge-blue' : 'badge-dark'}">
            ${targets.customOrigin ? 'Custom Public Link' : targets.lanAccessible ? 'Same Wi-Fi Ready' : 'Host Network'}
          </span>
          <div class="pwa-route-tabs" role="tablist" aria-label="Share target">
            ${[
              ['/app/mobile', 'Mobile App'],
              ['/', 'Website'],
              ['/signin', 'Sign In'],
            ].map(([route, label]) => `
              <button type="button" class="pwa-route-tab ${shareRoute === route ? 'active' : ''}" data-share-route="${route}">${label}</button>
            `).join('')}
          </div>
        </div>
        <strong style="display:block;font-size:16px;margin-bottom:5px;">Share or Scan to Open Website &amp; App</strong>
        <p style="margin:0 0 10px;font-size:13px;color:var(--cm-text-muted);line-height:1.5;">
          Scan with your <strong>iPhone or Android Camera</strong> on the same Wi-Fi, or copy &amp; share the link cleanly with rich Celestial Meet preview cards.
        </p>
        <div class="pwa-url-row">
          <code id="mobile-phone-url" class="pwa-url-code">${esc(targets.shareUrl)}</code>
          <button type="button" class="btn btn-primary btn-sm" id="mobile-native-share-btn">Share Link</button>
          <button type="button" class="btn btn-secondary btn-sm" id="mobile-copy-url-btn">Copy URL</button>
          <a href="${esc(targets.iosClipUrl)}" download="Celestial-Meet.mobileconfig" class="btn btn-secondary btn-sm" id="mobile-dl-ios-clip">iOS Profile</a>
        </div>
        <form id="mobile-custom-origin-form" class="pwa-origin-form">
          <input id="mobile-custom-origin" class="input pwa-origin-input" placeholder="Optional public HTTPS/tunnel URL (e.g. https://...)" value="${esc(targets.customOrigin)}" aria-label="Optional public HTTPS URL" />
          <button type="submit" class="btn btn-secondary btn-sm">Apply URL</button>
        </form>
      </div>
    </div>
  `;
}

export function openMobileInstallModal() {
  document.getElementById('pwa-install-modal')?.remove();
  if (!connectInfo) refreshConnectInfo();

  const backdrop = document.createElement('div');
  backdrop.id = 'pwa-install-modal';
  backdrop.className = 'modal-backdrop';
  document.body.appendChild(backdrop);

  const renderModal = () => {
    const status = getPwaStatus();
    const targets = getPhoneTargets();
    backdrop.innerHTML = `
      <div class="modal-card pwa-modal-card" role="dialog" aria-modal="true" aria-labelledby="pwa-modal-title">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;">
          <div style="display:flex;align-items:center;gap:12px;">
            <img src="/icons/icon-192.png" alt="Celestial Meet App Icon" width="52" height="52" style="border-radius:14px;border:1px solid var(--cm-border);" />
            <div>
              <span class="badge badge-blue">Share &amp; Install</span>
              <h2 id="pwa-modal-title" style="margin:4px 0 0;font-size:20px;">Share Celestial Meet Website &amp; App</h2>
            </div>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="close-pwa-modal" aria-label="Close">✕</button>
        </div>

        <div style="margin:14px 0;">
          ${renderQrBanner(targets)}
        </div>

        <div class="pwa-platform-grid">
          <div class="pwa-platform-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
              <strong>🤖 Android Phone (Chrome / Edge)</strong>
              <span class="badge ${status.canPromptAndroid ? 'badge-blue' : 'badge-dark'}">${status.canPromptAndroid ? '1-Tap Ready' : 'Chrome Menu'}</span>
            </div>
            <ol class="pwa-steps-list">
              <li>Scan the QR code above on Android to open <strong>Celestial Meet</strong> in Chrome.</li>
              <li>Tap <strong>Install Android App</strong> below (or <strong>⋮ Menu → Add to Home screen / Install app</strong>).</li>
            </ol>
            ${status.isStandalone
              ? `<div class="badge badge-blue" style="margin-top:8px;">✓ Running in App Mode</div>`
              : status.canPromptAndroid
                ? `<button type="button" class="btn btn-primary btn-sm" id="pwa-android-install-btn" style="width:100%;margin-top:8px;">Install Android App Now</button>`
                : ''}
          </div>

          <div class="pwa-platform-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
              <strong>🍎 Apple iPhone &amp; iPad (Safari)</strong>
              <span class="badge badge-red">Safari Native</span>
            </div>
            <ol class="pwa-steps-list">
              <li>Scan the QR code with iPhone Camera to open in <strong>Safari</strong>.</li>
              <li>Tap <strong>Share → Add to Home Screen → Add</strong>, or tap <strong>iOS Profile</strong> above.</li>
            </ol>
          </div>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:16px;padding-top:14px;border-top:1px solid var(--cm-border);gap:10px;flex-wrap:wrap;">
          <span style="font-size:12px;color:var(--cm-text-muted);">
            Service Worker: <strong>${status.swReady ? 'Active · Offline Shell Ready' : 'Registering…'}</strong>
          </span>
          <button type="button" class="btn btn-secondary btn-sm" id="done-pwa-modal">Close</button>
        </div>
      </div>
    `;

    backdrop.querySelector('#close-pwa-modal')?.addEventListener('click', close);
    backdrop.querySelector('#done-pwa-modal')?.addEventListener('click', close);
    bindPhoneLinkControls(backdrop, targets);
    backdrop.querySelector('#pwa-android-install-btn')?.addEventListener('click', async () => {
      const choice = await triggerAndroidInstall();
      if (choice.outcome === 'accepted') close();
    });
  };

  const onEsc = (e) => { if (e.key === 'Escape') close(); };
  let unsub = () => {};
  const close = () => {
    unsub();
    document.removeEventListener('keydown', onEsc);
    backdrop.remove();
  };
  document.addEventListener('keydown', onEsc);
  backdrop.addEventListener('click', (ev) => { if (ev.target === backdrop) close(); });
  unsub = onPwaStateChange(renderModal);
  renderModal();
}

export function renderMobileAppPage(container, ctx) {
  const { navigate } = ctx;
  if (!connectInfo) refreshConnectInfo();

  function draw() {
    const s = getPwaStatus();
    const targets = getPhoneTargets();

    container.innerHTML = `
      <div class="mail-hero">
        <div class="mail-hero-text">
          <span class="badge badge-blue">SHAREABLE WEBSITE &amp; MOBILE APP</span>
          <h1>Celestial Meet Share &amp; Phone App</h1>
          <p>Share Celestial Meet over Wi-Fi or your public URL, scan via QR code, and install directly onto iPhone, iPad, or Android.</p>
        </div>
        <div class="mail-hero-actions">
          ${s.canPromptAndroid && !s.isStandalone
            ? `<button type="button" class="btn btn-primary btn-sm" id="mobile-page-install">Install on This Device</button>`
            : `<button type="button" class="btn btn-primary btn-sm" id="mobile-page-guide">Open Share &amp; QR Popup</button>`}
          <button type="button" class="btn btn-secondary btn-sm mail-hero-ghost" id="mobile-goto-meetings">Meetings</button>
          <button type="button" class="btn btn-secondary btn-sm mail-hero-ghost" id="mobile-goto-chat">Team Chat</button>
        </div>
      </div>

      <div class="card" style="margin-bottom:18px;">
        ${renderQrBanner(targets)}
      </div>

      <div class="grid-3" style="margin-bottom:18px;">
        <article class="card">
          <div class="kpi-label">App Manifest</div>
          <div class="kpi-value" style="font-size:20px;color:var(--cm-blue);">Standalone Ready</div>
          <div style="font-size:12.5px;color:var(--cm-text-muted);margin-top:4px;">Display: standalone · 4 App Shortcuts</div>
        </article>
        <article class="card">
          <div class="kpi-label">Service Worker</div>
          <div class="kpi-value" style="font-size:20px;color:${s.swReady ? 'var(--cm-blue)' : 'var(--cm-text)'};">${s.swReady ? 'Active' : 'Initializing…'}</div>
          <div style="font-size:12.5px;color:var(--cm-text-muted);margin-top:4px;">Static shell cached · API traffic stays network-strict</div>
        </article>
        <article class="card">
          <div class="kpi-label">Share Reachability</div>
          <div class="kpi-value" style="font-size:20px;color:${(targets.customOrigin || targets.isPublicHost) ? 'var(--cm-blue)' : 'var(--cm-text)'};">${targets.customOrigin ? 'Public URL Set' : targets.isPublicHost ? 'Live Online' : targets.lanAccessible ? 'Wi-Fi Enabled' : 'Local Only'}</div>
          <div style="font-size:12.5px;color:var(--cm-text-muted);margin-top:4px;">${esc(targets.phoneOrigin)}</div>
        </article>
      </div>

      <div class="card" style="margin-bottom:18px;">
        <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;padding-bottom:16px;border-bottom:1px solid var(--cm-border);margin-bottom:16px;">
          <img src="/icons/icon-192.png" alt="Celestial Meet App Icon" width="60" height="60" style="border-radius:16px;box-shadow:0 6px 18px rgba(11,11,15,0.18);" />
          <div style="min-width:0;flex:1;">
            <strong style="display:block;font-size:16px;">Celestial Meet · Mobile App Installer</strong>
            <span style="font-size:13px;color:var(--cm-text-muted);">Configured with bottom tab navigation, Open Graph link cards, iOS safe areas, and Android/iOS icons.</span>
          </div>
          <span class="badge badge-dark">${esc(targets.phoneOrigin)}</span>
        </div>

        <div class="pwa-platform-grid">
          <div class="pwa-platform-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
              <strong style="font-size:15px;">🤖 Android Phone Download</strong>
              <span class="badge ${s.canPromptAndroid ? 'badge-blue' : 'badge-dark'}">${s.canPromptAndroid ? 'Install Ready' : 'Chrome / Edge'}</span>
            </div>
            <ol class="pwa-steps-list">
              <li>Scan the QR code above or open <strong>${esc(targets.phoneAppUrl)}</strong> in Chrome or Microsoft Edge on your Android phone.</li>
              <li>Tap <strong>Install This Device</strong> below (when prompted) or tap <strong>⋮ → Install app / Add to Home screen</strong>.</li>
              <li>USB alternative for full Chrome WebAPK over HTTP: run <code>adb reverse tcp:3400 tcp:3400</code> and open <code>http://localhost:3400</code> on Android.</li>
            </ol>
            ${s.canPromptAndroid && !s.isStandalone ? `<button type="button" class="btn btn-primary btn-sm" id="mobile-card-install" style="margin-top:10px;">Install Android App</button>` : ''}
          </div>

          <div class="pwa-platform-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
              <strong style="font-size:15px;">🍎 Apple iPhone &amp; iPad Download</strong>
              <span class="badge badge-red">iOS Safari</span>
            </div>
            <ol class="pwa-steps-list">
              <li><strong>Fastest (Recommended):</strong> Scan the QR code above with iPhone Camera to open in <strong>Safari</strong>, then tap <strong>Share → Add to Home Screen → Add</strong>.</li>
              <li><strong>Profile File Option:</strong> Tap <strong>iOS Profile</strong> above on iPhone Safari (or AirDrop <code>Celestial-Meet.mobileconfig</code> to your iPhone), then install under <strong>Settings → General → VPN &amp; Device Management</strong>.</li>
            </ol>
            <a href="${esc(targets.iosClipUrl)}" download="Celestial-Meet.mobileconfig" class="btn btn-secondary btn-sm" style="margin-top:10px;">Download iOS Web Clip (.mobileconfig)</a>
          </div>
        </div>
      </div>

      <div class="card">
        <strong style="display:block;font-size:15px;margin-bottom:10px;">Share Outside Your Wi-Fi Network</strong>
        <p style="margin:0;font-size:13px;color:var(--cm-text-muted);line-height:1.6;">
          Everyone on your Wi-Fi can join right now via <code>${esc(targets.lanOrigin || targets.phoneOrigin)}</code>. To share with users on different networks or mobile data, deploy this container (via the included <code>Dockerfile</code>) or expose port <code>3400</code> through a public HTTPS tunnel (e.g. <code>cloudflared tunnel --url http://127.0.0.1:3400</code>) and paste that HTTPS URL in the field above to update all QR codes and share links.
        </p>
      </div>
    `;

    bindPhoneLinkControls(container, targets);
    document.getElementById('mobile-goto-meetings')?.addEventListener('click', () => navigate('/app/meetings'));
    document.getElementById('mobile-goto-chat')?.addEventListener('click', () => navigate('/app/chat'));
    document.getElementById('mobile-page-guide')?.addEventListener('click', openMobileInstallModal);
    document.getElementById('mobile-page-install')?.addEventListener('click', triggerAndroidInstall);
    document.getElementById('mobile-card-install')?.addEventListener('click', triggerAndroidInstall);
  }

  draw();
  const unsub = onPwaStateChange(draw);
  window.__cmPageUnmount = unsub;
}
