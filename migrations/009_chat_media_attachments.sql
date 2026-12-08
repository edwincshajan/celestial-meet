-- Support WhatsApp/Telegram-style audio, video, image, and document attachments in chat messages
ALTER TABLE chat_messages ADD COLUMN attachment_kind TEXT NOT NULL DEFAULT '';
ALTER TABLE chat_messages ADD COLUMN attachment_name TEXT NOT NULL DEFAULT '';
ALTER TABLE chat_messages ADD COLUMN attachment_mime TEXT NOT NULL DEFAULT '';
ALTER TABLE chat_messages ADD COLUMN attachment_size INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chat_messages ADD COLUMN attachment_key TEXT NOT NULL DEFAULT '';
