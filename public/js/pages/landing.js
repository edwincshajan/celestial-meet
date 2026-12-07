import { esc } from '../api.js';
import { renderIcon, renderLogo } from '../components/logo.js';
import { getPwaStatus, openMobileInstallModal } from '../components/pwaInstall.js';

const SUITE_MODULES = [
  { id: 'meetings', route: '/app/meetings', title: 'Meetings', category: 'Communication', icon: 'meetings', tone: 'blue', desc: 'Host virtual meetings with WebRTC video, screen sharing, waiting rooms, and hashed invite tokens.' },
  { id: 'chat', route: '/app/chat', title: 'Chat', category: 'Communication', icon: 'chat', tone: 'blue', desc: 'Connect learners and educators across course channels and live sessions with instant messaging.' },
  { id: 'mail', route: '/app/mail', title: 'Mail & Calendar', category: 'Communication', icon: 'mail', tone: 'blue', desc: 'Coordinate course inbox threads alongside your academic calendar and event reminders.' },
  { id: 'scheduler', route: '/app/scheduler', title: 'Scheduler', category: 'Communication', icon: 'scheduler', tone: 'blue', desc: 'Share availability windows and let students or external guests book rooms automatically.' },
  { id: 'whiteboard', route: '/app/meetings', title: 'Live Meeting Whiteboard', category: 'Productivity', icon: 'whiteboard', tone: 'black', desc: 'Collaborate inside live meetings on a synced digital canvas with shapes, arrows, notes, and PNG export.' },
  { id: 'videos', route: '/app/videos', title: 'Video Management', category: 'Productivity', icon: 'videos', tone: 'black', desc: 'Organize class recordings and seminar replays into curated channels.' },
  { id: 'visitors', route: '/app/visitors', title: 'Visitor Management', category: 'Spaces', icon: 'visitors', tone: 'black', desc: 'Issue time-bound guest passes and manage check-in/check-out logs for campus visitors.' },
  { id: 'exams', route: '/app/exams', title: 'Online Exams', category: 'Assessment', icon: 'exams', tone: 'red', desc: 'Distraction-free exam workspace with server-side timers, autosave, grading, and audit logs.' },
  { id: 'attendance', route: '/app/attendance', title: 'Attendance Tracker', category: 'Assessment', icon: 'attendance', tone: 'blue', desc: 'Real-time meeting check-ins, session durations, instant roll call, and CSV export.' },
  { id: 'library', route: '/app/library', title: 'Digital Library', category: 'Knowledge', icon: 'library', tone: 'blue', desc: 'Searchable books, guides, and view-only protected digital notes with full-page preview.' },
  { id: 'admin', route: '/app/admin', title: 'Security & Audit', category: 'Governance', icon: 'admin', tone: 'black', desc: 'Manage roles, review security audit trails, and inspect WebRTC relay & storage diagnostics.' },
];

const INFO_MODALS = {
  help: {
    title: 'Celestial Meet Help & Quick Start',
    body: `
      <p><strong>Getting Started:</strong> Sign in with one of the demo accounts (Learner, Instructor, or Administrator) or create a new account.</p>
      <ul>
        <li><strong>Live Meetings:</strong> Instructors can create rooms, start meetings, issue revocable invite links, share screens/whiteboards, and record sessions.</li>
        <li><strong>Guest Join:</strong> Anyone with a valid invite link can join via <code>/join/&lt;token&gt;</code> without an account unless restricted by the host.</li>
        <li><strong>Online Exams:</strong> Enter an exam code (such as <code>CM-401SEC</code> or <code>CM-102PRAC</code>) to launch the distraction-free workspace.</li>
      </ul>
    `,
  },
  privacy: {
    title: 'Privacy & Data Protection',
    body: `
      <p>Celestial Meet minimizes data exposure across every layer:</p>
      <ul>
        <li><strong>Hashed Invite Tokens:</strong> Only cryptographic SHA-256 hashes of invite tokens are persisted; plaintext links are shown once upon creation.</li>
        <li><strong>Private Object Storage:</strong> Meeting recordings, clips, and restricted library files live outside the public web root and stream only after server-side authorization checks.</li>
        <li><strong>Honest Browser Controls:</strong> Browser exam focus/fullscreen checks and view-only note shields act as deterrents and audit signals; they cannot make a client device tamper-proof.</li>
      </ul>
    `,
  },
  terms: {
    title: 'Platform Terms of Use',
    body: `
      <p>Celestial Meet is designed for academic collaboration, instruction, and supervised online assessments.</p>
      <ul>
        <li>Participants must receive clear notice before meeting recording begins.</li>
        <li>Exam attempts are governed by server-side start and expiration timestamps.</li>
        <li>Role-based permissions restrict administrative and grading actions to authorized accounts.</li>
      </ul>
    `,
  },
};

