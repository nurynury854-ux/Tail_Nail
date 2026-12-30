import type { SupabaseClient } from '@supabase/supabase-js'
import { taipeiToday } from './dateTW'
import { emitBookingEvent } from './bookingEvents'

// Scheduled branch moves (supabase/stylist_transfers.sql).
//
// The rule everything follows: for a booking DATE, a stylist with a pending
// move belongs to the new branch from effective_date on and to her current
// branch before it. That holds before the move is applied, so a customer
// booking today for a date after the move already finds her at the new
// branch, and never at the old one.

export type StylistTransfer = {
  id: string
  stylist_id: string
  from_branch_id: string
  to_branch_id: string
  effective_date: string
  status: 'scheduled' | 'applied' | 'cancelled'
  created_at?: string
}

/** Pending moves. Fails soft (none) if the table isn't there yet. */
export async function loadPendingTransfers(db: SupabaseClient): Promise<StylistTransfer[]> {
  const { data, error } = await db.from('stylist_transfers').select('*').eq('status', 'scheduled')
  if (error) {
    console.warn(`stylist_transfers unavailable: ${error.message}`)
    return []
  }
  return (data || []) as StylistTransfer[]
}

/** Which branch this stylist works at on `date`. */
export function branchOnDate(
  stylist: { id: string; branch_id: string },
  date: string,
  transfers: StylistTransfer[],
): string {
  const t = transfers.find((x) => x.stylist_id === stylist.id)
  if (!t) return stylist.branch_id
  return date >= t.effective_date ? t.to_branch_id : stylist.branch_id
}

/**
 * Stylists working at `branchId` on `date`: her own branch's, minus those who
 * have moved away by then, plus those who have moved in by then.
 */
export async function stylistsAtBranchOnDate<T extends { id: string; branch_id: string }>(
  db: SupabaseClient,
  args: { branchId: string; date: string; select: string; stylistId?: string | null; activeOnly?: boolean },
): Promise<{ data: T[]; error: { message: string } | null }> {
  const { branchId, date, select, stylistId, activeOnly = true } = args
  const transfers = await loadPendingTransfers(db)
  const incoming = transfers.filter((t) => t.to_branch_id === branchId).map((t) => t.stylist_id)

  const build = () => {
    let q = db.from('stylists').select(select)
    if (activeOnly) q = q.eq('is_active', true)
    if (stylistId) q = q.eq('id', stylistId)
    return q
  }
  const [own, moving] = await Promise.all([
    build().eq('branch_id', branchId),
    incoming.length ? build().in('id', incoming) : Promise.resolve({ data: [], error: null }),
  ])
  const error = own.error || moving.error
  if (error) return { data: [], error }

  const byId = new Map<string, T>()
  for (const row of [...((own.data || []) as unknown as T[]), ...((moving.data || []) as unknown as T[])]) byId.set(row.id, row)
  const data = Array.from(byId.values()).filter((s) => branchOnDate(s, date, transfers) === branchId)
  return { data, error: null }
}

/**
 * Carry out every move whose day has come: the stylist row and her linked
 * login(s) switch branch. Idempotent; cheap when nothing is due, so it is
 * called on read as well as from the daily cron.
 */
export async function applyDueTransfers(db: SupabaseClient): Promise<number> {
  const today = taipeiToday()
  const due = (await loadPendingTransfers(db)).filter((t) => t.effective_date <= today)
  for (const t of due) {
    const { error } = await db.from('stylists').update({ branch_id: t.to_branch_id }).eq('id', t.stylist_id)
    if (error) {
      console.error(`stylist transfer ${t.id} failed: ${error.message}`)
      continue
    }
    await db.from('accounts').update({ branch_id: t.to_branch_id, updated_at: new Date().toISOString() }).eq('stylist_id', t.stylist_id)
    await db
      .from('stylist_transfers')
      .update({ status: 'applied', applied_at: new Date().toISOString() })
      .eq('id', t.id)
      .eq('status', 'scheduled')
    for (const branchId of [t.from_branch_id, t.to_branch_id]) {
      await emitBookingEvent(db, { bookingId: null, branchId, action: 'updated' })
    }
  }
  return due.length
}
