import type { AuthSession } from '../security/auth.ts';

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderAppShell(params: {
  title: string;
  session: AuthSession | null;
  routePath: string;
  origin?: string;
}): string {
  const bootstrapState = {
    authenticated: Boolean(params.session),
    user: params.session ? params.session.user : null,
    csrfToken: params.session ? params.session.csrf_token : null,
    initialRoute: params.routePath,
  };
  const safeJson = JSON.stringify(bootstrapState).replace(/</g, '\\u003c');
  const cleanOrigin = (params.origin || '').replace(/\/+$/, '');
  const shareUrl = cleanOrigin ? `${cleanOrigin}${params.routePath}` : params.routePath;
  const shareImage = cleanOrigin ? `${cleanOrigin}/icons/icon-512.png` : '/icons/icon-512.png';
  const desc = 'Celestial Meet brings virtual meetings, secure online exams, live attendance, calendar scheduling, Telegram chat, and protected notes together in one connected app.';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover" />
  <title>${escapeHtml(params.title)}</title>
  <meta name="description" content="${escapeHtml(desc)}" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="Celestial Meet" />
  <meta property="og:title" content="${escapeHtml(params.title)}" />
  <meta property="og:description" content="${escapeHtml(desc)}" />
  <meta property="og:url" content="${escapeHtml(shareUrl)}" />
  <meta property="og:image" content="${escapeHtml(shareImage)}" />
  <meta name="twitter:card" content="summary" />
  <meta name="twitter:title" content="${escapeHtml(params.title)}" />
  <meta name="twitter:description" content="${escapeHtml(desc)}" />
  <meta name="twitter:image" content="${escapeHtml(shareImage)}" />
  <meta name="theme-color" content="#0B0B0F" />
  <meta name="application-name" content="Celestial Meet" />
  <meta name="mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <meta name="apple-mobile-web-app-title" content="Celestial Meet" />
  <link rel="manifest" href="/manifest.webmanifest" />
  <link rel="apple-touch-icon" sizes="180x180" href="/icons/apple-touch-icon.png" />
  <link rel="icon" type="image/png" sizes="192x192" href="/icons/icon-192.png" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <script src="/js/theme-boot.js?v=47"></script>
  <link rel="stylesheet" href="/styles.css?v=47" />
</head>
<body>
  <a href="#main-content" class="skip-link">Skip to main content</a>
  <div id="app-root">
    <div class="boot-loading" role="status" aria-live="polite">
      <div class="boot-splash-card">
        <div class="boot-logo-badge" aria-hidden="true">
          <svg width="46" height="46" viewBox="0 0 64 64" fill="none">
            <ellipse cx="32" cy="32" rx="22" ry="9" transform="rotate(-38 32 32)" stroke="#D62828" stroke-width="5.5" stroke-linecap="round"/>
            <ellipse cx="32" cy="32" rx="22" ry="9" transform="rotate(38 32 32)" stroke="#155EEF" stroke-width="5.5" stroke-linecap="round"/>
            <circle cx="32" cy="32" r="5" fill="#155EEF"/>
          </svg>
        </div>
        <div class="boot-brand-title">Celestial Meet</div>
        <div class="boot-brand-sub">Connect · Learn · Achieve</div>
        <div class="boot-progress-track" aria-hidden="true">
          <div class="boot-progress-bar"></div>
        </div>
      </div>
    </div>
  </div>
  <div id="toast-region" class="toast-region" aria-live="polite" aria-atomic="true"></div>
  <script id="cm-bootstrap" type="application/json">${safeJson}</script>
  <script type="module" src="/js/app.js?v=47"></script>
</body>
</html>`;
}
