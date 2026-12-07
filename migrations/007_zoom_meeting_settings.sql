-- Add Zoom-style meeting settings while preserving automatic attendance tracking
ALTER TABLE meetings ADD COLUMN passcode TEXT NOT NULL DEFAULT '';
ALTER TABLE meetings ADD COLUMN host_video_on INTEGER NOT NULL DEFAULT 1;
ALTER TABLE meetings ADD COLUMN participant_video_on INTEGER NOT NULL DEFAULT 1;
ALTER TABLE meetings ADD COLUMN audio_mode TEXT NOT NULL DEFAULT 'both';
ALTER TABLE meetings ADD COLUMN allow_join_before_host INTEGER NOT NULL DEFAULT 0;
ALTER TABLE meetings ADD COLUMN mute_upon_entry INTEGER NOT NULL DEFAULT 1;
ALTER TABLE meetings ADD COLUMN auto_record_mode TEXT NOT NULL DEFAULT 'none';
ALTER TABLE meetings ADD COLUMN allow_participant_share INTEGER NOT NULL DEFAULT 0;
ALTER TABLE meetings ADD COLUMN allow_participant_record INTEGER NOT NULL DEFAULT 0;
ALTER TABLE meetings ADD COLUMN allow_participant_whiteboard INTEGER NOT NULL DEFAULT 0;
