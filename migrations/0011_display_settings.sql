CREATE TABLE display_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  group_reports INTEGER NOT NULL DEFAULT 0 CHECK (group_reports IN (0,1)),
  show_cancel INTEGER NOT NULL DEFAULT 0 CHECK (show_cancel IN (0,1))
);
INSERT INTO display_settings(id, group_reports, show_cancel) VALUES(1, 0, 0);
