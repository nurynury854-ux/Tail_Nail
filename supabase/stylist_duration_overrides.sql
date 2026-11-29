-- =====================================================================
-- Tail & Nail — owner-adjusted service times per stylist
-- Safe to re-run.
--
-- Service times live in lib/serviceDurations.ts (UNIVERSAL_DURATIONS plus a
-- few hard-coded exceptions). This table holds only what Kenny changes from
-- /admin: one row = "this stylist takes N minutes for this service on
-- hand/foot". It wins over everything in code; deleting the row restores the
-- default.
--
-- Deliberately NOT the older service_durations table: that one is filled
-- with defaults whenever a stylist is created and has drifted from the
-- times the site actually uses, so honoring it would silently change every
-- stylist's durations.
-- =====================================================================

CREATE TABLE IF NOT EXISTS stylist_duration_overrides (
  stylist_id  TEXT NOT NULL REFERENCES stylists(id) ON DELETE CASCADE,
  service_id  TEXT NOT NULL,
  category    TEXT NOT NULL CHECK (category IN ('hand', 'foot')),
  minutes     INTEGER NOT NULL CHECK (minutes BETWEEN 5 AND 600),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (stylist_id, service_id, category)
);

-- Server-only: every read/write goes through the service-role API.
ALTER TABLE stylist_duration_overrides ENABLE ROW LEVEL SECURITY;
