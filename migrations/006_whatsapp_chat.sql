-- WhatsApp-style chat extensions: replies, reactions, and direct chats
PRAGMA foreign_keys = ON;

ALTER TABLE chat_channels ADD COLUMN dm_pair_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_channels_dm_pair ON chat_channels(dm_pair_key) WHERE dm_pair_key IS NOT NULL;

ALTER TABLE chat_messages ADD COLUMN reply_to_id TEXT;
ALTER TABLE chat_messages ADD COLUMN reply_preview_json TEXT;
ALTER TABLE chat_messages ADD COLUMN reactions_json TEXT NOT NULL DEFAULT '{}';
