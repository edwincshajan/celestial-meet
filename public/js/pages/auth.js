import { apiFetch, esc, renderThemeToggleBtn, setCsrfToken, showToast } from '../api.js';
import { renderLogo } from '../components/logo.js';

const SAVED_ADMIN_EMAILS_KEY = 'cm_saved_admin_emails';

function loadSavedAdminEmails() {
  try {
    const raw = localStorage.getItem(SAVED_ADMIN_EMAILS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x) => x && typeof x.email === 'string') : [];
  } catch {
    return [];
  }
}

function saveAdminEmailEntry(email, name = '') {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return;
  const list = loadSavedAdminEmails().filter((x) => x.email !== cleanEmail);
  list.unshift({ email: cleanEmail, name: String(name || '').trim(), lastUsedAt: Date.now() });
  try {
    localStorage.setItem(SAVED_ADMIN_EMAILS_KEY, JSON.stringify(list.slice(0, 8)));
  } catch { /* ignore storage quota */ }
}

function removeSavedAdminEmailEntry(email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const next = loadSavedAdminEmails().filter((x) => x.email !== cleanEmail);
  try {
    localStorage.setItem(SAVED_ADMIN_EMAILS_KEY, JSON.stringify(next));
  } catch { /* ignore */ }
}

export async function renderAuthPage(root, ctx, mode = 'signin') {
  const { navigate, setUser, query } = ctx;
  let activeUser = ctx.user || null;
  const nextPath = query.get('next') || '/app';
  const oauthError = query.get('oauth_error') || '';
  let activeMode = mode; // 'signin' | 'register' | 'admin'
  let providers = {
    google: { configured: false, missingEnvVars: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'], redirectUri: `${window.location.origin}/api/auth/oauth/google/callback` },
    apple: { configured: false, missingEnvVars: ['APPLE_CLIENT_ID', 'APPLE_TEAM_ID', 'APPLE_KEY_ID', 'APPLE_PRIVATE_KEY'], redirectUri: `${window.location.origin}/api/auth/oauth/apple/callback` },
    adminLoginConfig: { showLoginToggle: true, showEasyRoleLogins: true },
  };

  try {
    providers = await apiFetch('/api/auth/providers');
  } catch { /* fallback to defaults */ }
  let adminQuickExpanded = providers.adminLoginConfig?.showEasyRoleLogins !== false;

  const GOOGLE_SVG = `<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.52 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47c-.28 1.48-1.12 2.74-2.39 3.58v3h3.87c2.26-2.08 3.57-5.15 3.57-8.82z"/><path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.94-2.91l-3.87-3c-1.08.72-2.45 1.15-4.07 1.15-3.13 0-5.78-2.11-6.73-4.96H1.28v3.09C3.25 21.3 7.31 24 12 24z"/><path fill="#FBBC05" d="M5.27 14.28A7.12 7.12 0 0 1 4.9 12c0-.79.14-1.56.37-2.28V6.63H1.28A11.99 11.99 0 0 0 0 12c0 1.94.46 3.77 1.28 5.37l3.99-3.09z"/><path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.25 2.7 1.28 6.63l3.99 3.09c.95-2.85 3.6-4.97 6.73-4.97z"/></svg>`;
  const APPLE_SVG = `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45z"/></svg>`;

  function showOAuthSetupModal(providerName, info) {
    document.getElementById('oauth-setup-modal')?.remove();
    const isGoogle = providerName === 'Google';
    const isAdminUser = activeUser?.role === 'admin';
    const originUrl = window.location.origin;
    const consoleUrl = isGoogle
      ? 'https://console.cloud.google.com/apis/credentials'
      : 'https://developer.apple.com/account/resources/identifiers/list/serviceId';
    const backdrop = document.createElement('div');
    backdrop.id = 'oauth-setup-modal';
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `
      <div class="modal-card" style="max-width:600px;" role="dialog" aria-modal="true" aria-labelledby="oauth-setup-title">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
          <div>
            <span class="badge badge-blue">Connect ${esc(providerName)} OAuth</span>
            <h2 id="oauth-setup-title" style="margin:6px 0 0;font-size:20px;">${esc(providerName)} Sign-In Setup</h2>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="close-oauth-modal" aria-label="Close">✕</button>
        </div>
        <p style="margin:0 0 12px;font-size:14px;color:var(--cm-text-muted);line-height:1.5;">
          ${isGoogle
            ? 'Google OAuth 2.0 is free and ready to connect. Create a free Web OAuth Client ID in Google Cloud Console and save your Client ID & Secret in Admin Console or Render Environment.'
            : 'Sign in with Apple backend endpoints are ready. Note: Apple requires a paid Apple Developer Program account ($99/yr) to create a Services ID &amp; .p8 signing key.'}
        </p>
        <div class="card-soft-blue" style="margin-bottom:12px;font-size:13px;">
          <strong>${isGoogle ? 'Quick Google OAuth Steps (Free):' : 'Apple Developer Portal Steps:'}</strong>
          <ol style="margin:6px 0 0;padding-left:18px;line-height:1.55;">
            ${isGoogle
              ? `<li>Open <a href="${consoleUrl}" target="_blank" rel="noopener noreferrer" style="color:var(--cm-blue);font-weight:600;">Google Cloud Console → Credentials ↗</a> and click <strong>Create Credentials → OAuth client ID (Web application)</strong>.</li>
                 <li>Add the <strong>Authorized JavaScript Origin</strong> &amp; <strong>Redirect URI</strong> below.</li>
                 <li>Save <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code> in Admin Console (or Render Environment Variables).</li>`
              : `<li>Open <a href="${consoleUrl}" target="_blank" rel="noopener noreferrer" style="color:var(--cm-blue);font-weight:600;">Apple Developer → Services IDs ↗</a>, create a Services ID, and enable <strong>Sign in with Apple</strong>.</li>
                 <li>Add your domain and the <strong>Return URL</strong> below.</li>
                 <li>Generate a <code>.p8</code> Key and save Services ID, Team ID, Key ID, and Key in Admin Console (or Render Env).</li>`}
          </ol>
        </div>
        <div style="display:grid;gap:8px;margin-bottom:16px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:12.5px;color:var(--cm-text-muted);padding:8px 10px;background:var(--cm-bg);border:1px solid var(--cm-border);border-radius:8px;">
            <div style="min-width:0;overflow:hidden;text-overflow:ellipsis;"><strong>Origin / Domain:</strong> <code style="word-break:break-all;">${esc(originUrl)}</code></div>
            <button type="button" class="btn btn-secondary btn-sm" id="copy-oauth-origin">Copy Origin</button>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:12.5px;color:var(--cm-text-muted);padding:8px 10px;background:var(--cm-bg);border:1px solid var(--cm-border);border-radius:8px;">
            <div style="min-width:0;overflow:hidden;text-overflow:ellipsis;"><strong>Callback / Return URL:</strong> <code style="word-break:break-all;">${esc(info.redirectUri)}</code></div>
            <button type="button" class="btn btn-secondary btn-sm" id="copy-oauth-cb">Copy Callback</button>
          </div>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
          <a href="${consoleUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm">Open ${isGoogle ? 'Google Console ↗' : 'Apple Developer ↗'}</a>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn-ghost btn-sm" id="ok-oauth-modal">Use Email / Demo</button>
            <button type="button" class="btn btn-primary btn-sm" id="open-admin-oauth-setup">
              ${isAdminUser ? 'Open Admin SSO Connector →' : 'Sign In as Admin to Connect →'}
            </button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);
    const close = () => {
      document.removeEventListener('keydown', onEsc);
      backdrop.remove();
    };
    const onEsc = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onEsc);
    backdrop.querySelector('#close-oauth-modal').addEventListener('click', close);
    backdrop.querySelector('#ok-oauth-modal').addEventListener('click', close);
    backdrop.querySelector('#copy-oauth-origin').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(originUrl);
        showToast('Origin URL copied!');
      } catch {
        showToast(originUrl);
      }
    });
    backdrop.querySelector('#copy-oauth-cb').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(info.redirectUri);
        showToast('Callback URL copied!');
      } catch {
        showToast(info.redirectUri);
      }
    });
    backdrop.querySelector('#open-admin-oauth-setup').addEventListener('click', () => {
      close();
      if (isAdminUser) {
        navigate('/app/admin');
        return;
      }
      navigate(`/signin?next=${encodeURIComponent('/app/admin')}`);
      showToast('Sign in with an Administrator account to open SSO Connect.');
    });
    backdrop.addEventListener('click', (ev) => { if (ev.target === backdrop) close(); });
  }

  function draw() {
    const isAdminMode = activeMode === 'admin';
    const isSignIn = activeMode === 'signin' || isAdminMode;
    const showAdminSwitch = providers.adminLoginConfig?.showLoginToggle !== false;
    const savedEmailsAllowed = providers.adminLoginConfig?.showEasyRoleLogins !== false;
    const showSavedPopup = isAdminMode && savedEmailsAllowed && adminQuickExpanded;
    root.innerHTML = `
      <header class="landing-header auth-top-header">
        <div class="landing-header-inner">
          <a href="/" id="auth-home-link" style="text-decoration:none;">${renderLogo({ darkBg: false })}</a>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            ${(showAdminSwitch || isAdminMode) ? `
              <button type="button" class="cm-mini-toggle ${isAdminMode ? 'is-on' : ''}" id="auth-admin-toggle" role="switch" aria-checked="${isAdminMode ? 'true' : 'false'}" title="Switch between Member Login and Admin Panel Login">
                <span class="cm-mini-toggle-lbl">Admin</span>
                <span class="cm-switch-track"><span class="cm-switch-thumb"></span></span>
              </button>
            ` : ''}
            <button type="button" class="btn btn-secondary btn-sm cm-pill-btn" style="white-space:nowrap;flex-shrink:0;" id="auth-back-btn">← Home</button>
            ${renderThemeToggleBtn()}
          </div>
        </div>
      </header>
      <div class="auth-page-backdrop">
      <main id="main-content" class="auth-main">
        ${activeUser ? `
          <div class="card-soft-blue" style="margin-bottom:18px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
            <div style="font-size:13.5px;">
              <strong>Signed in as ${esc(activeUser.name)}</strong>
              <span style="color:var(--cm-text-muted);margin-left:6px;">(${esc(activeUser.email)} · ${esc(activeUser.role.toUpperCase())})</span>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn btn-primary btn-sm" id="auth-session-continue">Continue to ${activeUser.role === 'admin' && isAdminMode ? 'Admin Panel' : 'Workspace'} →</button>
              <button type="button" class="btn btn-secondary btn-sm" id="auth-session-signout">Sign Out</button>
            </div>
          </div>
        ` : ''}
        <div class="auth-split-grid auth-single">
          <section class="cm-auth-card" style="display:flex;flex-direction:column;justify-content:space-between;">
            <div>
              <div class="cm-mob-only-btn" style="justify-content:space-between;align-items:center;width:100%;margin-bottom:8px;gap:8px;">
                ${(showAdminSwitch || isAdminMode) ? `
                  <button type="button" class="cm-mini-toggle ${isAdminMode ? 'is-on' : ''}" data-mob-admin-toggle role="switch" aria-checked="${isAdminMode ? 'true' : 'false'}">
                    <span class="cm-mini-toggle-lbl">Admin</span>
                    <span class="cm-switch-track"><span class="cm-switch-thumb"></span></span>
                  </button>
                ` : '<span></span>'}
                ${renderThemeToggleBtn()}
              </div>
              ${isAdminMode ? `
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:14px;padding:8px 12px;border-radius:14px;background:var(--cm-bg);border:1px solid var(--cm-border);">
                  <span style="font-size:12.5px;font-weight:700;color:var(--cm-text);">Admin Easy Login</span>
                  <div style="display:flex;align-items:center;gap:8px;">
                    ${savedEmailsAllowed ? `
                      <button type="button" class="cm-mini-toggle ${adminQuickExpanded ? 'is-on' : ''}" id="admin-easy-panel-toggle" role="switch" aria-checked="${adminQuickExpanded ? 'true' : 'false'}" title="Auto-suggest saved admin emails while typing">
                        <span class="cm-mini-toggle-lbl">Saved Emails</span>
                        <span class="cm-switch-track"><span class="cm-switch-thumb"></span></span>
                      </button>
                    ` : ''}
                    <button type="button" class="btn btn-ghost btn-sm" id="admin-back-member" style="padding:4px 8px;font-size:12px;">Member</button>
                  </div>
                </div>
              ` : `
                <div class="auth-segmented" role="tablist" aria-label="Authentication mode" style="border-radius:999px;padding:4px;">
                  <button type="button" role="tab" aria-selected="${isSignIn}" class="auth-seg-btn ${isSignIn ? 'active' : ''}" id="tab-signin" style="border-radius:999px;">Sign In</button>
                  <button type="button" role="tab" aria-selected="${!isSignIn}" class="auth-seg-btn ${!isSignIn ? 'active' : ''}" id="tab-register" style="border-radius:999px;">Sign Up</button>
                </div>
              `}

              <div class="cm-auth-header">
                <span class="badge ${isAdminMode ? 'badge-red' : 'badge-blue'}" style="margin-bottom:10px;font-size:10.5px;">${isAdminMode ? 'ADMIN PANEL LOGIN' : isSignIn ? 'WORKSPACE SIGN IN' : 'NEW ACCOUNT'}</span>
                <h1>${isAdminMode ? 'Admin Console Sign In' : isSignIn ? 'Welcome back' : 'Create your account'}</h1>
                <p>
                  ${isAdminMode
                    ? (showSavedPopup ? 'Type or tap Email Address to pop up your saved admin email; browser password autofill completes saved credentials.' : 'Sign in with your administrator email and password.')
                    : isSignIn
                      ? 'Enter your credentials to enter Celestial Meet'
                      : `Already have an account? <button type="button" class="auth-link-btn" id="switch-to-signin-top">Sign In</button>`}
                </p>
              </div>

              <div id="auth-error" class="card-soft-red" style="display:${oauthError ? 'block' : 'none'};margin-bottom:14px;font-size:13.5px;color:var(--cm-red);font-weight:600;border-radius:16px;" role="alert">${esc(oauthError)}</div>

              <form id="auth-form" class="form-grid" style="gap:14px;" autocomplete="${isAdminMode && !showSavedPopup ? 'off' : 'on'}">
                ${!isSignIn ? `
                  <div class="field">
                    <label for="auth-name" style="padding-left:6px;">Full Name</label>
                    <input id="auth-name" class="cm-pill-input" type="text" required minlength="2" autocomplete="name" placeholder="Jordan Taylor" />
                  </div>
                  <div class="form-row">
                    <div class="field">
                      <label for="auth-role" style="padding-left:6px;">Account Role</label>
                      <select id="auth-role" class="select" style="height:46px;border-radius:999px;border:1.5px solid var(--cm-border-strong);padding:0 16px;">
                        <option value="learner">Learner</option>
                        <option value="instructor">Instructor</option>
                      </select>
                    </div>
                    <div class="field">
                      <label for="auth-dept" style="padding-left:6px;">Department</label>
                      <input id="auth-dept" class="cm-pill-input" type="text" value="Computer Science" placeholder="Computer Science" />
                    </div>
                  </div>
                ` : ''}
                <div class="field" style="position:relative;">
                  <label for="auth-email" style="padding-left:6px;">Email Address</label>
                  <input id="auth-email" name="username" class="cm-pill-input" type="email" required autocomplete="${isAdminMode ? (showSavedPopup ? 'username' : 'off') : 'email'}" placeholder="you@celestialmeet.edu" />
                  <div id="admin-email-suggest-menu" class="mail-autocomplete-menu" role="listbox" hidden style="top:100%;left:0;right:0;margin-top:4px;z-index:40;"></div>
                </div>
                <div class="field">
                  <label for="auth-password" style="padding-left:6px;">Password</label>
                  <div class="auth-pw-wrap">
                    <input id="auth-password" name="password" class="cm-pill-input" style="padding-right:64px;" type="password" required autocomplete="${isAdminMode && !showSavedPopup ? 'off' : (isSignIn ? 'current-password' : 'new-password')}" minlength="${!isSignIn ? 8 : 1}" placeholder="${!isSignIn ? 'Minimum 8 characters' : '••••••••'}" />
                    <button type="button" class="auth-pw-toggle" id="auth-pw-toggle" style="right:12px;" aria-label="Show password">Show</button>
                  </div>
                </div>
                <button type="submit" class="btn ${isAdminMode ? 'btn-danger' : 'btn-primary'} cm-pill-btn-lg" id="auth-submit-btn" style="width:100%;margin-top:6px;">
                  ${isAdminMode ? 'Open Admin Panel' : isSignIn ? 'Login' : 'Continue'}
                </button>
              </form>

              <div class="auth-divider" style="margin:20px 0 14px;">${isSignIn ? 'Or continue with' : 'Or sign up with'}</div>

              <div class="oauth-stack cm-oauth-pills" aria-label="Single Sign-On providers">
                <button type="button" class="btn btn-oauth-google cm-pill-btn" id="btn-oauth-google" title="Continue with Google" aria-label="Continue with Google">
                  ${GOOGLE_SVG}
                  <span>Google</span>
                </button>
                <button type="button" class="btn btn-oauth-apple cm-pill-btn" id="btn-oauth-apple" title="Continue with Apple" aria-label="Continue with Apple">
                  ${APPLE_SVG}
                  <span>Apple</span>
                </button>
              </div>
              ${(providers.google.configured || providers.apple.configured) ? `
                <div style="display:flex;justify-content:center;gap:12px;flex-wrap:wrap;margin-top:6px;font-size:11.5px;color:var(--cm-blue);font-weight:600;">
                  ${providers.google.configured ? '<span>✓ Google Ready</span>' : ''}
                  ${providers.apple.configured ? '<span>✓ Apple Ready</span>' : ''}
                </div>
              ` : ''}
            </div>

            <div>
              <div class="auth-switch-foot" style="border-top:none;padding-top:10px;">
                ${isAdminMode
                  ? `Regular user? <button type="button" class="auth-link-btn" id="switch-to-signin">Switch to Member Login</button>`
                  : isSignIn
                    ? `New to Celestial Meet? <button type="button" class="auth-link-btn" id="switch-to-register">Sign Up</button>`
                    : `Already have an account? <button type="button" class="auth-link-btn" id="switch-to-signin">Login</button>`}
              </div>
              ${!isSignIn ? `<p class="cm-auth-terms">By creating an account you agree to our Academic Terms of Use &amp; Privacy Policy.</p>` : ''}
            </div>
          </section>
        </div>
      </main>
      </div>
    `;

    const switchMode = (nextMode) => {
      activeMode = nextMode;
      const targetPath = nextMode === 'admin' ? '/admin-login' : nextMode === 'register' ? '/register' : '/signin';
      const targetUrl = targetPath + window.location.search;
      if (window.location.pathname + window.location.search !== targetUrl) {
        window.history.replaceState({}, '', targetUrl);
      }
      draw();
    };

    document.getElementById('auth-home-link')?.addEventListener('click', (e) => { e.preventDefault(); navigate('/'); });
    document.getElementById('auth-back-btn')?.addEventListener('click', () => navigate('/'));
    document.getElementById('auth-session-continue')?.addEventListener('click', () => {
      navigate(activeUser?.role === 'admin' && isAdminMode ? '/app/admin' : '/app');
    });
    document.getElementById('auth-session-signout')?.addEventListener('click', async () => {
      try {
        await apiFetch('/api/auth/logout', { method: 'POST', json: {} });
      } catch { /* ignore expired session */ } finally {
        setCsrfToken(null);
        setUser(null);
        activeUser = null;
        showToast('Signed out.');
        draw();
      }
    });
    document.getElementById('tab-signin')?.addEventListener('click', () => switchMode('signin'));
    document.getElementById('tab-register')?.addEventListener('click', () => switchMode('register'));
    document.getElementById('switch-to-register')?.addEventListener('click', () => switchMode('register'));
    document.getElementById('switch-to-signin')?.addEventListener('click', () => switchMode('signin'));
    document.getElementById('switch-to-signin-top')?.addEventListener('click', () => switchMode('signin'));
    document.getElementById('auth-admin-toggle')?.addEventListener('click', () => switchMode(isAdminMode ? 'signin' : 'admin'));
    root.querySelector('[data-mob-admin-toggle]')?.addEventListener('click', () => switchMode(isAdminMode ? 'signin' : 'admin'));
    document.getElementById('admin-back-member')?.addEventListener('click', () => switchMode('signin'));
    document.getElementById('admin-easy-panel-toggle')?.addEventListener('click', () => {
      adminQuickExpanded = !adminQuickExpanded;
      draw();
    });

    const emailInp = document.getElementById('auth-email');
    const pwInp = document.getElementById('auth-password');
    const suggestMenu = document.getElementById('admin-email-suggest-menu');

    const tryBrowserCredentialAutofill = async () => {
      if (!showSavedPopup || !navigator.credentials?.get || !window.PasswordCredential) return;
      try {
        const cred = await navigator.credentials.get({ password: true, mediation: 'optional' });
        if (cred && cred.type === 'password') {
          if (emailInp && cred.id) emailInp.value = cred.id;
          if (pwInp && cred.password) pwInp.value = cred.password;
        }
      } catch { /* ignore unsupported mediation */ }
    };

    const renderEmailSuggestions = () => {
      if (!suggestMenu || !emailInp || !showSavedPopup) return;
      const q = emailInp.value.trim().toLowerCase();
      const saved = loadSavedAdminEmails().filter((item) => !q || item.email.includes(q) || (item.name || '').toLowerCase().includes(q));
      if (saved.length === 0) {
        suggestMenu.innerHTML = `
          <div style="padding:10px 12px;font-size:12px;color:var(--cm-text-muted);">
            No saved admin emails on this device yet. Sign in once as Admin to save email &amp; enable browser password autofill.
          </div>
        `;
      } else {
        suggestMenu.innerHTML = saved.map((item) => `
          <div class="mail-autocomplete-item" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <button type="button" data-pick-admin-email="${esc(item.email)}" style="flex:1;min-width:0;text-align:left;background:none;border:none;color:inherit;cursor:pointer;padding:2px 0;">
              <strong style="display:block;font-size:13px;">${esc(item.email)}</strong>
              ${item.name ? `<span style="font-size:11.5px;color:var(--cm-text-muted);">${esc(item.name)} · Saved Admin Email</span>` : ''}
            </button>
            <button type="button" class="btn btn-ghost btn-sm" data-forget-admin-email="${esc(item.email)}" title="Remove saved email" style="padding:2px 6px;">✕</button>
          </div>
        `).join('');
      }
      suggestMenu.hidden = false;

      suggestMenu.querySelectorAll('[data-pick-admin-email]').forEach((btn) => {
        btn.addEventListener('mousedown', (ev) => {
          ev.preventDefault();
          const chosen = btn.getAttribute('data-pick-admin-email') || '';
          emailInp.value = chosen;
          suggestMenu.hidden = true;
          tryBrowserCredentialAutofill().finally(() => {
            if (pwInp && !pwInp.value) pwInp.focus();
          });
        });
      });

      suggestMenu.querySelectorAll('[data-forget-admin-email]').forEach((btn) => {
        btn.addEventListener('mousedown', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          removeSavedAdminEmailEntry(btn.getAttribute('data-forget-admin-email') || '');
          renderEmailSuggestions();
        });
      });
    };

    if (showSavedPopup && emailInp) {
      emailInp.addEventListener('focus', () => {
        renderEmailSuggestions();
        if (!emailInp.value && pwInp && !pwInp.value) tryBrowserCredentialAutofill();
      });
      emailInp.addEventListener('input', renderEmailSuggestions);
      emailInp.addEventListener('blur', () => {
        setTimeout(() => { if (suggestMenu) suggestMenu.hidden = true; }, 140);
      });
    }

    document.getElementById('auth-pw-toggle')?.addEventListener('click', () => {
      const pwInput = document.getElementById('auth-password');
      const toggleBtn = document.getElementById('auth-pw-toggle');
      if (!pwInput || !toggleBtn) return;
      const show = pwInput.type === 'password';
      pwInput.type = show ? 'text' : 'password';
      toggleBtn.textContent = show ? 'Hide' : 'Show';
      toggleBtn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    });

    document.getElementById('btn-oauth-google')?.addEventListener('click', () => {
      if (!providers.google.configured) {
        showOAuthSetupModal('Google', providers.google);
        return;
      }
      window.location.href = `/api/auth/oauth/google/start?next=${encodeURIComponent(nextPath)}`;
    });

    document.getElementById('btn-oauth-apple')?.addEventListener('click', () => {
      if (!providers.apple.configured) {
        showOAuthSetupModal('Apple', providers.apple);
        return;
      }
      window.location.href = `/api/auth/oauth/apple/start?next=${encodeURIComponent(nextPath)}`;
    });

    const errBox = document.getElementById('auth-error');

    async function doLogin(email, password, customDest = null) {
      const data = await apiFetch('/api/auth/login', { method: 'POST', json: { email, password } });
      if (isAdminMode && !customDest && data.user.role !== 'admin') {
        try { await apiFetch('/api/auth/logout', { method: 'POST', json: {} }); } catch { /* ignore */ }
        throw new Error('Administrator account required for Admin Console Sign In.');
      }
      if (data.user.role === 'admin') {
        saveAdminEmailEntry(data.user.email, data.user.name);
        if (window.PasswordCredential && navigator.credentials?.store) {
          try {
            await navigator.credentials.store(new window.PasswordCredential({ id: data.user.email, name: data.user.name, password }));
          } catch { /* ignore if user declined credential prompt */ }
        }
      }
      setCsrfToken(data.csrfToken);
      setUser(data.user);
      showToast(`Signed in as ${data.user.name} (${data.user.role})`);
      const fallback = isAdminMode ? '/app/admin' : '/app';
      navigate(customDest || (nextPath.startsWith('/app') || nextPath.startsWith('/join/') ? nextPath : fallback));
    }

    document.getElementById('auth-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      errBox.style.display = 'none';
      const email = document.getElementById('auth-email').value;
      const password = document.getElementById('auth-password').value;
      try {
        if (isSignIn) {
          await doLogin(email, password);
        } else {
          const name = document.getElementById('auth-name').value;
          const role = document.getElementById('auth-role').value;
          const department = document.getElementById('auth-dept').value;
          const data = await apiFetch('/api/auth/register', {
            method: 'POST',
            json: { name, email, password, role, department },
          });
          setCsrfToken(data.csrfToken);
          setUser(data.user);
          showToast(`Welcome to Celestial Meet, ${data.user.name}!`);
          navigate(nextPath.startsWith('/app') || nextPath.startsWith('/join/') ? nextPath : '/app');
        }
      } catch (err) {
        errBox.textContent = err.message;
        errBox.style.display = 'block';
      }
    });
  }

  draw();
}

export async function renderGuestInvitePage(root, ctx, token) {
  const { user, navigate } = ctx;
  root.innerHTML = `
    <header class="landing-header">
      <div class="landing-header-inner">
        <a href="/" id="guest-home-link" style="text-decoration:none;">${renderLogo({ darkBg: true })}</a>
        <button type="button" class="btn btn-secondary btn-sm" id="guest-signin-btn">${user ? 'Back to App' : 'Sign In'}</button>
      </div>
    </header>
    <main id="main-content" style="max-width:560px;margin:48px auto;padding:0 20px;">
      <div class="card" id="invite-card">
        <div class="boot-spinner"></div>
        <p>Validating invite link…</p>
      </div>
    </main>
  `;
  document.getElementById('guest-home-link')?.addEventListener('click', (e) => { e.preventDefault(); navigate('/'); });
  document.getElementById('guest-signin-btn')?.addEventListener('click', () => navigate(user ? '/app' : `/signin?next=${encodeURIComponent('/join/' + token)}`));

  const card = document.getElementById('invite-card');
  try {
    const data = await apiFetch(`/api/meetings/invite-info/${encodeURIComponent(token)}`);
    const m = data.meeting;
    const isEnded = m.status === 'ended';
    const mustSignIn = !user && !m.allow_guests;

    card.innerHTML = `
      <span class="badge ${m.status === 'live' ? 'badge-red' : m.status === 'waiting' ? 'badge-blue' : 'badge-neutral'}">${esc(m.status.toUpperCase())}</span>
      <h1 style="margin:10px 0 6px;font-size:22px;">${esc(m.title)}</h1>
      <p style="margin:0 0 14px;color:var(--cm-text-muted);font-size:14px;">${esc(m.description || 'Celestial Meet Virtual Room')} · Host: <strong>${esc(m.host_name)}</strong></p>
      ${isEnded ? `
        <div class="card-soft-red" style="margin-bottom:14px;font-size:13.5px;">
          This meeting session has ended and is no longer accepting new participants.
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-primary" id="ended-back-btn">${user ? 'Browse Active Meetings' : 'Return Home'}</button>
        </div>
      ` : `
        <div class="card-soft-blue" style="margin-bottom:16px;font-size:13px;">
          <strong>Before Joining:</strong> Camera and microphone permissions will only be requested after you confirm inside the room preview.
        </div>
        ${mustSignIn ? `
          <div class="card-soft-red" style="margin-bottom:14px;font-size:13.5px;">
            The host restricted this invite to signed-in Celestial Meet accounts.
          </div>
          <button type="button" class="btn btn-primary" id="invite-login-req">Sign In to Join</button>
        ` : `
          <form id="guest-join-form" class="form-grid">
            ${user ? `
              <p style="margin:0;font-size:14px;">Joining as <strong>${esc(user.name)}</strong> (${esc(user.email)})</p>
            ` : `
              <div class="field">
                <label for="guest-display-name">Display Name (Guest Access)</label>
                <input id="guest-display-name" class="input" type="text" required minlength="2" maxlength="80" placeholder="Enter your name" />
              </div>
            `}
            ${m.passcode_required ? `
              <div class="field">
                <label for="guest-passcode">Meeting Passcode</label>
                <input id="guest-passcode" class="input" type="text" required placeholder="Enter meeting passcode" />
              </div>
            ` : ''}
            <div id="guest-join-err" style="display:none;color:var(--cm-red);font-size:13px;font-weight:600;"></div>
            <button type="submit" class="btn btn-primary btn-lg">Join Meeting Room</button>
          </form>
        `}
      `}
    `;

    document.getElementById('ended-back-btn')?.addEventListener('click', () => navigate(user ? '/app/meetings' : '/'));

    document.getElementById('invite-login-req')?.addEventListener('click', () => navigate(`/signin?next=${encodeURIComponent('/join/' + token)}`));
    document.getElementById('guest-join-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = document.getElementById('guest-join-err');
      errEl.style.display = 'none';
      try {
        const displayName = user ? user.name : document.getElementById('guest-display-name').value;
        const passcode = document.getElementById('guest-passcode')?.value?.trim() || undefined;
        const joined = await apiFetch('/api/meetings/join-by-invite', {
          method: 'POST',
          json: { token, displayName, passcode },
        });
        sessionStorage.setItem(`cm_ticket_${joined.meetingId}`, JSON.stringify(joined));
        navigate(`/room/${encodeURIComponent(joined.meetingId)}`);
      } catch (err) {
        errEl.textContent = err.message;
        errEl.style.display = 'block';
      }
    });
  } catch (err) {
    card.innerHTML = `
      <span class="badge badge-red">Invite Unavailable</span>
      <h1 style="margin:10px 0 8px;font-size:20px;">Unable to open invite link</h1>
      <p style="color:var(--cm-text-muted);">${esc(err.message)}</p>
      <button type="button" class="btn btn-secondary" id="err-back-home">Return Home</button>
    `;
    document.getElementById('err-back-home')?.addEventListener('click', () => navigate('/'));
  }
}
