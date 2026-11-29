import { NextRequest, NextResponse } from 'next/server'
import { hasSupabaseConfig, createAdminClient } from '@/lib/supabase'
import { durationMapForStylist, loadDurationOverrides } from '@/lib/serviceDurations'

// Service-role client: the anon key ships in the browser bundle, so tables are
// closed to it by RLS and every server read/write goes through this instead.
const db = createAdminClient()

// GET /api/service-durations?category=hand|foot&stylist_id=...
// Returns the durations for this stylist: the universal times, the per-stylist
// exceptions in lib/serviceDurations.ts, and Kenny's /admin adjustments on top.
// Without stylist_id — 不指定, where the stylist is only picked when the booking is
// written — the universal times are returned; /api/bookings then recomputes the real
// duration for whoever it assigns. branch_id is accepted but ignored.
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const category = (searchParams.get('category') || 'hand') as 'hand' | 'foot'
  const stylistId = searchParams.get('stylist_id')

  let stylistName: string | null = null
  let durationOverrides: Record<string, number> | undefined
  if (stylistId && hasSupabaseConfig && db) {
    // The name matters because an /admin-created 不點 has a UUID, not sty-budian.
    // A failed (not just empty) lookup must not silently fall through to the
    // universal/shorter duration: the booking page uses this response to size
    // the /api/slots availability check, and POST /api/bookings separately
    // recomputes the real (possibly longer) duration from the full stylist
    // row it already has — a slot checked as free for a too-short duration
    // can end up storing a longer end_time than what was actually validated
    // against other bookings, i.e. a real double-booking risk.
    const { data, error } = await db.from('stylists').select('name').eq('id', stylistId).maybeSingle()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    stylistName = data?.name ?? null
    // Kenny's /admin adjustments — must match what POST /api/bookings will use.
    durationOverrides = (await loadDurationOverrides(db, [stylistId]))[stylistId]
  }

  return NextResponse.json(
    durationMapForStylist(category, stylistId ? { id: stylistId, name: stylistName, durationOverrides } : null),
  )
}
