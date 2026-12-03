-- Add view-only / no-download and screen-capture deterrent flags to library_resources
ALTER TABLE library_resources ADD COLUMN allow_download INTEGER NOT NULL DEFAULT 1;
ALTER TABLE library_resources ADD COLUMN prevent_screenshot_deterrent INTEGER NOT NULL DEFAULT 0;
