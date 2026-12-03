import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { getDb, withTransaction } from './client.ts';
import { hashPassword, newId, sha256Hex } from '../security/crypto.ts';

export function runMigrations(db: DatabaseSync, migrationsDir?: string): string[] {
  const dir = migrationsDir || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations');
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const applied: string[] = [];

  for (const file of files) {
    const existing = db.prepare('SELECT version FROM schema_migrations WHERE version = ?').get(file) as { version: string } | undefined;
    if (existing) continue;

    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    withTransaction(db, () => {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations (version) VALUES (?)').run(file);
    });
    applied.push(file);
  }
  return applied;
}

export function seedSampleData(db: DatabaseSync): void {
  const existingUsers = db.prepare('SELECT COUNT(*) as count FROM users').get() as { count: number };
  if (existingUsers.count > 0) return;

  withTransaction(db, () => {
    const adminId = 'usr_admin_demo';
    const instructorId = 'usr_instructor_demo';
    const learnerId = 'usr_learner_demo';
    const learner2Id = 'usr_learner_two';

    const insertUser = db.prepare(`
      INSERT INTO users (id, email, name, password_hash, role, department, avatar_color)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    insertUser.run(adminId, 'admin@celestialmeet.edu', 'Elena Vance', hashPassword('AdminPass!2026'), 'admin', 'Platform Operations', '#0B0B0F');
    insertUser.run(instructorId, 'instructor@celestialmeet.edu', 'Dr. Marcus Chen', hashPassword('InstructorPass!2026'), 'instructor', 'Computer Science', '#155EEF');
    insertUser.run(learnerId, 'learner@celestialmeet.edu', 'Maya Patel', hashPassword('LearnerPass!2026'), 'learner', 'Computer Science', '#D62828');
    insertUser.run(learner2Id, 'alex.rivera@celestialmeet.edu', 'Alex Rivera', hashPassword('LearnerPass!2026'), 'learner', 'Applied Mathematics', '#155EEF');

    const now = Date.now();
    const hour = 3600_000;
    const day = 24 * hour;

    // Sample Meetings
    const meeting1Id = 'mtg_cs301_live';
    const meeting2Id = 'mtg_office_hours';
    const insertMeeting = db.prepare(`
      INSERT INTO meetings (id, room_code, title, description, host_id, status, waiting_room_enabled, allow_guests, recording_consent_required, scheduled_start, scheduled_end, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertMeeting.run(
      meeting1Id,
      'CS30-LIVE',
      'Distributed Systems Architecture Seminar',
      'Live lecture covering WebRTC signaling, consensus protocols, and exam readiness.',
      instructorId,
      'live',
      0,
      1,
      1,
      new Date(now - hour).toISOString(),
      new Date(now + 2 * hour).toISOString(),
      new Date(now - hour).toISOString()
    );
    insertMeeting.run(
      meeting2Id,
      'MATH-204B',
      'Applied Probability Study Clinic',
      'Weekly problem-solving clinic with collaborative whiteboard and Q&A.',
      instructorId,
      'waiting',
      1,
      1,
      1,
      new Date(now + day).toISOString(),
      new Date(now + day + hour).toISOString(),
      null
    );

    // Pre-seeded invite token (plaintext shown in demo notes: demo-invite-cs301)
    db.prepare(`
      INSERT INTO invite_tokens (id, meeting_id, token_hash, label, created_by, allow_guests, max_uses, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'inv_demo_cs301',
      meeting1Id,
      sha256Hex('demo-invite-cs301'),
      'Open Seminar Guest Link',
      instructorId,
      1,
      100,
      new Date(now + 30 * day).toISOString()
    );

    // Video Channel
    const channelId = 'chn_cs_lectures';
    db.prepare(`
      INSERT INTO video_channels (id, name, description, category, owner_id)
      VALUES (?, ?, ?, ?, ?)
    `).run(channelId, 'CS 301 Lecture Archive', 'Recorded seminars, walkthroughs, and short explainer clips.', 'Lectures', instructorId);

    // Sample Exams
    const exam1Id = 'exm_security_midterm';
    const exam2Id = 'exm_algo_practice';
    db.prepare(`
      INSERT INTO exams (id, exam_code, title, course_name, description, created_by, duration_minutes, available_from, available_until, max_attempts, require_fullscreen_deterrent, require_identity_check, allow_calculator, allow_scratchpad, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      exam1Id,
      'CM-401SEC',
      'Network Security & Systems Midterm',
      'CS 301 · Distributed Systems',
      'Timed assessment covering cryptographic hashes, WebRTC transport security, and database transactions. Single attempt enforced by server.',
      instructorId,
      45,
      new Date(now - day).toISOString(),
      new Date(now + 14 * day).toISOString(),
      1,
      1,
      1,
      1,
      1,
      'published'
    );
    db.prepare(`
      INSERT INTO exams (id, exam_code, title, course_name, description, created_by, duration_minutes, available_from, available_until, max_attempts, require_fullscreen_deterrent, require_identity_check, allow_calculator, allow_scratchpad, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      exam2Id,
      'CM-102PRAC',
      'Algorithms Readiness Check (Practice)',
      'CS 102 · Algorithms',
      'Open practice assessment allowing up to 3 attempts with immediate objective feedback.',
      instructorId,
      20,
      new Date(now - day).toISOString(),
      new Date(now + 30 * day).toISOString(),
      3,
      0,
      0,
      1,
      1,
      'published'
    );

    const insertQ = db.prepare(`
      INSERT INTO questions (id, exam_id, position, type, prompt, options_json, correct_answer_json, points, rubric)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertQ.run(
      'q_sec_1', exam1Id, 1, 'multiple_choice',
      'Why should meeting invite tokens be stored as cryptographic SHA-256 hashes rather than plaintext in the database?',
      JSON.stringify([
        'To reduce database disk usage by 90%',
        'So a read-only database compromise does not expose active invite tokens',
        'Because WebRTC requires hashed URLs for ICE negotiation',
        'To allow browsers to decode the host password from the token'
      ]),
      JSON.stringify(1),
      5,
      'Objective single-choice'
    );
    insertQ.run(
      'q_sec_2', exam1Id, 2, 'multi_select',
      'Which statements accurately describe WebRTC media transport and browser exam security?',
      JSON.stringify([
        'A TURN relay helps peers connect when symmetric NAT or strict firewalls block direct P2P paths',
        'Peer-to-peer full mesh scales reliably to 100+ simultaneous video publishers',
        'Browser fullscreen and focus checks are deterrents and cannot guarantee a tamper-proof device',
        'Server-side attempt expiration prevents late answer submissions after time runs out'
      ]),
      JSON.stringify([0, 2, 3]),
      10,
      'All accurate statements must be selected'
    );
    insertQ.run(
      'q_sec_3', exam1Id, 3, 'short_answer',
      'Explain in 2–3 sentences why database transactions are essential when booking an appointment slot or creating a single-attempt exam session.',
      '[]',
      'null',
      10,
      'Award full credit if student mentions atomicity/preventing race conditions or duplicate bookings/attempts.'
    );

    insertQ.run(
      'q_prac_1', exam2Id, 1, 'multiple_choice',
      'What is the worst-case time complexity of binary search on a sorted array of n elements?',
      JSON.stringify(['O(1)', 'O(log n)', 'O(n)', 'O(n log n)']),
      JSON.stringify(1),
      5,
      'Objective'
    );
    insertQ.run(
      'q_prac_2', exam2Id, 2, 'short_answer',
      'Name one real-world use case for a hash table in a web application backend.',
      '[]',
      'null',
      5,
      'Mention session lookup, rate limiting, or token verification.'
    );

    // Sample Calendar Events
    const insertEvent = db.prepare(`
      INSERT INTO calendar_events (id, user_id, title, description, event_type, start_time, end_time, timezone, recurrence, recurrence_count, reminder_minutes, linked_meeting_id, linked_exam_id, location)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertEvent.run(
      'evt_seminar_today', instructorId,
      'CS 301: Distributed Systems Seminar',
      'Live video lecture + Q&A in Celestial Meet.',
      'meeting',
      new Date(now + 2 * hour).toISOString(),
      new Date(now + 3 * hour).toISOString(),
      'UTC', 'weekly', 4, 15, meeting1Id, null, 'Room CS30-LIVE'
    );
    insertEvent.run(
      'evt_exam_window', instructorId,
      'Network Security Midterm Window',
      'Complete the 45-minute secure exam in Celestial Exam Workspace.',
      'exam',
      new Date(now + day).toISOString(),
      new Date(now + day + 2 * hour).toISOString(),
      'UTC', 'none', 1, 30, null, exam1Id, 'Exam Code: CM-401SEC'
    );
    insertEvent.run(
      'evt_study_session', learnerId,
      'Peer Study Session: Consensus & TLS',
      'Review lecture notes and sample digital library chapters.',
      'study_session',
      new Date(now + 2 * day).toISOString(),
      new Date(now + 2 * day + hour).toISOString(),
      'UTC', 'none', 1, 15, meeting2Id, null, 'Study Pod B'
    );

    // Sample Digital Library Resources (clearly flagged is_sample = 1)
    const insertLib = db.prepare(`
      INSERT INTO library_resources (id, title, author, category, subject, description, content_markdown, is_sample, visibility, uploaded_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const lib1Id = 'lib_webrtc_handbook';
    const lib2Id = 'lib_exam_integrity';
    const lib3Id = 'lib_sql_transactions';
    const lib4Id = 'lib_study_guide';

    insertLib.run(
      lib1Id,
      'Real-Time Media Architecture: STUN, TURN, and SFUs',
      'Dr. Marcus Chen',
      'book',
      'Computer Science',
      'Sample guide explaining NAT traversal, ICE candidate negotiation, and when to transition from P2P mesh to an SFU.',
      `# Real-Time Media Architecture\n\n> **Sample Library Content** — Included to demonstrate the Celestial Meet Digital Library reader.\n\n## 1. Why NAT Traversal Matters\nMost devices sit behind routers using Network Address Translation (NAT). WebRTC uses **ICE** (Interactive Connectivity Establishment) to discover reachable candidate addresses.\n\n## 2. STUN vs. TURN\n- **STUN** discovers your public reflexive IP/port.\n- **TURN** relays encrypted media traffic when direct peer-to-peer paths are blocked by symmetric NATs or strict enterprise firewalls.\n\n## 3. Scaling Beyond Small Rooms\nA peer-to-peer mesh requires each participant to upload N-1 streams. For classrooms or seminars larger than ~4–6 participants, an **SFU (Selective Forwarding Unit)** receives one upstream per publisher and forwards streams selectively.`,
      1, 'all', instructorId
    );
    insertLib.run(
      lib2Id,
      'Academic Integrity & Browser Assessment Security',
      'Celestial Academic Committee',
      'guide',
      'Assessment Policy',
      'Sample policy handbook detailing honest deterrent controls, server-enforced timers, and manual review workflows.',
      `# Academic Integrity & Assessment Security\n\n> **Sample Library Content** — Policy reference for instructors and learners.\n\n## Honest Threat Modeling\nStandard web browsers cannot guarantee a tamper-proof operating system. Fullscreen prompts, visibility listeners, and tab-switch logs act as **deterrents and audit signals**, not infallible hardware locks.\n\n## Server-Enforced Controls\n1. **Server-side timestamps**: Attempts expire on the server regardless of client clock tampering.\n2. **Single-attempt transactions**: Prevents duplicate attempt creation under concurrent requests.\n3. **Answer key isolation**: Correct options remain on the server during active attempts.`,
      1, 'all', adminId
    );
    insertLib.run(
      lib3Id,
      'Relational Data Modeling & ACID Transactions',
      'Prof. Hannah Brooks',
      'course',
      'Databases',
      'Sample course module covering normalization, foreign keys, WAL concurrency, and atomic booking workflows.',
      `# Relational Data Modeling & ACID Transactions\n\n> **Sample Library Content** — Course reading module.\n\n## Atomicity in Practice\nWhen a learner books a tutoring slot, the system must simultaneously:\n- Verify slot availability\n- Insert the booking record\n- Provision the calendar event and meeting room\n\nWrapping these steps in \`BEGIN IMMEDIATE ... COMMIT\` guarantees no partial state ever persists.`,
      1, 'all', instructorId
    );
    insertLib.run(
      lib4Id,
      'Effective Remote Study & Time-Blocking Blueprint',
      'Celestial Learning Lab',
      'material',
      'Study Skills',
      'Sample printable study material for managing recurring classes, reminders, and active recall sessions.',
      `# Effective Remote Study Blueprint\n\n> **Sample Library Content** — Study skill worksheet.\n\n- Block dedicated 50-minute focus intervals in **Celestial Calendar**.\n- Bookmark primary readings and track completion percentage in the **Digital Library**.\n- Test recall using **Practice Assessments** before graded exam windows open.`,
      1, 'all', instructorId
    );

    // Default bookmark & reading progress for learner
    db.prepare('INSERT INTO bookmarks (id, user_id, resource_id) VALUES (?, ?, ?)').run(newId('bmk'), learnerId, lib1Id);
    db.prepare('INSERT INTO reading_progress (id, user_id, resource_id, progress_percent, last_note) VALUES (?, ?, ?, ?, ?)').run(
      newId('prg'), learnerId, lib1Id, 45, 'Reviewed Section 2 on TURN relays.'
    );

    // Chat Channels & Messages
    const chGeneral = 'ch_general';
    const chCs301 = 'ch_cs301';
    db.prepare('INSERT INTO chat_channels (id, name, description, channel_type, created_by) VALUES (?, ?, ?, ?, ?)').run(
      chGeneral, 'Campus Commons', 'Announcements and platform-wide Q&A.', 'general', adminId
    );
    db.prepare('INSERT INTO chat_channels (id, name, description, channel_type, created_by) VALUES (?, ?, ?, ?, ?)').run(
      chCs301, 'CS 301 · Distributed Systems', 'Course discussion, seminar links, and midterm prep.', 'course', instructorId
    );
    db.prepare('INSERT INTO chat_messages (id, channel_id, sender_id, body) VALUES (?, ?, ?, ?)').run(
      newId('msg'), chCs301, instructorId, 'Welcome to CS 301! Today’s seminar covers WebRTC signaling and TURN relays. Exam code CM-401SEC opens tomorrow.'
    );
    db.prepare('INSERT INTO chat_messages (id, channel_id, sender_id, body) VALUES (?, ?, ?, ?)').run(
      newId('msg'), chCs301, learnerId, 'Thanks Dr. Chen! I bookmarked the Real-Time Media Architecture guide in the Digital Library.'
    );

    // Mail Messages
    db.prepare('INSERT INTO mail_messages (id, sender_id, recipient_id, subject, body) VALUES (?, ?, ?, ?, ?)').run(
      newId('mail'), instructorId, learnerId,
      'CS 301 Midterm Preparation & Guidelines',
      'Hi Maya,\n\nPlease review the Network Security & Systems Midterm window on your Calendar (Exam Code: CM-401SEC). You can also test your browser setup with the Algorithms Readiness Check.\n\nBest,\nDr. Marcus Chen'
    );

    // Scheduler Profile
    db.prepare(`
      INSERT INTO scheduler_profiles (id, user_id, slug, title, description, duration_minutes, timezone, available_days, start_hour, end_hour)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'sch_dr_chen', instructorId, 'dr-chen-office-hours',
      'Dr. Marcus Chen — Office Hours',
      'Book a 30-minute academic advising or project architecture review session. Automatically creates a Celestial Meet room.',
      30, 'UTC', 'Mon,Tue,Wed,Thu,Fri', 9, 17
    );

    // Collaborative Whiteboard
    db.prepare(`
      INSERT INTO whiteboards (id, title, owner_id, meeting_id, elements_json)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      'wb_webrtc_flow',
      'WebRTC Signaling & TURN Topology',
      instructorId,
      meeting1Id,
      JSON.stringify([
        { id: 'el1', type: 'rect', x: 60, y: 70, w: 170, h: 74, color: '#155EEF', text: 'Browser Peer A' },
        { id: 'el2', type: 'rect', x: 320, y: 70, w: 190, h: 74, color: '#0B0B0F', text: 'WSS Signaling Server' },
        { id: 'el3', type: 'rect', x: 600, y: 70, w: 170, h: 74, color: '#155EEF', text: 'Browser Peer B' },
        { id: 'el4', type: 'rect', x: 320, y: 210, w: 190, h: 68, color: '#D62828', text: 'TURN Relay (Fallback)' },
        { id: 'el5', type: 'arrow', x1: 230, y1: 107, x2: 320, y2: 107, color: '#0B0B0F' },
        { id: 'el6', type: 'arrow', x1: 510, y1: 107, x2: 600, y2: 107, color: '#0B0B0F' }
      ])
    );

    // Dedicated Rooms (Spaces)
    const room1Id = 'spc_hall_a';
    db.prepare(`
      INSERT INTO spaces_rooms (id, name, location, capacity, equipment_json, status, linked_meeting_id, managed_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      room1Id, 'Innovation Hall A', 'Science Building · Floor 2 (Hybrid)', 48,
      JSON.stringify(['4K Tracking Camera', 'Ceiling Beamforming Mic', 'Dual Interactive Display']),
      'in_session', meeting1Id, adminId
    );
    db.prepare(`
      INSERT INTO spaces_rooms (id, name, location, capacity, equipment_json, status, linked_meeting_id, managed_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'spc_pod_b', 'Seminar Pod B', 'Library Wing · Room 204', 12,
      JSON.stringify(['USB-C Conference Bar', 'Digital Whiteboard Display']),
      'available', meeting2Id, adminId
    );

    // Visitor Management Pass
    db.prepare(`
      INSERT INTO visitor_passes (id, pass_code, visitor_name, visitor_email, organization, purpose, host_user_id, space_room_id, expected_at, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'vis_demo_01', 'VIS-8842', 'Jordan Mercer', 'j.mercer@edtech-partner.org', 'OpenEd Standards Consortium',
      'Guest lecture & hybrid room AV audit', instructorId, room1Id, new Date(now + 3 * hour).toISOString(), 'expected'
    );

    // Audit Event
    db.prepare(`
      INSERT INTO audit_events (id, actor_user_id, entity_type, entity_id, event_type, severity, details_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      newId('aud'), adminId, 'system', 'platform', 'seed_initialized', 'info',
      JSON.stringify({ message: 'Initial demo users, meetings, exams, and sample library items seeded.' })
    );
  });
}

export function seedDigitalNotesSamples(db: DatabaseSync): void {
  const instructor = db.prepare(`SELECT id FROM users WHERE role IN ('instructor', 'admin') ORDER BY CASE role WHEN 'instructor' THEN 0 ELSE 1 END LIMIT 1`).get() as { id: string } | undefined;
  if (!instructor) return;

  const notes = [
    {
      id: 'lib_notes_raft',
      title: 'Digital Notes: Distributed Consensus & Raft Protocol',
      author: 'Dr. Marcus Chen',
      subject: 'Computer Science',
      description: 'View-only lecture notes covering leader election, log replication, term numbers, and split-brain safety.',
      content: `# Distributed Consensus & Raft Protocol\n\n> **Sample Protected Digital Notes** — View-only study material. Downloads, copying, and screen capture are restricted.\n\n## 1. Core Roles in Raft\nEvery node in a Raft cluster is in one of three states:\n- **Leader**: Handles all client writes and replicates log entries via \`AppendEntries\`.\n- **Follower**: Passive node that responds to RPCs and starts an election if its election timeout elapses.\n- **Candidate**: Transitional state during leader election requesting votes via \`RequestVote\`.\n\n## 2. Safety Guarantees\n- **Election Safety**: At most one leader can be elected in a given term.\n- **Log Matching**: If two logs contain an entry with the same index and term, they are identical up to that index.\n- **Quorum Rule**: Decisions require a strict majority \`floor(N / 2) + 1\`.`,
    },
    {
      id: 'lib_notes_crypto',
      title: 'Digital Notes: Cryptographic Hashing, HMAC & Sessions',
      author: 'Elena Vance',
      subject: 'Cybersecurity',
      description: 'Protected security revision notes covering SHA-256 token hashing, scrypt KDF, CSRF defense, and timing-safe comparisons.',
      content: `# Cryptographic Hashing, HMAC & Sessions\n\n> **Sample Protected Digital Notes** — View-only study material. Downloads, copying, and screen capture are restricted.\n\n## 1. Password Storage vs. Token Hashing\n- **Passwords** require slow, memory-hard KDFs like \`scrypt\` or \`Argon2id\` with unique per-user random salts.\n- **High-entropy API/invite tokens** (e.g., 256-bit random tokens) can be hashed with fast cryptographic **SHA-256** before database storage.\n\n## 2. Preventing Timing Side Channels\nAlways verify HMAC signatures and CSRF tokens using constant-time equality (\`crypto.timingSafeEqual\`) so response latency never leaks prefix matches.`,
    },
    {
      id: 'lib_notes_webrtc',
      title: 'Digital Notes: WebRTC Signaling, ICE & NAT Traversal',
      author: 'Dr. Marcus Chen',
      subject: 'Networking',
      description: 'View-only lab notes detailing SDP offer/answer negotiation, STUN reflexive candidates, TURN relays, and SFU scaling.',
      content: `# WebRTC Signaling, ICE & NAT Traversal\n\n> **Sample Protected Digital Notes** — View-only study material. Downloads, copying, and screen capture are restricted.\n\n## 1. Signaling vs. Media Plane\nWebRTC does not mandate a signaling protocol; applications exchange **SDP Offers/Answers** and **ICE Candidates** over authenticated WebSockets (\`WSS\`).\n\n## 2. Candidate Priority Order\n1. **Host Candidates** (direct LAN interfaces)\n2. **Server Reflexive (STUN)** (public NAT-mapped IP:Port)\n3. **Relayed (TURN)** (authenticated media relay used behind symmetric NATs)`,
    },
    {
      id: 'lib_notes_acid',
      title: 'Digital Notes: Database Locking, WAL & ACID Isolation',
      author: 'Prof. Hannah Brooks',
      subject: 'Databases',
      description: 'Protected study notes on Write-Ahead Logging, BEGIN IMMEDIATE transactions, and preventing race conditions in bookings.',
      content: `# Database Locking, WAL & ACID Isolation\n\n> **Sample Protected Digital Notes** — View-only study material. Downloads, copying, and screen capture are restricted.\n\n## 1. Write-Ahead Logging (WAL)\nIn WAL mode, readers do not block writers and writers do not block readers—changes append sequentially to the \`-wal\` log before checkpointing.\n\n## 2. Atomic Multi-Step Workflows\nBooking appointments or starting single-attempt exams must wrap **check + insert + audit** inside a single \`BEGIN IMMEDIATE ... COMMIT\` transaction to prevent TOCTOU race conditions.`,
    },
    {
      id: 'lib_notes_algo',
      title: 'Digital Notes: Graph Traversal, DP & Asymptotic Bounds',
      author: 'Celestial Learning Lab',
      subject: 'Algorithms',
      description: 'View-only exam revision sheet summarizing BFS, DFS, Dijkstra, memoization, and Big-O complexity bounds.',
      content: `# Graph Traversal, DP & Asymptotic Bounds\n\n> **Sample Protected Digital Notes** — View-only study material. Downloads, copying, and screen capture are restricted.\n\n## 1. Shortest Path & Traversal\n- **BFS**: \`O(V + E)\` — optimal for unweighted shortest paths.\n- **DFS**: \`O(V + E)\` — cycle detection, topological sort, connected components.\n- **Dijkstra (Binary Heap)**: \`O((V + E) log V)\` — non-negative edge weights.\n\n## 2. Dynamic Programming Checklist\n1. Identify overlapping subproblems and optimal substructure.\n2. Define state transition & base cases.\n3. Choose top-down memoization or bottom-up tabulation.`,
    },
  ];

  const stmt = db.prepare(`
    INSERT OR IGNORE INTO library_resources
      (id, title, author, category, subject, description, content_markdown, is_sample, visibility, uploaded_by, allow_download, prevent_screenshot_deterrent)
    VALUES (?, ?, ?, 'material', ?, ?, ?, 1, 'all', ?, 0, 1)
  `);

  withTransaction(db, () => {
    for (const n of notes) {
      stmt.run(n.id, n.title, n.author, n.subject, n.description, n.content, instructor.id);
    }
  });
}

export function seedAttendanceSamples(db: DatabaseSync): void {
  const existing = db.prepare('SELECT COUNT(*) as count FROM attendance_records').get() as { count: number };
  if (existing.count > 0) return;

  const liveMeeting = db.prepare(`SELECT id FROM meetings WHERE id = 'mtg_cs301_live'`).get() as { id: string } | undefined;
  if (!liveMeeting) return;

  const users = db.prepare(`SELECT id, email, name, role FROM users`).all() as Array<{ id: string; email: string; name: string; role: string }>;
  const byEmail = new Map(users.map((u) => [u.email, u]));
  const now = Date.now();
  const isoAgo = (mins: number) => new Date(now - mins * 60_000).toISOString();

  const insert = db.prepare(`
    INSERT OR IGNORE INTO attendance_records
      (id, meeting_id, user_id, attendee_name, attendee_email, attendee_role, status, check_in_at, last_seen_at, duration_minutes, source, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  withTransaction(db, () => {
    const inst = byEmail.get('instructor@celestialmeet.edu');
    const admin = byEmail.get('admin@celestialmeet.edu');
    const learner1 = byEmail.get('learner@celestialmeet.edu');
    const learner2 = byEmail.get('alex.rivera@celestialmeet.edu');

    if (inst) insert.run('att_seed_1', liveMeeting.id, inst.id, inst.name, inst.email, 'host', 'present', isoAgo(58), isoAgo(1), 57, 'auto', 'Session host');
    if (admin) insert.run('att_seed_2', liveMeeting.id, admin.id, admin.name, admin.email, 'cohost', 'present', isoAgo(55), isoAgo(2), 53, 'auto', 'Platform observer');
    if (learner1) insert.run('att_seed_3', liveMeeting.id, learner1.id, learner1.name, learner1.email, 'learner', 'present', isoAgo(54), isoAgo(1), 53, 'auto', '');
    if (learner2) insert.run('att_seed_4', liveMeeting.id, learner2.id, learner2.name, learner2.email, 'learner', 'late', isoAgo(39), isoAgo(4), 35, 'manual', 'Joined after traffic delay');
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const db = getDb();
  const applied = runMigrations(db);
  seedSampleData(db);
  seedDigitalNotesSamples(db);
  seedAttendanceSamples(db);
  console.log('Migrations complete.', applied.length ? `Applied: ${applied.join(', ')}` : 'Schema already up to date.');
}
