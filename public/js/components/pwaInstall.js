import { apiFetch, esc, showToast } from '../api.js';
import { renderQrSvg } from './qrCode.js';

let deferredInstallPrompt = null;
let swRegistration = null;
let connectInfo = null;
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

function getPhoneTargets() {
  const browserOrigin = window.location.origin;
  const isLocalHost = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(browserOrigin);
  const lanOrigin = connectInfo?.lanOrigins?.[0] || null;
  const phoneOrigin = (isLocalHost && lanOrigin) ? lanOrigin : browserOrigin;
  const phoneAppUrl = `${phoneOrigin}/app/mobile`;
  const iosClipUrl = `/api/mobile/ios-profile.mobileconfig?origin=${encodeURIComponent(phoneOrigin)}`;
  return {
    phoneOrigin,
    phoneAppUrl,
    iosClipUrl,
  };
}

export function getPwaStatus() {
  const ua = navigator.userAgent || '';
  const isIos = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isIosSafari = isIos && /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|FBIOS|Instagram|Line/i.test(ua);
  const isAndroid = /Android/i.test(ua);
  const isStandalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
  const canPromptAndroid = Boolean(deferredInstallPrompt);
  const swReady = Boolean(swRegistration?.active || navigator.serviceWorker?.controller);
  return { isIos, isIosSafari, isAndroid, isStandalone, canPromptAndroid, swReady };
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
  scopeEl.querySelector('#mobile-banner-install-btn')?.addEventListener('click', triggerAndroidInstall);

  scopeEl.querySelector('#mobile-copy-url-btn')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(targets.phoneAppUrl);
      showToast('App link copied!');
    } catch {
      showToast(`App link: ${targets.phoneAppUrl}`);
    }
  });

  scopeEl.querySelector('#mobile-native-share-btn')?.addEventListener('click', async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: 'Celestial Meet Mobile App',
          text: 'Install Celestial Meet on iPhone, iPad, or Android for live classrooms, chat, and exams.',
          url: targets.phoneAppUrl,
        });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(targets.phoneAppUrl);
      showToast('App link copied! Paste in WhatsApp, Telegram, or iMessage.');
    } catch {
      showToast(`App link: ${targets.phoneAppUrl}`);
    }
  });
}

