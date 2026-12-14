import { apiFetch, esc, formatDateTime, setCsrfToken, showToast } from '../api.js';
import { renderIcon } from '../components/logo.js';

export async function renderAdminPage(container, ctx) {
  const { user, setUser, navigate } = ctx;
  if (user.role !== 'admin') {
    container.innerHTML = `
      <div class="card-soft-red" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
        <div><strong>Access Restricted:</strong> Administrator role required to view Governance &amp; Diagnostics.</div>
        <button type="button" class="btn btn-primary btn-sm" id="adm-back-dash">Return to Dashboard</button>
      </div>`;
    document.getElementById('adm-back-dash')?.addEventListener('click', () => ctx.navigate('/app'));
    return;
  }

  const data = await apiFetch('/api/admin/overview');
  const policy = data.settings.security_policy || {};

  container.innerHTML = `
    <header class="cm-home-top" style="margin-bottom:18px;">
      <div>
        <span class="badge badge-red">GOVERNANCE &amp; SECURITY</span>
        <h1 style="margin:6px 0 2px;">Administration &amp; Security Diagnostics</h1>
        <p style="margin:0;color:var(--cm-text-muted);font-size:13.5px;">Manage platform users, role assignments, security policies, audit logs, and WebRTC/storage diagnostics.</p>
      </div>
    </header>

    <div class="stats-grid">
      <div class="stat-card"><div class="stat-label">Users</div><div class="stat-value">${data.counts.users}</div></div>
      <div class="stat-card"><div class="stat-label">Meetings</div><div class="stat-value">${data.counts.meetings}</div></div>
      <div class="stat-card"><div class="stat-label">Exams</div><div class="stat-value">${data.counts.exams}</div></div>
      <div class="stat-card"><div class="stat-label">Exam Attempts</div><div class="stat-value">${data.counts.attempts}</div></div>
      <div class="stat-card"><div class="stat-label">Library Items</div><div class="stat-value">${data.counts.library}</div></div>
      <div class="stat-card"><div class="stat-label">Recordings</div><div class="stat-value">${data.counts.recordings}</div></div>
    </div>

    <section class="auth-showcase-card cm-admin-hub-card" style="border-radius:22px;margin-bottom:20px;" aria-label="Admin workspace hub and role switcher">
      <div class="cm-admin-hub-grid">
        <div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="badge badge-blue">CONNECT. LEARN. ACHIEVE.</span>
            <span style="font-size:11.5px;color:var(--cm-blue);font-weight:700;">Admin Only Hub</span>
          </div>
          <h2 style="margin:12px 0 6px;font-size:21px;color:var(--cm-text);letter-spacing:-0.015em;">
            One calm hub for live classes, chat, exams &amp; notes
          </h2>
          <p style="margin:0;color:var(--cm-text-muted);font-size:13.5px;line-height:1.55;">
            Workspace overview and instant role-preview switcher restricted exclusively to administrators.
          </p>

          <div class="auth-feature-grid">
            <div class="auth-feature-chip" style="border-radius:12px;"><span style="color:var(--cm-blue);">${renderIcon('meetings', 15)}</span> HD Video Rooms</div>
            <div class="auth-feature-chip" style="border-radius:12px;"><span style="color:var(--cm-blue);">${renderIcon('chat', 15)}</span> Live Team Chat</div>
            <div class="auth-feature-chip" style="border-radius:12px;"><span style="color:var(--cm-red);">${renderIcon('exams', 15)}</span> Online Exams</div>
            <div class="auth-feature-chip" style="border-radius:12px;"><span style="color:var(--cm-blue);">${renderIcon('calendar', 15)}</span> Smart Calendar</div>
          </div>

          <div class="auth-guest-box" style="margin-top:14px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
              <div>
                <strong style="font-size:13.5px;display:block;color:var(--cm-text);">Test Meeting Guest Invite</strong>
                <span style="font-size:12px;color:var(--cm-text-muted);">Preview guest invite access without signing out.</span>
              </div>
              <button type="button" class="btn btn-primary btn-sm cm-pill-btn" id="admin-guest-join-btn">Open Guest Invite →</button>
            </div>
          </div>
        </div>

        <div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <strong style="font-size:12.5px;text-transform:uppercase;letter-spacing:0.06em;color:var(--cm-text-muted);">Admin Quick Role Switch</strong>
            <span style="font-size:11.5px;color:var(--cm-blue);font-weight:600;">Admin Panel Only</span>
          </div>
          <div class="list-stack" style="gap:9px;">
            <button type="button" class="auth-demo-row" data-admin-switch-email="learner@celestialmeet.edu" data-admin-switch-pass="LearnerPass!2026">
              <div style="display:flex;align-items:center;gap:10px;min-width:0;">
                <span class="auth-demo-avatar" style="background:var(--cm-blue);">MP</span>
                <div style="min-width:0;">
                  <strong style="display:block;font-size:14px;">Maya Patel · Learner</strong>
                  <span style="font-size:12px;color:var(--cm-text-muted);display:block;overflow:hidden;text-overflow:ellipsis;">learner@celestialmeet.edu</span>
                </div>
              </div>
              <span class="badge badge-blue">Switch →</span>
            </button>

            <button type="button" class="auth-demo-row" data-admin-switch-email="instructor@celestialmeet.edu" data-admin-switch-pass="InstructorPass!2026">
              <div style="display:flex;align-items:center;gap:10px;min-width:0;">
                <span class="auth-demo-avatar" style="background:#0F4CD4;">MC</span>
                <div style="min-width:0;">
                  <strong style="display:block;font-size:14px;">Dr. Marcus Chen · Instructor</strong>
                  <span style="font-size:12px;color:var(--cm-text-muted);display:block;overflow:hidden;text-overflow:ellipsis;">instructor@celestialmeet.edu</span>
                </div>
              </div>
              <span class="badge badge-blue">Switch →</span>
            </button>

            <button type="button" class="auth-demo-row" data-admin-switch-email="admin@celestialmeet.edu" data-admin-switch-pass="AdminPass!2026">
              <div style="display:flex;align-items:center;gap:10px;min-width:0;">
                <span class="auth-demo-avatar" style="background:#1E40AF;">EV</span>
                <div style="min-width:0;">
                  <strong style="display:block;font-size:14px;">Elena Vance · Administrator</strong>
                  <span style="font-size:12px;color:var(--cm-text-muted);display:block;overflow:hidden;text-overflow:ellipsis;">admin@celestialmeet.edu</span>
                </div>
              </div>
              <span class="badge badge-red">Active</span>
            </button>
          </div>
        </div>
      </div>
    </section>

    <div class="grid-2" style="margin-bottom:20px;">
      <section class="card">
        <h2 style="margin:0 0 10px;font-size:17px;">Media &amp; Storage Infrastructure Status</h2>
        <div class="list-stack">
          <div class="card-soft-blue">
            <strong>WebRTC / TURN / SFU</strong>
            <div style="font-size:13px;margin-top:4px;">${esc(data.diagnostics.media.notice)}</div>
            <div style="font-size:12px;color:var(--cm-text-muted);margin-top:6px;">
              Required TURN vars: <code>${esc(data.diagnostics.media.requiredEnvVars.turn.join(', '))}</code><br/>
              Required SFU vars: <code>${esc(data.diagnostics.media.requiredEnvVars.sfu.join(', '))}</code>
            </div>
          </div>
          <div class="card-soft-blue">
            <strong>Private Object Storage (${esc(data.diagnostics.storage.driver)})</strong>
            <div style="font-size:13px;margin-top:4px;">${esc(data.diagnostics.storage.message)}</div>
          </div>
          <div class="card-soft-blue">
            <strong>OAuth / Single Sign-On (Google &amp; Apple)</strong>
            <div style="font-size:13px;margin-top:4px;">
              Google: <strong>${data.diagnostics.oauth?.google?.configured ? 'Configured' : 'Setup Required'}</strong> ·
              Apple: <strong>${data.diagnostics.oauth?.apple?.configured ? 'Configured' : 'Setup Required'}</strong>
            </div>
            <div style="margin-top:8px;">
              <a href="#admin-oauth-card" class="btn btn-secondary btn-sm">Configure Google &amp; Apple Keys ↓</a>
            </div>
          </div>
        </div>
      </section>

      <section class="card">
        <h2 style="margin:0 0 10px;font-size:17px;">Platform Security Policy</h2>
        <form id="admin-policy-form" class="form-grid">
          <label class="checkbox-row"><input type="checkbox" id="pol-signup" ${policy.allowPublicSignup !== false ? 'checked' : ''} /> Allow Public Self-Registration (Learner / Instructor)</label>
          <label class="checkbox-row"><input type="checkbox" id="pol-consent" ${policy.requireRecordingConsent !== false ? 'checked' : ''} /> Require Recording Notice &amp; Consent</label>
          <label class="checkbox-row"><input type="checkbox" id="pol-deterrent" ${policy.examDefaultDeterrentNotice !== false ? 'checked' : ''} /> Show Honest Exam Browser-Deterrent Disclosure</label>
          <label class="checkbox-row"><input type="checkbox" id="pol-admin-toggle" ${policy.showAdminLoginToggle !== false ? 'checked' : ''} /> <span>Show Admin Login Toggle Switch on Sign-In Header</span></label>
          <label class="checkbox-row"><input type="checkbox" id="pol-admin-easy-roles" ${policy.showAdminEasyRoles !== false ? 'checked' : ''} /> <span>Enable Saved-Email Autofill Popup inside Admin Login Page (<code>/admin-login</code>)</span></label>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <button type="submit" class="btn btn-primary btn-sm">Save Platform Settings</button>
            <button type="button" class="btn btn-secondary btn-sm" id="adm-open-login-page">Open Admin Login Page ↗</button>
            <button type="button" class="btn btn-ghost btn-sm" id="adm-copy-login-url">Copy <code>/admin-login</code> Link</button>
          </div>
        </form>
      </section>
    </div>

    <section class="card" id="admin-oauth-card" style="margin-bottom:20px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px;">
        <div>
          <span class="badge badge-blue">LIVE SSO CONNECTOR</span>
          <h2 style="margin:6px 0 2px;font-size:18px;">Connect Google &amp; Apple Sign-In</h2>
          <p style="margin:0;font-size:13px;color:var(--cm-text-muted);">Save real OAuth 2.0 / OIDC credentials directly into <code>.env</code> and activate SSO immediately without restarting.</p>
        </div>
      </div>

      <div class="grid-2">
        <form id="oauth-google-form" class="pwa-platform-card form-grid">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong>Google OAuth 2.0</strong>
            <span class="badge ${data.diagnostics.oauth?.google?.configured ? 'badge-blue' : 'badge-red'}" id="adm-google-status">
              ${data.diagnostics.oauth?.google?.configured ? 'Connected' : 'Credentials Required'}
            </span>
          </div>
          <div style="font-size:12px;color:var(--cm-text-muted);">
            Callback URL: <code style="word-break:break-all;">${esc(data.diagnostics.oauth?.google?.redirectUri || '')}</code>
            <button type="button" class="btn btn-ghost btn-sm" data-copy-cb="${esc(data.diagnostics.oauth?.google?.redirectUri || '')}">Copy</button>
          </div>
          <div class="field">
            <label for="adm-g-id">Google Client ID</label>
            <input id="adm-g-id" class="input" placeholder="123456-abc.apps.googleusercontent.com" required />
          </div>
          <div class="field">
            <label for="adm-g-sec">Google Client Secret</label>
            <input id="adm-g-sec" class="input" type="password" placeholder="GOCSPX-..." required />
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="submit" class="btn btn-primary btn-sm">Connect Google SSO</button>
            ${data.diagnostics.oauth?.google?.configured ? `<button type="button" class="btn btn-secondary btn-sm" id="adm-clear-google">Disconnect</button>` : ''}
          </div>
        </form>

        <form id="oauth-apple-form" class="pwa-platform-card form-grid">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong>Sign in with Apple</strong>
            <span class="badge ${data.diagnostics.oauth?.apple?.configured ? 'badge-blue' : 'badge-red'}" id="adm-apple-status">
              ${data.diagnostics.oauth?.apple?.configured ? 'Connected' : 'Credentials Required'}
            </span>
          </div>
          <div style="font-size:12px;color:var(--cm-text-muted);">
            Callback URL: <code style="word-break:break-all;">${esc(data.diagnostics.oauth?.apple?.redirectUri || '')}</code>
            <button type="button" class="btn btn-ghost btn-sm" data-copy-cb="${esc(data.diagnostics.oauth?.apple?.redirectUri || '')}">Copy</button>
          </div>
          <div class="field">
            <label for="adm-a-id">Apple Services ID (Client ID)</label>
            <input id="adm-a-id" class="input" placeholder="edu.celestialmeet.web" required />
          </div>
          <div class="form-row">
            <div class="field">
              <label for="adm-a-team">Team ID</label>
              <input id="adm-a-team" class="input" placeholder="A1B2C3D4E5" required />
            </div>
            <div class="field">
              <label for="adm-a-key">Key ID</label>
              <input id="adm-a-key" class="input" placeholder="XYZ9876543" required />
            </div>
          </div>
          <div class="field">
            <label for="adm-a-priv">Private Key (.p8 PEM)</label>
            <textarea id="adm-a-priv" class="textarea" style="min-height:74px;font-family:monospace;font-size:12px;" placeholder="-----BEGIN PRIVATE KEY-----&#10;...&#10;-----END PRIVATE KEY-----" required></textarea>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="submit" class="btn btn-primary btn-sm">Connect Apple SSO</button>
            ${data.diagnostics.oauth?.apple?.configured ? `<button type="button" class="btn btn-secondary btn-sm" id="adm-clear-apple">Disconnect</button>` : ''}
          </div>
        </form>
      </div>
    </section>

    <section class="card" style="margin-bottom:20px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
        <h2 style="margin:0;font-size:17px;">Users &amp; Role Management</h2>
        <span class="mobile-scroll-hint">Swipe horizontally to view full table →</span>
      </div>
      <div class="table-wrap">
        <table class="cm-table">
          <thead>
            <tr><th>User</th><th>Department</th><th>Role</th><th>Status</th><th>Action</th></tr>
          </thead>
          <tbody>
            ${data.users.map((u) => {
              const isSelf = u.id === user.id;
              return `
              <tr>
                <td>
                  <strong>${esc(u.name)}</strong>${isSelf ? ` <span class="badge badge-neutral">You</span>` : ''}
                  <div style="font-size:12px;color:var(--cm-text-muted);">${esc(u.email)}</div>
                </td>
                <td>${esc(u.department)}</td>
                <td>
                  <select class="select user-role-sel" data-uid="${esc(u.id)}" aria-label="Role for ${esc(u.name)}" style="width:auto;padding:4px 8px;" ${isSelf ? 'disabled title="Cannot change your own active admin role"' : ''}>
                    ${['learner', 'instructor', 'admin'].map((r) => `<option value="${r}" ${u.role === r ? 'selected' : ''}>${r}</option>`).join('')}
                  </select>
                </td>
                <td><span class="badge ${u.is_active ? 'badge-blue' : 'badge-red'}">${u.is_active ? 'Active' : 'Disabled'}</span></td>
                <td>
                  <button type="button" class="btn btn-secondary btn-sm" data-toggle-active="${esc(u.id)}" data-cur="${u.is_active}" ${isSelf ? 'disabled title="Cannot disable your own active admin account"' : ''}>
                    ${isSelf ? 'Current Session' : u.is_active ? 'Disable' : 'Enable'}
                  </button>
                </td>
              </tr>
            `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
        <h2 style="margin:0;font-size:17px;">Recent Security &amp; Audit Events</h2>
        <span class="mobile-scroll-hint">Swipe horizontally to view full table →</span>
      </div>
      <div class="table-wrap">
        <table class="cm-table">
          <thead><tr><th>Time</th><th>Actor</th><th>Event</th><th>Entity</th><th>Severity</th></tr></thead>
          <tbody>
            ${data.auditEvents.map((ev) => `
              <tr>
                <td style="white-space:nowrap;">${esc(formatDateTime(ev.created_at))}</td>
                <td>${esc(ev.actor_name || 'Public / Guest')}</td>
                <td><code>${esc(ev.event_type)}</code></td>
                <td style="font-size:12px;">${esc(ev.entity_type)}<div style="color:var(--cm-text-muted);max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(ev.entity_id)}</div></td>
                <td><span class="badge ${ev.severity === 'warning' || ev.severity === 'alert' ? 'badge-red' : 'badge-neutral'}">${esc(ev.severity)}</span></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </section>
  `;

  document.getElementById('admin-policy-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    await apiFetch('/api/admin/settings', {
      method: 'PUT',
      json: {
        securityPolicy: {
          allowPublicSignup: document.getElementById('pol-signup').checked,
          requireRecordingConsent: document.getElementById('pol-consent').checked,
          examDefaultDeterrentNotice: document.getElementById('pol-deterrent').checked,
          showAdminLoginToggle: document.getElementById('pol-admin-toggle').checked,
          showAdminEasyRoles: document.getElementById('pol-admin-easy-roles').checked,
        },
      },
    });
    showToast('Security policy updated.');
  });

  document.getElementById('adm-open-login-page')?.addEventListener('click', () => {
    navigate('/admin-login');
  });

  document.getElementById('adm-copy-login-url')?.addEventListener('click', async () => {
    const loginUrl = `${window.location.origin}/admin-login`;
    try {
      await navigator.clipboard.writeText(loginUrl);
      showToast('Admin Login URL copied!');
    } catch {
      showToast(loginUrl);
    }
  });

  container.querySelectorAll('[data-copy-cb]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const val = btn.getAttribute('data-copy-cb');
      try {
        await navigator.clipboard.writeText(val);
        showToast('Callback URL copied!');
      } catch {
        showToast(val);
      }
    });
  });

  document.getElementById('oauth-google-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiFetch('/api/admin/oauth-config', {
        method: 'POST',
        json: {
          googleClientId: document.getElementById('adm-g-id').value.trim(),
          googleClientSecret: document.getElementById('adm-g-sec').value.trim(),
        },
      });
      showToast('Google Sign-In connected!');
      renderAdminPage(container, ctx);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('oauth-apple-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiFetch('/api/admin/oauth-config', {
        method: 'POST',
        json: {
          appleClientId: document.getElementById('adm-a-id').value.trim(),
          appleTeamId: document.getElementById('adm-a-team').value.trim(),
          appleKeyId: document.getElementById('adm-a-key').value.trim(),
          applePrivateKey: document.getElementById('adm-a-priv').value.trim(),
        },
      });
      showToast('Apple Sign-In connected!');
      renderAdminPage(container, ctx);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('adm-clear-google')?.addEventListener('click', async () => {
    await apiFetch('/api/admin/oauth-config', { method: 'POST', json: { clearProvider: 'google' } });
    showToast('Google Sign-In disconnected.');
    renderAdminPage(container, ctx);
  });

  document.getElementById('adm-clear-apple')?.addEventListener('click', async () => {
    await apiFetch('/api/admin/oauth-config', { method: 'POST', json: { clearProvider: 'apple' } });
    showToast('Apple Sign-In disconnected.');
    renderAdminPage(container, ctx);
  });

  container.querySelectorAll('.user-role-sel').forEach((sel) => {
    sel.addEventListener('change', async () => {
      try {
        await apiFetch(`/api/admin/users/${encodeURIComponent(sel.getAttribute('data-uid'))}`, {
          method: 'PATCH',
          json: { role: sel.value },
        });
        showToast('User role updated.');
      } catch (err) {
        showToast(err.message, 'error');
        renderAdminPage(container, ctx);
      }
    });
  });

  container.querySelectorAll('[data-toggle-active]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const cur = Number(btn.getAttribute('data-cur')) === 1;
        await apiFetch(`/api/admin/users/${encodeURIComponent(btn.getAttribute('data-toggle-active'))}`, {
          method: 'PATCH',
          json: { isActive: !cur },
        });
        showToast('User status updated.');
        renderAdminPage(container, ctx);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  document.getElementById('admin-guest-join-btn')?.addEventListener('click', () => {
    navigate('/join/demo-invite-cs301');
  });

  container.querySelectorAll('[data-admin-switch-email]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const email = btn.getAttribute('data-admin-switch-email');
        const password = btn.getAttribute('data-admin-switch-pass');
        const res = await apiFetch('/api/auth/login', { method: 'POST', json: { email, password } });
        setCsrfToken(res.csrfToken);
        setUser(res.user);
        showToast(`Switched view to ${res.user.name} (${res.user.role})`);
        navigate('/app');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}
