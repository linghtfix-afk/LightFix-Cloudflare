ALTER TABLE display_settings ADD COLUMN show_photo_controls INTEGER NOT NULL DEFAULT 1 CHECK (show_photo_controls IN (0,1));