function renderQrBanner(targets, status) {
  return `
    <div class="pwa-qr-card">
      <div class="pwa-qr-frame" id="mobile-qr-box">
        ${renderQrSvg(targets.phoneAppUrl, 160)}
      </div>
      <div class="pwa-qr-details">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
          <span class="badge badge-red">MOBILE APP</span>
          ${status.isStandalone ? `<span class="badge badge-blue">Installed on Device</span>` : ''}
        </div>
        <strong style="display:block;font-size:17px;margin-bottom:6px;letter-spacing:-0.015em;">Install Celestial Meet on Your Phone</strong>
        <p style="margin:0 0 14px;font-size:13.5px;color:var(--cm-text-muted);line-height:1.55;">
          ${status.isIos && !status.isStandalone
            ? status.isIosSafari
              ? `Tap <strong>Install iPhone App</strong> below (then <strong>Settings → Profile Downloaded → Install</strong>), or tap Safari <strong>Share → Add to Home Screen</strong>.`
              : `Open this link in <strong>Safari</strong> on your iPhone, then tap <strong>Install iPhone App</strong> or <strong>Share → Add to Home Screen</strong>.`
            : `Scan the QR code with your <strong>iPhone or Android Camera</strong> to open and install Celestial Meet directly on your home screen.`}
        </p>
        <div class="pwa-url-row">
          ${status.canPromptAndroid && !status.isStandalone
            ? `<button type="button" class="btn btn-primary btn-sm" id="mobile-banner-install-btn">Install App</button>`
            : ''}
          ${status.isIos && status.isIosSafari && !status.isStandalone
            ? `<a href="${esc(targets.iosClipUrl)}" class="btn btn-primary btn-sm" id="mobile-dl-ios-clip">Install iPhone App</a>`
            : `<a href="${esc(targets.iosClipUrl)}" class="btn btn-secondary btn-sm" id="mobile-dl-ios-clip">iOS Profile</a>`}
          <button type="button" class="btn ${(status.canPromptAndroid || (status.isIos && status.isIosSafari)) && !status.isStandalone ? 'btn-secondary' : 'btn-primary'} btn-sm" id="mobile-native-share-btn">Share App Link</button>
          <button type="button" class="btn btn-secondary btn-sm" id="mobile-copy-url-btn">Copy Link</button>
        </div>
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
              <span class="badge badge-blue">Celestial Meet Mobile</span>
              <h2 id="pwa-modal-title" style="margin:4px 0 0;font-size:20px;">Download Mobile App</h2>
            </div>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="close-pwa-modal" aria-label="Close">✕</button>
        </div>

        <div style="margin:16px 0;">
          ${renderQrBanner(targets, status)}
        </div>

        <div class="pwa-platform-grid">
          <div class="pwa-platform-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
              <strong>Android (Chrome / Edge)</strong>
              <span class="badge ${status.canPromptAndroid ? 'badge-blue' : 'badge-dark'}">${status.canPromptAndroid ? '1-Tap Ready' : 'Chrome Menu'}</span>
            </div>
            <ol class="pwa-steps-list">
              <li>Scan the QR code above on Android to open <strong>Celestial Meet</strong> in Chrome.</li>
              <li>Tap <strong>Install App</strong> above or choose <strong>⋮ Menu → Install app</strong>.</li>
            </ol>
            ${status.isStandalone
              ? `<div class="badge badge-blue" style="margin-top:8px;">✓ Running in App Mode</div>`
              : status.canPromptAndroid
                ? `<button type="button" class="btn btn-primary btn-sm" id="pwa-android-install-btn" style="width:100%;margin-top:10px;">Install Android App Now</button>`
                : ''}
          </div>

          <div class="pwa-platform-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
              <strong>Apple iPhone &amp; iPad</strong>
              <span class="badge badge-red">${status.isStandalone && status.isIos ? 'Installed' : 'iOS Safari'}</span>
            </div>
            <ol class="pwa-steps-list">
              <li>Open in <strong>Safari</strong> on iPhone/iPad (or scan the QR code above with Camera).</li>
              <li>Tap <strong>Share (□↑) → Add to Home Screen</strong>, or tap <strong>${status.isIosSafari ? 'Install iPhone App' : 'iOS Profile'}</strong> then <strong>Settings → Profile Downloaded → Install</strong>.</li>
            </ol>
          </div>
        </div>

        <div style="display:flex;justify-content:flex-end;align-items:center;margin-top:16px;padding-top:14px;border-top:1px solid var(--cm-border);">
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

export function renderMobileAppPage(container) {
  if (!connectInfo) refreshConnectInfo();

  function draw() {
    const s = getPwaStatus();
    const targets = getPhoneTargets();

    container.innerHTML = `
      <div class="mail-hero">
        <div class="mail-hero-text">
          <span class="badge badge-blue">MOBILE APP</span>
          <h1>Celestial Meet Mobile App</h1>
          <p>Install Celestial Meet directly onto iPhone, iPad, or Android for full-screen classes, chat, and online exams.</p>
        </div>
        <div class="mail-hero-actions">
          ${s.canPromptAndroid && !s.isStandalone
            ? `<button type="button" class="btn btn-primary btn-sm" id="mobile-page-install">Install on This Device</button>`
            : `<button type="button" class="btn btn-primary btn-sm" id="mobile-page-guide">Open QR Popup</button>`}
        </div>
      </div>

      <div class="card" style="margin-bottom:18px;">
        ${renderQrBanner(targets, s)}
      </div>

      <div class="card">
        <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;padding-bottom:16px;border-bottom:1px solid var(--cm-border);margin-bottom:16px;">
          <img src="/icons/icon-192.png" alt="Celestial Meet App Icon" width="56" height="56" style="border-radius:16px;box-shadow:0 6px 18px rgba(15,23,42,0.16);" />
          <div style="min-width:0;flex:1;">
            <strong style="display:block;font-size:16px;">Choose Your Device Platform</strong>
            <span style="font-size:13px;color:var(--cm-text-muted);">Quick installation for Android phones, iPhones, and iPads.</span>
          </div>
        </div>

        <div class="pwa-platform-grid">
          <div class="pwa-platform-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
              <strong style="font-size:15px;">Android Phone &amp; Tablet</strong>
              <span class="badge ${s.isStandalone ? 'badge-blue' : s.canPromptAndroid ? 'badge-blue' : 'badge-dark'}">${s.isStandalone ? 'Installed' : s.canPromptAndroid ? 'Install Ready' : 'Chrome / Edge'}</span>
            </div>
            <ol class="pwa-steps-list">
              <li>Scan the QR code above on Android to open <strong>Celestial Meet</strong> in Chrome or Edge.</li>
              <li>Tap <strong>Install App</strong> above, or open the browser menu (<strong>⋮</strong>) and select <strong>Install app</strong>.</li>
            </ol>
            ${s.canPromptAndroid && !s.isStandalone ? `<button type="button" class="btn btn-primary btn-sm" id="mobile-card-install" style="margin-top:12px;">Install Android App</button>` : ''}
          </div>

          <div class="pwa-platform-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
              <strong style="font-size:15px;">Apple iPhone &amp; iPad</strong>
              <span class="badge badge-red">${s.isStandalone && s.isIos ? 'Installed' : 'iOS Safari'}</span>
            </div>
            <ol class="pwa-steps-list">
              <li>Scan the QR code with iPhone Camera (or open in <strong>Safari</strong> on your iPhone).</li>
              <li>Tap <strong>Share (□↑) → Add to Home Screen → Add</strong>, or tap <strong>Install iPhone Profile</strong> below and confirm in <strong>Settings → Profile Downloaded</strong>.</li>
            </ol>
            <a href="${esc(targets.iosClipUrl)}" class="btn ${s.isIosSafari && !s.isStandalone ? 'btn-primary' : 'btn-secondary'} btn-sm" style="margin-top:12px;">Install iPhone Profile</a>
          </div>
        </div>
      </div>
    `;

    bindPhoneLinkControls(container, targets);
    document.getElementById('mobile-page-guide')?.addEventListener('click', openMobileInstallModal);
    document.getElementById('mobile-page-install')?.addEventListener('click', triggerAndroidInstall);
    document.getElementById('mobile-card-install')?.addEventListener('click', triggerAndroidInstall);
  }

  draw();
  const unsub = onPwaStateChange(draw);
  window.__cmPageUnmount = unsub;
}
