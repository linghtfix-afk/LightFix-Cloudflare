CREATE TABLE photo_privacy (
  report_id TEXT PRIMARY KEY REFERENCES reports(id) ON DELETE CASCADE,
  hide_before INTEGER NOT NULL DEFAULT 0 CHECK(hide_before IN (0,1)),
  hide_after INTEGER NOT NULL DEFAULT 0 CHECK(hide_after IN (0,1)),
  reason TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL
);
