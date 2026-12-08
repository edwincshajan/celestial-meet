import { esc, renderThemeToggleBtn } from '../api.js';
import { renderIcon, renderLogo } from '../components/logo.js';
import { getPwaStatus, openMobileInstallModal } from '../components/pwaInstall.js';

const SUITE_MODULES = [
  { id: 'meetings', route: '/app/meetings', title: 'Meetings', category: 'Communication', icon: 'meetings', tone: 'blue', desc: 'Host virtual meetings with WebRTC video, screen sharing, waiting rooms, and hashed invite tokens.' },
  { id: 'chat', route: '/app/chat', title: 'Chat', category: 'Communication', icon: 'chat', tone: 'blue', desc: 'Connect learners and educators across course channels and live sessions with instant messaging.' },
  { id: 'mail', route: '/app/mail', title: 'Mail & Calendar', category: 'Communication', icon: 'mail', tone: 'blue', desc: 'Coordinate course inbox threads alongside your academic calendar and event reminders.' },
  { id: 'scheduler', route: '/app/scheduler', title: 'Schedule', category: 'Communication', icon: 'scheduler', tone: 'blue', desc: 'Share availability windows and let students or external guests book rooms automatically.' },
  { id: 'whiteboard', route: '/app/meetings', title: 'Live Meeting Whiteboard', category: 'Productivity', icon: 'whiteboard', tone: 'blue', desc: 'Collaborate inside live meetings on a synced digital canvas with shapes, arrows, notes, and PNG export.' },
  { id: 'videos', route: '/app/videos', title: 'Video Management', category: 'Productivity', icon: 'videos', tone: 'blue', desc: 'Organize class recordings and seminar replays into curated channels.' },
  { id: 'visitors', route: '/app/visitors', title: 'Visitor Management', category: 'Spaces', icon: 'visitors', tone: 'blue', desc: 'Issue time-bound guest passes and manage check-in/check-out logs for campus visitors.' },
  { id: 'exams', route: '/app/exams', title: 'Online Exams', category: 'Assessment', icon: 'exams', tone: 'red', desc: 'Distraction-free exam workspace with server-side timers, autosave, grading, and audit logs.' },
  { id: 'attendance', route: '/app/attendance', title: 'Attendance Tracker', category: 'Assessment', icon: 'attendance', tone: 'blue', desc: 'Real-time meeting check-ins, session durations, instant roll call, and CSV export.' },
  { id: 'library', route: '/app/library', title: 'Digital Library', category: 'Knowledge', icon: 'library', tone: 'blue', desc: 'Searchable books, guides, and view-only protected digital notes with full-page reader.' },
  { id: 'admin', route: '/app/admin', title: 'Security & Audit', category: 'Governance', icon: 'admin', tone: 'blue', desc: 'Manage roles, review security audit trails, and inspect WebRTC relay & storage diagnostics.' },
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
          <div class="cm-splash-dome" style="position:relative;">
            <div style="position:absolute;top:calc(14px + env(safe-area-inset-top, 0px));right:16px;">${renderThemeToggleBtn()}</div>
            <div style="transform:scale(1.12);">${renderLogo({ darkBg: true })}</div>
          </div>
          <div class="cm-splash-body">
            <div class="cm-splash-copy">
              <h1>Celestial Meet</h1>
              <p>Live HD video classrooms, team chat, online exams, and digital library notes—all in one mobile workspace.</p>
            </div>

            <div class="cm-splash-visual" aria-hidden="true">
              <svg viewBox="0 0 280 156" fill="none" class="cm-splash-svg">
                <rect x="8" y="8" width="264" height="140" rx="20" fill="#F4F8FF" stroke="#D5E3FF" stroke-width="1.5"/>
                <rect x="24" y="24" width="142" height="88" rx="12" fill="#FFFFFF" stroke="#DCE7FE" stroke-width="1.2"/>
                <rect x="34" y="34" width="56" height="40" rx="8" fill="#155EEF"/>
                <circle cx="62" cy="49" r="8" fill="#FFFFFF" fill-opacity="0.9"/>
                <path d="M48 68c0-6 6-10 14-10s14 4 14 10" fill="#FFFFFF" fill-opacity="0.85"/>
                <rect x="98" y="34" width="58" height="40" rx="8" fill="#EFF4FF" stroke="#C9DBFF"/>
                <circle cx="127" cy="49" r="7" fill="#155EEF"/>
                <path d="M114 68c0-5 6-9 13-9s13 4 13 9" fill="#155EEF" fill-opacity="0.75"/>
                <rect x="34" y="82" width="122" height="20" rx="10" fill="#F7F9FC"/>
                <circle cx="52" cy="92" r="5" fill="#155EEF"/>
                <circle cx="72" cy="92" r="5" fill="#93C5FD"/>
                <circle cx="92" cy="92" r="5" fill="#155EEF"/>
                <circle cx="138" cy="92" r="5" fill="#D62828"/>
                <rect x="178" y="24" width="78" height="40" rx="10" fill="#FFFFFF" stroke="#DCE7FE"/>
                <rect x="188" y="34" width="38" height="6" rx="3" fill="#155EEF"/>
                <rect x="188" y="46" width="54" height="6" rx="3" fill="#CBD5E1"/>
                <rect x="178" y="72" width="78" height="40" rx="10" fill="#FFFFFF" stroke="#DCE7FE"/>
                <circle cx="192" cy="92" r="8" fill="#EFF4FF"/>
                <path d="M188.5 92l2.5 2.5 4.5-4.5" stroke="#155EEF" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
                <rect x="206" y="86" width="40" height="5" rx="2.5" fill="#1E293B"/>
                <rect x="206" y="95" width="30" height="4" rx="2" fill="#94A3B8"/>
                <rect x="24" y="122" width="232" height="14" rx="7" fill="#E8F0FE"/>
                <rect x="24" y="122" width="112" height="14" rx="7" fill="#155EEF"/>
              </svg>
            </div>

            <div style="width:100%;display:flex;flex-direction:column;gap:12px;">
              <button type="button" class="btn btn-primary cm-pill-btn-lg" id="mob-splash-next" style="width:100%;">Get Started</button>
            </div>
          </div>
        </main>
      `;
      document.getElementById('mob-splash-next')?.addEventListener('click', () => {
        mobileView = 'welcome';
        draw();
      });
      return;
    }

    if (mobileView === 'welcome') {
      root.innerHTML = `
        <main id="main-content" class="cm-mobile-welcome">
          <div style="width:100%;display:flex;justify-content:space-between;align-items:center;">
            ${renderLogo({ darkBg: false })}
            ${renderThemeToggleBtn()}
          </div>
          <div class="cm-welcome-center">
            <svg width="144" height="108" viewBox="0 0 144 108" fill="none" aria-hidden="true">
              <path d="M22 86H52V62H82V38H118" stroke="#155EEF" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
              <rect x="26" y="48" width="22" height="38" rx="4" fill="#155EEF"/>
              <path d="M48 44C48 56 66 56 76 44H48Z" fill="#EAF2FF" stroke="#155EEF" stroke-width="1.5"/>
              <circle cx="96" cy="24" r="11" fill="#155EEF"/>
              <circle cx="96" cy="24" r="4" fill="#FFFFFF"/>
            </svg>
            <h1>Improve Your Skills</h1>
            <p>Join live classrooms, connect with instructors in real-time chat, take timed exams, and read protected notes from anywhere.</p>
          </div>
          <div style="width:100%;display:flex;flex-direction:column;gap:12px;align-items:center;">
            <div class="cm-welcome-actions">
              <button type="button" class="btn btn-primary cm-pill-btn-lg" id="mob-welcome-register">Register</button>
              <button type="button" class="btn btn-secondary cm-pill-btn-lg" style="border:1.5px solid #155EEF;color:var(--cm-blue);" id="mob-welcome-signin">Sign In</button>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" id="mob-welcome-join" style="color:var(--cm-blue);">Have a room code or invite link? Join Room</button>
          </div>
        </main>
      `;
      document.getElementById('mob-welcome-register')?.addEventListener('click', () => navigate('/register'));
      document.getElementById('mob-welcome-signin')?.addEventListener('click', () => navigate('/signin'));
      document.getElementById('mob-welcome-join')?.addEventListener('click', () => navigate('/signin'));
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
            ${renderLogo({ darkBg: false })}
          </a>
          <nav class="landing-nav" aria-label="Primary navigation">
            <a href="#platform">Platform</a>
            <a href="#preview">Solutions</a>
            <a href="#security">Security</a>
          </nav>
          <div class="landing-actions">
            ${renderThemeToggleBtn()}
            ${user
              ? `<button type="button" class="btn btn-primary btn-sm cm-pill-btn" style="padding:8px 18px;" id="landing-workspace-btn">Go to Workspace</button>`
              : `<button type="button" class="btn btn-secondary btn-sm cm-pill-btn" style="padding:8px 16px;" id="landing-signin-btn">Sign In</button>
                 <button type="button" class="btn btn-primary btn-sm cm-pill-btn" style="padding:8px 18px;" id="landing-signup-btn">Get Started</button>`}
            <button type="button" class="mobile-menu-btn" id="landing-mobile-toggle" aria-label="Toggle navigation" aria-expanded="false">☰</button>
          </div>
        </div>
        <div class="landing-mobile-menu" id="landing-mobile-menu">
          <a href="#platform" data-mobile-anchor>Platform</a>
          <a href="#preview" data-mobile-anchor>Solutions</a>
          <a href="#security" data-mobile-anchor>Security</a>
          ${user
            ? `<a href="/app" data-nav="/app">Go to Workspace</a>`
            : `<a href="/signin" data-nav="/signin">Sign In</a>
               <a href="/register" data-nav="/register">Get Started</a>`}
        </div>
      </header>

      <main id="main-content">
        <section class="hero">
          <div class="hero-inner-modern">
            <div class="hero-copy-col">
              <div class="hero-tagline">
                <span class="pulse-dot" style="background:var(--cm-blue);"></span>
                Connect · Learn · Achieve
              </div>
              <h1>Meet, teach, and assess in one calm workspace.</h1>
              <p class="hero-lead">Host crystal-clear HD video classrooms, collaborate in real-time team chat, run server-timed online exams, and organize campus mail and calendar—unified in Celestial Meet.</p>
              <div class="hero-cta-row">
                <button class="btn btn-primary cm-pill-btn-lg hero-cta-primary" id="hero-create-meeting">Host a Meeting</button>
                <button class="btn btn-secondary cm-pill-btn-lg" style="border:1.5px solid #C9DBFF;color:var(--cm-blue);" id="hero-join-code">Join with Code</button>
                <button type="button" class="btn btn-ghost cm-pill-btn-lg hero-cta-mobile-btn" id="hero-install-mobile">${renderIcon('mobile', 15)} Get Mobile App</button>
              </div>
              <div class="hero-trust-strip" aria-label="Platform highlights">
                <span>✓ WebRTC HD Classrooms</span>
                <span>✓ Automatic Attendance</span>
                <span>✓ Protected Study Notes</span>
                <span>✓ iOS &amp; Android Ready</span>
              </div>
            </div>

            <div class="hero-preview-card" aria-label="Workspace modules preview">
              <div class="hero-preview-top">
                <div class="hero-preview-dots" aria-hidden="true"><span></span><span></span><span></span></div>
                <span class="hero-preview-domain">celestial-meet.app · Unified Suite</span>
                <span class="badge badge-blue" style="font-size:10.5px;">LIVE WORKSPACE</span>
              </div>
              <div class="hero-preview-grid">
                <button type="button" class="hero-preview-tile" data-suite-route="/app/meetings">
                  <div class="hero-preview-tile-head">
                    <span class="hero-light-icon blue">${renderIcon('meetings', 18)}</span>
                    <span class="badge badge-red" style="font-size:10px;">LIVE</span>
                  </div>
                  <strong>Meetings &amp; Whiteboard</strong>
                  <span>Waiting rooms, co-host controls, recording &amp; canvas</span>
                </button>
                <button type="button" class="hero-preview-tile" data-suite-route="/app/chat">
                  <div class="hero-preview-tile-head">
                    <span class="hero-light-icon dark">${renderIcon('chat', 18)}</span>
                    <span class="badge badge-blue" style="font-size:10px;">CHAT</span>
                  </div>
                  <strong>Team Chat &amp; DMs</strong>
                  <span>Course channels, replies, reactions &amp; 1-click calls</span>
                </button>
                <button type="button" class="hero-preview-tile" data-suite-route="/app/exams">
                  <div class="hero-preview-tile-head">
                    <span class="hero-light-icon red">${renderIcon('exams', 18)}</span>
                    <span class="badge badge-red" style="font-size:10px;">EXAM</span>
                  </div>
                  <strong>Timed Online Exams</strong>
                  <span>Server timers, autosave, calculator &amp; instant grading</span>
                </button>
                <button type="button" class="hero-preview-tile" data-suite-route="/app/mail">
                  <div class="hero-preview-tile-head">
                    <span class="hero-light-icon soft">${renderIcon('mail', 18)}</span>
                    <span class="badge badge-neutral" style="font-size:10px;">MAIL</span>
                  </div>
                  <strong>Mail &amp; Calendar</strong>
                  <span>Full-screen inbox, scheduling &amp; study notes</span>
                </button>
              </div>
              <div class="hero-preview-foot">
                <div class="hero-preview-session">
                  <span class="pulse-dot" style="background:var(--cm-green);"></span>
                  <span><strong>CS 301 Seminar</strong> · Room <code>CS30-LIVE</code></span>
                </div>
                <button type="button" class="btn btn-primary btn-sm cm-pill-btn" data-suite-route="/app">Open Workspace →</button>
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
              <p style="margin:0;color:var(--cm-text-muted);font-size:13.5px;line-height:1.55;">Real-time WebRTC rooms with host controls and instant session check-ins.</p>
              <ul class="pillar-list">
                <li><span class="pillar-check">✓</span><span>Passcode, waiting room &amp; join-before-host options</span></li>
                <li><span class="pillar-check">✓</span><span>Host/co-host screen share, recording &amp; whiteboard</span></li>
                <li><span class="pillar-check">✓</span><span>Seamless attendance logs &amp; revocable invite links</span></li>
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

            <article class="pillar-card">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span class="badge badge-blue">04 · Digital Library</span>
                <span class="pillar-icon-wrap">${renderIcon('library', 18)}</span>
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
          <div class="security-light-box">
            <div class="grid-2" style="align-items:center;gap:32px;">
              <div>
                <span class="badge badge-red">Security &amp; Privacy</span>
                <h2 style="margin:14px 0 12px;font-size:28px;line-height:1.18;letter-spacing:-0.02em;color:var(--cm-black);">Server-enforced protection with honest engineering</h2>
                <p style="margin:0;color:var(--cm-text-muted);font-size:14.5px;line-height:1.68;">
                  Every protected route enforces role authorization, CSRF protection, rate limiting, and atomic persistence.
                  Invite links are stored privately and restricted recordings stream only after verified session checks.
                </p>
              </div>
              <div class="security-light-grid">
                <div class="security-light-tile">
                  <strong style="font-size:14px;color:var(--cm-black);">Protected Invite Links</strong>
                  <div style="font-size:12.5px;color:var(--cm-text-muted);margin-top:6px;line-height:1.5;">
                    Random invite tokens are hashed before persistence with configurable expiry and instant host revocation.
                  </div>
                </div>
                <div class="security-light-tile">
                  <strong style="font-size:14px;color:var(--cm-black);">Private Object Storage</strong>
                  <div style="font-size:12.5px;color:var(--cm-text-muted);margin-top:6px;line-height:1.5;">
                    Recordings and protected library attachments stream only after session and role verification.
                  </div>
                </div>
                <div class="security-light-tile">
                  <strong style="font-size:14px;color:var(--cm-black);">WebRTC Reliability</strong>
                  <div style="font-size:12.5px;color:var(--cm-text-muted);margin-top:6px;line-height:1.5;">
                    Adaptive WebRTC peer connections with transparent TURN &amp; media diagnostics inside Admin Console.
                  </div>
                </div>
                <div class="security-light-tile">
                  <strong style="font-size:14px;color:var(--cm-black);">Honest Exam Signals</strong>
                  <div style="font-size:12.5px;color:var(--cm-text-muted);margin-top:6px;line-height:1.5;">
                    Focus and fullscreen events log reliably for proctor review without false hardware-lock claims.
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section class="section" style="padding-top:0;">
          <div class="landing-cta-band">
            <div style="max-width:620px;">
              <span class="badge badge-blue" style="margin-bottom:10px;">IOS &amp; ANDROID APP</span>
              <h2 style="margin:0 0 6px;font-size:24px;letter-spacing:-0.02em;color:var(--cm-text);">Install Celestial Meet Application</h2>
              <p style="margin:0;color:var(--cm-text-muted);font-size:14.5px;">Download and install the app directly on iOS and Android devices for quick mobile access.</p>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;">
              <button type="button" class="btn btn-primary cm-pill-btn-lg" id="cta-band-install">${renderIcon('download', 15)} Install App (iOS &amp; Android)</button>
            </div>
          </div>
        </section>
      </main>

      <footer class="landing-footer">
        <div class="landing-footer-inner">
          <div>${renderLogo({ darkBg: false })}</div>
          <div class="footer-links">
            <a href="#platform">Platform</a>
            <a href="#preview">Modules</a>
            <a href="#security">Security</a>
            <button type="button" id="footer-share-btn">Share Site &amp; App</button>
            <button type="button" data-info-modal="help">Help</button>
            <button type="button" data-info-modal="privacy">Privacy</button>
            <button type="button" data-info-modal="terms">Terms</button>
          </div>
          <div style="font-size:12.5px;color:var(--cm-text-muted);">© ${new Date().getFullYear()} Celestial Meet</div>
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
