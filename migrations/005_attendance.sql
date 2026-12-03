-- Online Attendance Tracker schema
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS attendance_records (
  id TEXT PRIMARY KEY,
  meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  participant_id TEXT REFERENCES participants(id) ON DELETE SET NULL,
  attendee_name TEXT NOT NULL,
  attendee_email TEXT NOT NULL DEFAULT '',
  attendee_role TEXT NOT NULL DEFAULT 'learner',
  status TEXT NOT NULL DEFAULT 'present' CHECK (status IN ('present', 'late', 'absent', 'excused')),
  check_in_at TEXT,
  last_seen_at TEXT,
  left_at TEXT,
  duration_minutes INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'auto' CHECK (source IN ('auto', 'manual', 'self_checkin')),
  notes TEXT NOT NULL DEFAULT '',
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(meeting_id, attendee_name, attendee_email)
);

CREATE INDEX IF NOT EXISTS idx_attendance_meeting ON attendance_records(meeting_id, status);
CREATE INDEX IF NOT EXISTS idx_attendance_user ON attendance_records(user_id);
