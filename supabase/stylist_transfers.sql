-- =====================================================================
-- Tail & Nail — scheduled stylist branch transfers
-- Safe to re-run.
--
-- Kenny schedules "this stylist moves to that branch from date X". Until X
-- she stays bookable at her current branch for dates before X and is already
-- bookable at the new branch for dates from X on (lib/stylistTransfers.ts).
-- On X her stylists.branch_id and linked accounts are moved; everything else
-- (grade, leave, weekly hours, per-service times) is keyed by stylist_id, so
-- it moves with her untouched. Checkout orders and bonuses keep their
-- snapshots and are never changed.
-- =====================================================================

CREATE TABLE IF NOT EXISTS stylist_transfers (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  stylist_id      TEXT NOT NULL REFERENCES stylists(id) ON DELETE CASCADE,
  from_branch_id  TEXT NOT NULL,
  to_branch_id    TEXT NOT NULL,
  effective_date  DATE NOT NULL,
  status          TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'applied', 'cancelled')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  applied_at      TIMESTAMPTZ,
  CHECK (from_branch_id <> to_branch_id)
);

-- At most one pending move per stylist.
CREATE UNIQUE INDEX IF NOT EXISTS stylist_transfers_one_pending
  ON stylist_transfers (stylist_id) WHERE status = 'scheduled';

-- Server-only: every read/write goes through the service-role API.
ALTER TABLE stylist_transfers ENABLE ROW LEVEL SECURITY;