export function renderLandingPage(root, ctx) {
  const { user, navigate, query } = ctx;
  let activeCategory = 'all';
  const pwa = getPwaStatus();
  const isInstalledApp = pwa.isStandalone || query?.get('source') === 'pwa' || query?.get('source') === 'ios-webclip';
  if (isInstalledApp && user) {
    navigate('/app');
    return;
  }
  let mobileView = isInstalledApp && !user ? 'splash' : 'full'; // 'splash' | 'welcome' | 'full'

  function openTarget(target) {
    if (user) navigate(target);
    else navigate(`/signin?next=${encodeURIComponent(target)}`);
  }

  function draw() {
    if (mobileView === 'splash') {
      root.innerHTML = `
        <main id="main-content" class="cm-mobile-splash">
          <div class="cm-splash-dome">
            <div style="transform:scale(1.15);margin-bottom:8px;">${renderLogo({ darkBg: false })}</div>
          </div>
          <div class="cm-splash-body">
            <div>
              <h1>Celestial Meet</h1>
              <p>Live HD video classrooms, team chat, online exams, and digital library notes—all in one mobile workspace.</p>
            </div>
            <div style="width:100%;display:flex;flex-direction:column;gap:12px;">
              <button type="button" class="btn btn-primary cm-pill-btn-lg" id="mob-splash-next" style="width:100%;">Get Started</button>
              <button type="button" class="btn btn-ghost btn-sm" id="mob-splash-site" style="color:#9CA4B5;">Open Full Website</button>
            </div>
          </div>
        </main>
      `;
      document.getElementById('mob-splash-next')?.addEventListener('click', () => {
        mobileView = 'welcome';
        draw();
      });
      document.getElementById('mob-splash-site')?.addEventListener('click', () => {
        mobileView = 'full';
        draw();
      });
      return;
    }

    if (mobileView === 'welcome') {
      root.innerHTML = `
        <main id="main-content" class="cm-mobile-welcome">
          <div style="width:100%;display:flex;justify-content:space-between;align-items:center;">
            ${renderLogo({ darkBg: false })}
            <button type="button" class="btn btn-ghost btn-sm" id="mob-welcome-site" style="font-size:12px;">Website</button>
          </div>
          <div class="cm-welcome-center">
            <svg width="144" height="108" viewBox="0 0 144 108" fill="none" aria-hidden="true">
              <path d="M22 86H52V62H82V38H118" stroke="#1E2534" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
              <rect x="26" y="48" width="22" height="38" rx="4" fill="#155EEF"/>
              <path d="M48 44C48 56 66 56 76 44H48Z" fill="#EAF2FF" stroke="#1E2534" stroke-width="1.5"/>
              <circle cx="96" cy="24" r="11" fill="#0B0B0F"/>
              <circle cx="96" cy="24" r="4" fill="#D62828"/>
            </svg>
            <h1>Improve Your Skills</h1>
            <p>Join live classrooms, connect with instructors in real-time chat, take timed exams, and read protected notes from anywhere.</p>
          </div>
          <div style="width:100%;display:flex;flex-direction:column;gap:12px;align-items:center;">
            <div class="cm-welcome-actions">
              <button type="button" class="btn btn-dark cm-pill-btn-lg" id="mob-welcome-register">Register</button>
              <button type="button" class="btn btn-secondary cm-pill-btn-lg" style="border:1.5px solid #1E2534;" id="mob-welcome-signin">Sign In</button>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" id="mob-welcome-join" style="color:var(--cm-blue);">Have a room code or invite link? Join Room</button>
          </div>
        </main>
      `;
      document.getElementById('mob-welcome-register')?.addEventListener('click', () => navigate('/register'));
      document.getElementById('mob-welcome-signin')?.addEventListener('click', () => navigate('/signin'));
      document.getElementById('mob-welcome-join')?.addEventListener('click', () => navigate('/signin'));
      document.getElementById('mob-welcome-site')?.addEventListener('click', () => {
        mobileView = 'full';
        draw();
      });
      return;
    }

    const filteredModules = SUITE_MODULES.filter((m) => {
      if (activeCategory === 'all') return true;
      if (activeCategory === 'Assessment') return m.category === 'Assessment' || m.category === 'Knowledge' || m.category === 'Governance';
      return m.category === activeCategory;
    });

    root.innerHTML = `
      <header class="landing-header">
        <div class="landing-header-inner">
          <a href="/" data-nav="/" aria-label="Celestial Meet Home" style="text-decoration:none;">
            ${renderLogo({ darkBg: true })}
          </a>
          <nav class="landing-nav" aria-label="Primary navigation">
            <a href="#platform">Platform</a>
            <a href="#preview">Solutions</a>
            <a href="#security">Security</a>
            <button type="button" id="nav-join-btn" style="background:none;border:none;cursor:pointer;">Join</button>
          </nav>
          <div class="landing-actions">
            ${user
              ? `<button type="button" class="btn btn-primary btn-sm cm-pill-btn" style="padding:8px 18px;" id="landing-workspace-btn">Go to Workspace</button>`
              : `<button type="button" class="btn btn-ghost btn-sm cm-pill-btn" style="color:#E5E9F0;border:1px solid rgba(255,255,255,0.16);padding:8px 16px;" id="landing-signin-btn">Sign In</button>
                 <button type="button" class="btn btn-primary btn-sm cm-pill-btn" style="padding:8px 18px;" id="landing-signup-btn">Get Started</button>`}
            <button type="button" class="mobile-menu-btn" id="landing-mobile-toggle" aria-label="Toggle navigation" aria-expanded="false">☰</button>
          </div>
        </div>
        <div class="landing-mobile-menu" id="landing-mobile-menu">
          <a href="#platform" data-mobile-anchor>Platform</a>
          <a href="#preview" data-mobile-anchor>Solutions</a>
          <a href="#security" data-mobile-anchor>Security</a>
          <a href="#join" id="mobile-join-link">Join a Meeting</a>
          ${user
            ? `<a href="/app" data-nav="/app">Go to Workspace</a>`
            : `<a href="/signin" data-nav="/signin">Sign In</a>
               <a href="/register" data-nav="/register">Get Started</a>`}
        </div>
      </header>

      <main id="main-content">
        <section class="hero">
          <div class="hero-inner">
            <div>
              <div class="hero-tagline">
                <span class="pulse-dot" style="background:var(--cm-blue);"></span>
                Connect. Learn. Achieve. · Unified Suite
              </div>
              <h1>Meet, teach, and assess in one calm workspace.</h1>
              <p class="hero-lead">Host HD Zoom-grade video classrooms with automated attendance, collaborate in instant team chat, run server-timed online exams, and share protected library notes—built into Celestial Meet.</p>
              <div class="hero-cta-row">
                <button class="btn btn-primary cm-pill-btn-lg hero-cta-primary" id="hero-create-meeting">Host a Meeting</button>
                <button class="btn btn-secondary cm-pill-btn-lg" style="border:1.5px solid #1E2534;" id="hero-join-code">Join with Code</button>
                <button type="button" class="btn btn-ghost cm-pill-btn" id="hero-install-mobile">${renderIcon('mobile', 15)} Get Mobile App</button>
              </div>
              <div class="hero-trust-strip" aria-label="Platform capabilities">
                <span class="hero-trust-item">
                  <span class="hero-trust-badge">${renderIcon('meetings', 13)}</span>
                  HD WebRTC &amp; Passcodes
                </span>
                <span class="hero-trust-item">
                  <span class="hero-trust-badge">${renderIcon('attendance', 13)}</span>
                  Auto-Attendance Tracking
                </span>
                <span class="hero-trust-item">
                  <span class="hero-trust-badge red">${renderIcon('exams', 13)}</span>
                  Server-Timed Online Exams
                </span>
                <span class="hero-trust-item">
                  <span class="hero-trust-badge dark">${renderIcon('mobile', 13)}</span>
                  iOS, Android &amp; Desktop Ready
                </span>
              </div>
            </div>

            <div class="hero-preview-card" aria-label="Celestial Meet live Zoom-style meeting preview">
              <div class="hero-window-bar">
                <div style="display:flex;align-items:center;gap:8px;min-width:0;">
                  <span class="badge badge-red" style="font-size:10.5px;"><span class="pulse-dot"></span> LIVE</span>
                  <span style="font-size:13.5px;font-weight:700;color:#FFFFFF;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">CS 301 · Live Seminar</span>
                </div>
                <div style="display:flex;align-items:center;gap:6px;">
                  <span style="font-size:10px;font-weight:700;color:#86EFAC;background:rgba(34,197,94,0.12);border:1px solid rgba(34,197,94,0.28);padding:2px 7px;border-radius:6px;">Attendance On</span>
                  <span style="font-family:var(--cm-mono);font-size:11px;color:#AEB6C4;background:#181B26;padding:2px 8px;border-radius:6px;border:1px solid #262A3A;">CS30-LIVE</span>
                </div>
              </div>

              <div class="hero-zoom-stage">
                <div class="hero-zoom-tile speaking">
                  <span class="hero-zoom-av" style="background:var(--cm-blue);">MC</span>
                  <span class="hero-zoom-name"><span style="color:#22C55E;">●</span> Dr. Marcus Chen</span>
                </div>
                <div class="hero-zoom-tile">
                  <span class="hero-zoom-av" style="background:var(--cm-red);">MP</span>
                  <span class="hero-zoom-name">Maya Patel</span>
                </div>
                <div class="hero-zoom-tile">
                  <span class="hero-zoom-av" style="background:#334155;">EV</span>
                  <span class="hero-zoom-name">Elena Vance</span>
                </div>
              </div>

              <div class="hero-zoom-dock" aria-hidden="true">
                <div class="hero-zoom-dock-items">
                  <span class="hero-zoom-dock-item">${renderIcon('meetings', 13)} Video</span>
                  <span class="hero-zoom-dock-item" style="color:#6EE7B7;">Share Screen</span>
                  <span class="hero-zoom-dock-item">${renderIcon('whiteboard', 13)} Whiteboard</span>
                  <span class="hero-zoom-dock-item">${renderIcon('chat', 13)} Chat</span>
                </div>
                <span style="background:var(--cm-red);color:#fff;font-size:10.5px;font-weight:700;padding:4px 10px;border-radius:7px;">End</span>
              </div>

              <div class="hero-preview-grid">
                <button type="button" class="hero-preview-tile" data-suite-route="/app/meetings">
                  <div style="display:flex;align-items:center;gap:9px;min-width:0;">
                    <span class="hero-tile-icon">${renderIcon('meetings', 15)}</span>
                    <div style="min-width:0;">
                      <div style="font-size:13px;font-weight:700;">Meetings Studio</div>
                      <div style="font-size:11px;color:#9CA4B5;">Passcodes &amp; waiting room</div>
                    </div>
                  </div>
                  <span class="badge badge-red" style="font-size:10px;">LIVE</span>
                </button>

                <button type="button" class="hero-preview-tile" data-suite-route="/app/exams">
                  <div style="display:flex;align-items:center;gap:9px;min-width:0;">
                    <span class="hero-tile-icon red">${renderIcon('exams', 15)}</span>
                    <div style="min-width:0;">
                      <div style="font-size:13px;font-weight:700;">Online Exams</div>
                      <div style="font-size:11px;color:#9CA4B5;">Timed &amp; graded</div>
                    </div>
                  </div>
                  <span class="badge badge-blue" style="font-size:10px;">EXAM</span>
                </button>

                <button type="button" class="hero-preview-tile" data-suite-route="/app/attendance">
                  <div style="display:flex;align-items:center;gap:9px;min-width:0;">
                    <span class="hero-tile-icon">${renderIcon('attendance', 15)}</span>
                    <div style="min-width:0;">
                      <div style="font-size:13px;font-weight:700;">Attendance</div>
                      <div style="font-size:11px;color:#9CA4B5;">Auto check-in &amp; CSV</div>
                    </div>
                  </div>
                  <span class="badge badge-neutral" style="background:#222532;color:#D2D6E0;font-size:10px;">AUTO</span>
                </button>

                <button type="button" class="hero-preview-tile" data-suite-route="/app/library?category=protected_notes">
                  <div style="display:flex;align-items:center;gap:9px;min-width:0;">
                    <span class="hero-tile-icon red">${renderIcon('library', 15)}</span>
                    <div style="min-width:0;">
                      <div style="font-size:13px;font-weight:700;">Digital Library</div>
                      <div style="font-size:11px;color:#9CA4B5;">Protected notes</div>
                    </div>
                  </div>
                  <span class="badge badge-red" style="font-size:10px;">VIEW</span>
                </button>
              </div>
            </div>
          </div>
        </section>

        <section class="hero-kpi-strip" aria-label="Platform highlights">
          <div class="hero-kpi-grid">
            <div class="hero-kpi-cell">
              <span class="hero-kpi-dot">${renderIcon('meetings', 16)}</span>
              <div>
                <strong>Zoom-Style Controls</strong>
                <span>Passcodes, waiting room, co-host permissions &amp; whiteboard</span>
              </div>
            </div>
            <div class="hero-kpi-cell">
              <span class="hero-kpi-dot">${renderIcon('attendance', 16)}</span>
              <div>
                <strong>Automatic Attendance</strong>
                <span>Real-time room join check-ins, durations &amp; instant CSV reports</span>
              </div>
            </div>
            <div class="hero-kpi-cell">
              <span class="hero-kpi-dot red">${renderIcon('exams', 16)}</span>
              <div>
                <strong>Server-Timed Exams</strong>
                <span>Distraction-free workspace with autosave &amp; grading audit logs</span>
              </div>
            </div>
            <div class="hero-kpi-cell">
              <span class="hero-kpi-dot dark">${renderIcon('admin', 16)}</span>
              <div>
                <strong>SHA-256 Invite Security</strong>
                <span>Hashed invite links, CSRF protection &amp; private object storage</span>
              </div>
            </div>
          </div>
        </section>

        <section id="platform" class="section">
          <div class="section-head">
            <span class="badge badge-blue" style="align-self:flex-start;">UNIFIED ARCHITECTURE</span>
            <h2>Four foundational pillars built for clarity and control</h2>
            <p>One cohesive design system uniting live classrooms, timed assessments, academic scheduling, and protected learning resources.</p>
          </div>
          <div class="core-pillars">
            <article class="pillar-card">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span class="badge badge-blue">01 · Meetings</span>
                <span class="pillar-icon-wrap">${renderIcon('meetings', 18)}</span>
              </div>
              <h3 style="margin:4px 0 0;font-size:17.5px;">Live Virtual Classrooms</h3>
              <p style="margin:0;color:var(--cm-text-muted);font-size:13.5px;line-height:1.55;">Real-time WebRTC rooms with Zoom-grade host controls and automatic attendance.</p>
              <ul class="pillar-list">
                <li><span class="pillar-check">✓</span><span>Passcode, waiting room &amp; join-before-host controls</span></li>
                <li><span class="pillar-check">✓</span><span>Host/co-host gated screen share, recording &amp; whiteboard</span></li>
                <li><span class="pillar-check">✓</span><span>Auto check-in attendance &amp; revocable SHA-256 links</span></li>
              </ul>
            </article>

            <article class="pillar-card red-top">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span class="badge badge-red">02 · Secure Exams</span>
                <span class="pillar-icon-wrap red">${renderIcon('exams', 18)}</span>
              </div>
              <h3 style="margin:4px 0 0;font-size:17.5px;">Focused Assessment Workspace</h3>
              <p style="margin:0;color:var(--cm-text-muted);font-size:13.5px;line-height:1.55;">Distraction-free exam environment with server-enforced timing and audit trails.</p>
              <ul class="pillar-list">
                <li><span class="pillar-check">✓</span><span>Server-side timers &amp; single-attempt locks</span></li>
                <li><span class="pillar-check">✓</span><span>Autosave, scratchpad &amp; built-in calculator</span></li>
                <li><span class="pillar-check">✓</span><span>Objective auto-grading + manual review queue</span></li>
              </ul>
            </article>

            <article class="pillar-card">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span class="badge badge-blue">03 · Calendar</span>
                <span class="pillar-icon-wrap">${renderIcon('calendar', 18)}</span>
              </div>
              <h3 style="margin:4px 0 0;font-size:17.5px;">Smart Academic Scheduling</h3>
              <p style="margin:0;color:var(--cm-text-muted);font-size:13.5px;line-height:1.55;">Coordinate live lectures, timed exams, office hours, and cohort deadlines.</p>
              <ul class="pillar-list">
                <li><span class="pillar-check">✓</span><span>Month, Week, and Agenda timeline views</span></li>
                <li><span class="pillar-check">✓</span><span>Time zone normalization &amp; recurring series</span></li>
                <li><span class="pillar-check">✓</span><span>Direct 1-click room &amp; exam launches</span></li>
              </ul>
            </article>

            <article class="pillar-card dark-top">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span class="badge badge-dark">04 · Digital Library</span>
                <span class="pillar-icon-wrap dark">${renderIcon('library', 18)}</span>
              </div>
              <h3 style="margin:4px 0 0;font-size:17.5px;">Curated Learning Resources</h3>
              <p style="margin:0;color:var(--cm-text-muted);font-size:13.5px;line-height:1.55;">Structured repository with full-page reader and view-only protected notes.</p>
              <ul class="pillar-list">
                <li><span class="pillar-check">✓</span><span>Textbooks, study guides, courses &amp; uploads</span></li>
                <li><span class="pillar-check">✓</span><span>Bookmarks &amp; synced reading progress</span></li>
                <li><span class="pillar-check">✓</span><span>View-only protected note viewer</span></li>
              </ul>
            </article>
          </div>
        </section>

        <section id="preview" class="section" style="padding-top:14px;">
          <div class="section-head" style="margin-bottom:20px;">
            <span class="badge badge-neutral" style="align-self:flex-start;">SUITE MODULES</span>
            <h2>Every workspace tool, connected seamlessly</h2>
            <p>Filter by workflow or open any module directly in Celestial Meet.</p>
          </div>
          <div class="cm-chip-rail">
            ${[
              { id: 'all', label: `All Modules (${SUITE_MODULES.length})` },
              { id: 'Communication', label: 'Communication' },
              { id: 'Productivity', label: 'Productivity' },
              { id: 'Spaces', label: 'Spaces' },
              { id: 'Assessment', label: 'Assessment & Notes' },
            ].map((tab) => `
              <button type="button" class="cm-chip ${activeCategory === tab.id ? 'active' : ''}" data-land-cat="${tab.id}">
                ${esc(tab.label)}
              </button>
            `).join('')}
          </div>
          <div class="suite-grid">
            ${filteredModules.map((m) => `
              <button type="button" class="suite-card" style="border-radius:16px;" data-suite-route="${esc(m.route)}">
                <div>
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                    <div class="suite-icon ${m.tone === 'red' ? 'red' : m.tone === 'black' ? 'black' : ''}" style="border-radius:12px;">
                      ${renderIcon(m.icon, 20)}
                    </div>
                    <span class="badge badge-neutral" style="font-size:10.5px;">${esc(m.category)}</span>
                  </div>
                  <h3>${esc(m.title)}</h3>
                  <p>${esc(m.desc)}</p>
                </div>
                <div class="suite-card-footer">
                  <span>Open ${esc(m.title)}</span>
                  <span aria-hidden="true">↗</span>
                </div>
              </button>
            `).join('')}
          </div>
        </section>

        <section id="security" class="section" style="padding-top:14px;">
          <div class="security-dark-box">
            <div class="grid-2" style="align-items:center;gap:32px;">
              <div>
                <span class="badge badge-red">Security &amp; Transparency</span>
                <h2 style="margin:14px 0 12px;font-size:28px;line-height:1.18;letter-spacing:-0.02em;color:#FFFFFF;">Server-enforced protection with honest engineering</h2>
                <p style="margin:0;color:#AEB6C4;font-size:14.5px;line-height:1.68;">
                  Every protected route enforces server-side role authorization, CSRF validation, rate limiting, and atomic SQLite transactions.
                  Invite tokens are stored strictly as SHA-256 hashes, and private recordings never sit in public static directories.
                </p>
              </div>
              <div class="hero-preview-grid" style="margin-top:0;gap:10px;">
                <div class="security-pillar-tile">
                  <strong style="font-size:14px;color:#FFFFFF;">Hashed Invite Tokens</strong>
                  <div style="font-size:12.5px;color:#AEB6C4;margin-top:6px;line-height:1.5;">
                    256-bit random tokens hashed with SHA-256 before persistence, with expiry and instant revocation.
                  </div>
                </div>
                <div class="security-pillar-tile">
                  <strong style="font-size:14px;color:#FFFFFF;">Private Object Storage</strong>
                  <div style="font-size:12.5px;color:#AEB6C4;margin-top:6px;line-height:1.5;">
                    Recordings and protected library attachments stream only after session and role verification.
                  </div>
                </div>
                <div class="security-pillar-tile">
                  <strong style="font-size:14px;color:#FFFFFF;">WebRTC TURN / SFU Clarity</strong>
                  <div style="font-size:12.5px;color:#AEB6C4;margin-top:6px;line-height:1.5;">
                    P2P mesh connects participants directly while TURN &amp; SFU diagnostics stay transparent in Admin.
                  </div>
                </div>
                <div class="security-pillar-tile">
                  <strong style="font-size:14px;color:#FFFFFF;">Honest Exam Deterrents</strong>
                  <div style="font-size:12.5px;color:#AEB6C4;margin-top:6px;line-height:1.5;">
                    Focus and fullscreen events log reliably for proctor review without false hardware-lock claims.
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section class="section" style="padding-top:0;">
          <div class="landing-cta-band">
            <div style="max-width:600px;">
              <span class="badge badge-blue" style="margin-bottom:10px;">Ready to Begin</span>
              <h2 style="margin:0 0 6px;font-size:24px;letter-spacing:-0.02em;">Launch your live meeting or workspace in seconds</h2>
              <p style="margin:0;color:var(--cm-text-muted);font-size:14.5px;">Start an encrypted room with Zoom-style controls, or install Celestial Meet on iOS and Android.</p>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;">
              <button type="button" class="btn btn-primary cm-pill-btn-lg" id="cta-band-primary">${user ? 'Open Workspace' : 'Host a Meeting'}</button>
              <button type="button" class="btn btn-secondary cm-pill-btn-lg" id="cta-band-join">Join with Code</button>
              <button type="button" class="btn btn-dark cm-pill-btn-lg" id="cta-band-install">${renderIcon('download', 15)} Install App</button>
            </div>
          </div>
        </section>
      </main>

      <footer class="landing-footer">
        <div class="landing-footer-inner">
          <div>${renderLogo({ darkBg: true })}</div>
          <div class="footer-links">
            <a href="#platform">Platform</a>
            <a href="#preview">Modules</a>
            <a href="#security">Security</a>
            <button type="button" id="footer-share-btn">Share Site &amp; App</button>
            <button type="button" data-info-modal="help">Help</button>
            <button type="button" data-info-modal="privacy">Privacy</button>
            <button type="button" data-info-modal="terms">Terms</button>
          </div>
          <div style="font-size:12.5px;color:#8E96A8;">© ${new Date().getFullYear()} Celestial Meet</div>
        </div>
      </footer>
    `;

    root.querySelectorAll('[data-nav]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        navigate(el.getAttribute('data-nav'));
      });
    });

    root.querySelectorAll('[data-land-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeCategory = btn.getAttribute('data-land-cat');
        draw();
      });
    });

    const launchHostFlow = () => navigate(user ? '/app/meetings?create=1' : `/signin?next=${encodeURIComponent('/app/meetings?create=1')}`);
    document.getElementById('landing-signin-btn')?.addEventListener('click', () => navigate('/signin'));
    document.getElementById('landing-signup-btn')?.addEventListener('click', () => navigate('/register'));
    document.getElementById('landing-workspace-btn')?.addEventListener('click', () => navigate('/app'));
    document.getElementById('hero-create-meeting')?.addEventListener('click', launchHostFlow);

    const mobileToggle = document.getElementById('landing-mobile-toggle');
    const mobileMenu = document.getElementById('landing-mobile-menu');
    mobileToggle?.addEventListener('click', () => {
      const open = mobileMenu.classList.toggle('open');
      mobileToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    root.querySelectorAll('[data-mobile-anchor]').forEach((a) => {
      a.addEventListener('click', () => {
        mobileMenu?.classList.remove('open');
        mobileToggle?.setAttribute('aria-expanded', 'false');
      });
    });

    function openJoinModal() {
      mobileMenu?.classList.remove('open');
      mobileToggle?.setAttribute('aria-expanded', 'false');
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      backdrop.innerHTML = `
        <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="join-modal-title">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
            <h2 id="join-modal-title" style="margin:0;font-size:19px;">Join with Invite Token or Room Code</h2>
            <button type="button" class="btn btn-ghost btn-sm" id="close-join-modal" aria-label="Close dialog">✕</button>
          </div>
          <form id="landing-join-form" class="form-grid">
            <div class="field">
              <label for="landing-join-input">Invite Link, Token, or Room Code</label>
              <input id="landing-join-input" class="input" required placeholder="Paste invite token (e.g. demo-invite-cs301) or room code (CS30-LIVE)" />
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="submit" class="btn btn-primary">Continue to Room</button>
              <button type="button" class="btn btn-secondary" id="fill-demo-invite">Try Demo Invite</button>
            </div>
          </form>
        </div>
      `;
      document.body.appendChild(backdrop);
      const close = () => {
        document.removeEventListener('keydown', onEsc);
        backdrop.remove();
      };
      const onEsc = (e) => { if (e.key === 'Escape') close(); };
      document.addEventListener('keydown', onEsc);
      backdrop.querySelector('#close-join-modal').addEventListener('click', close);
      backdrop.addEventListener('click', (ev) => { if (ev.target === backdrop) close(); });
      backdrop.querySelector('#fill-demo-invite').addEventListener('click', () => {
        backdrop.querySelector('#landing-join-input').value = 'demo-invite-cs301';
      });
      backdrop.querySelector('#landing-join-form').addEventListener('submit', (e) => {
        e.preventDefault();
        let val = backdrop.querySelector('#landing-join-input').value.trim();
        if (!val) return;
        val = val.split('#')[0].split('?')[0].replace(/\/+$/, '');
        if (val.includes('/join/')) val = val.split('/join/').pop();
        else if (val.includes('/room/')) val = val.split('/room/').pop();
        close();
        if (/^[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(val)) {
          openTarget(`/app/room/${val.toUpperCase()}`);
        } else {
          navigate(`/join/${encodeURIComponent(val)}`);
        }
      });
    }

    document.getElementById('hero-join-code')?.addEventListener('click', openJoinModal);
    document.getElementById('nav-join-btn')?.addEventListener('click', openJoinModal);
    document.getElementById('hero-install-mobile')?.addEventListener('click', openMobileInstallModal);
    document.getElementById('footer-share-btn')?.addEventListener('click', openMobileInstallModal);
    document.getElementById('cta-band-primary')?.addEventListener('click', () => (user ? navigate('/app') : launchHostFlow()));
    document.getElementById('cta-band-join')?.addEventListener('click', openJoinModal);
    document.getElementById('cta-band-install')?.addEventListener('click', openMobileInstallModal);
    document.getElementById('mobile-join-link')?.addEventListener('click', (e) => { e.preventDefault(); openJoinModal(); });

    root.querySelectorAll('[data-suite-route]').forEach((btn) => {
      btn.addEventListener('click', () => openTarget(btn.getAttribute('data-suite-route')));
    });

    root.querySelectorAll('[data-info-modal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-info-modal');
        const info = INFO_MODALS[key];
        if (!info) return;
        const backdrop = document.createElement('div');
        backdrop.className = 'modal-backdrop';
        backdrop.innerHTML = `
          <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="info-modal-title">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
              <h2 id="info-modal-title" style="margin:0;font-size:20px;">${esc(info.title)}</h2>
              <button type="button" class="btn btn-ghost btn-sm" id="close-info-modal" aria-label="Close dialog">✕</button>
            </div>
            <div style="font-size:14px;color:var(--cm-text-muted);">${info.body}</div>
          </div>
        `;
        document.body.appendChild(backdrop);
        const close = () => {
          document.removeEventListener('keydown', onEsc);
          backdrop.remove();
        };
        const onEsc = (e) => { if (e.key === 'Escape') close(); };
        document.addEventListener('keydown', onEsc);
        backdrop.querySelector('#close-info-modal').addEventListener('click', close);
        backdrop.addEventListener('click', (ev) => { if (ev.target === backdrop) close(); });
      });
    });
  }

  draw();
}
