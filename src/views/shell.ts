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
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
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
  <script>(function(){try{var t=localStorage.getItem('cm_theme');if(t==='dark'){document.documentElement.setAttribute('data-theme','dark');var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute('content','#090C14');}}catch(e){}})();</script>
  <link rel="stylesheet" href="/styles.css?v=20" />
</head>
<body>
  <a href="#main-content" class="skip-link">Skip to main content</a>
  <div id="app-root">
    <div class="boot-loading" role="status" aria-live="polite">
      <div class="boot-spinner" aria-hidden="true"></div>
      <span>Loading Celestial Meet…</span>
    </div>
  </div>
  <div id="toast-region" class="toast-region" aria-live="polite" aria-atomic="true"></div>
  <script id="cm-bootstrap" type="application/json">${safeJson}</script>
  <script type="module" src="/js/app.js?v=20"></script>
</body>
</html>`;
}
