-- Allow sending mail to any typed email address and save recipient contacts for autocomplete
CREATE TABLE mail_messages_new (
  id TEXT PRIMARY KEY,
  sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  recipient_email TEXT NOT NULL DEFAULT '',
  recipient_name TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0,
  is_archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO mail_messages_new (id, sender_id, recipient_id, recipient_email, recipient_name, subject, body, is_read, is_archived, created_at)
SELECT
  m.id,
  m.sender_id,
  m.recipient_id,
  COALESCE(u.email, ''),
  COALESCE(u.name, ''),
  m.subject,
  m.body,
  m.is_read,
  m.is_archived,
  m.created_at
FROM mail_messages m
LEFT JOIN users u ON u.id = m.recipient_id;

DROP TABLE mail_messages;
ALTER TABLE mail_messages_new RENAME TO mail_messages;

CREATE TABLE IF NOT EXISTS mail_contacts (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  last_used_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(owner_user_id, email)
);

INSERT OR IGNORE INTO mail_contacts (id, owner_user_id, email, display_name, last_used_at)
SELECT
  'mc_' || lower(hex(randomblob(8))),
  m.sender_id,
  LOWER(COALESCE(u.email, m.recipient_email)),
  COALESCE(u.name, m.recipient_name, ''),
  m.created_at
FROM mail_messages m
LEFT JOIN users u ON u.id = m.recipient_id
WHERE COALESCE(u.email, m.recipient_email) != '';
