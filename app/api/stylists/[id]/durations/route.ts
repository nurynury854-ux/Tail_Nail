import { NextRequest, NextResponse } from 'next/server'
import { hasSupabaseConfig, createAdminClient } from '@/lib/supabase'
import { isAdminRequest } from '@/lib/adminAuth'
import { emitBookingEvent } from '@/lib/bookingEvents'
import { enrichServiceDurationsForStylist } from '@/lib/bookingAvailability'
import {
  UNIVERSAL_DURATIONS,
  defaultDurationForStylist,
  durationForStylist,
  loadDurationOverrides,
  overrideKey,
} from '@/lib/serviceDurations'
import { minutesToTime, timeToMinutes } from '@/lib/bookingUtils'
import { taipeiToday } from '@/lib/dateTW'
import { SERVICES, type Booking } from '@/lib/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const db = createAdminClient()

// Kenny's per-stylist service times.
//
// GET → every service's hand/foot minutes for this stylist, with the default
//       alongside so the admin can see what was changed.
// PUT { service_id, category, minutes | null } → set (null = back to default),
//       then re-time every upcoming confirmed booking of hers that contains
//       that service, so her estimates and the calendar move with it.

async function loadStylist(id: string) {
  const { data } = await db!.from('stylists').select('id, name, branch_id').eq('id', id).maybeSingle()
  return data as { id: string; name: string; branch_id: string } | null
}

export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  if (!(await isAdminRequest(request))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasSupabaseConfig || !db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 500 })

  const stylist = await loadStylist(params.id)
  if (!stylist) return NextResponse.json({ error: '找不到此美甲師' }, { status: 404 })
  const durationOverrides = (await loadDurationOverrides(db, [stylist.id]))[stylist.id] || {}
  const ref = { ...stylist, durationOverrides }

  const nameById = new Map(SERVICES.map((s) => [s.id, s.name]))
  const rows = Object.keys(UNIVERSAL_DURATIONS).map((serviceId) => ({
    service_id: serviceId,
    service_name: nameById.get(serviceId) || serviceId,
    hand: durationForStylist(serviceId, 'hand', ref)!,
    foot: durationForStylist(serviceId, 'foot', ref)!,
    hand_default: defaultDurationForStylist(serviceId, 'hand', stylist)!,
    foot_default: defaultDurationForStylist(serviceId, 'foot', stylist)!,
  }))
  return NextResponse.json({ stylist: { id: stylist.id, name: stylist.name }, rows })
}

export async function PUT(request: NextRequest, { params }: { params: { id: string } }) {
  if (!(await isAdminRequest(request))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasSupabaseConfig || !db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 500 })

  const body = (await request.json().catch(() => ({}))) as {
    service_id?: string
    category?: string
    minutes?: number | null
  }
  const serviceId = body.service_id || ''
  const category = body.category
  if (!UNIVERSAL_DURATIONS[serviceId]) return NextResponse.json({ error: '未知的服務項目' }, { status: 400 })
  if (category !== 'hand' && category !== 'foot') return NextResponse.json({ error: '部位錯誤' }, { status: 400 })
  const minutes = body.minutes
  if (minutes !== null && (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 5 || minutes > 600)) {
    return NextResponse.json({ error: '時間需為 5–600 分鐘的整數' }, { status: 400 })
  }

  const stylist = await loadStylist(params.id)
  if (!stylist) return NextResponse.json({ error: '找不到此美甲師' }, { status: 404 })

  // Setting it to the default is the same as clearing it — no row left behind.
  const isDefault = minutes === null || minutes === defaultDurationForStylist(serviceId, category, stylist)
  const { error: writeError } = isDefault
    ? await db
        .from('stylist_duration_overrides')
        .delete()
        .eq('stylist_id', stylist.id)
        .eq('service_id', serviceId)
        .eq('category', category)
    : await db.from('stylist_duration_overrides').upsert(
        { stylist_id: stylist.id, service_id: serviceId, category, minutes, updated_at: new Date().toISOString() },
        { onConflict: 'stylist_id,service_id,category' },
      )
  if (writeError) {
    const missing = /stylist_duration_overrides/.test(writeError.message)
    return NextResponse.json(
      { error: missing ? '資料表尚未建立，請先執行 supabase/stylist_duration_overrides.sql' : writeError.message },
      { status: 500 },
    )
  }

  // Re-time her upcoming bookings that include this service on this body part.
  const durationOverrides = (await loadDurationOverrides(db, [stylist.id]))[stylist.id] || {}
  const { data: upcoming, error: upcomingError } = await db
    .from('bookings')
    .select('*')
    .eq('stylist_id', stylist.id)
    .eq('status', 'confirmed')
    .eq('category', category)
    .gte('date', taipeiToday())
  if (upcomingError) return NextResponse.json({ error: upcomingError.message }, { status: 500 })

  const affected = ((upcoming || []) as Booking[]).filter((b) =>
    (b.selected_services || []).some((s) => s.service_id === serviceId),
  )
  const updated: Array<Pick<Booking, 'id' | 'branch_id' | 'date' | 'start_time' | 'end_time' | 'customer_name'> & { old_end_time: string }> = []
  for (const b of affected) {
    const { total, items } = enrichServiceDurationsForStylist({
      stylist: { ...stylist, durationOverrides },
      category,
      services: b.selected_services || [],
    })
    const endTime = minutesToTime(timeToMinutes(b.start_time) + total)
    if (total === b.total_duration && endTime === b.end_time.slice(0, 5)) continue
    const { error } = await db
      .from('bookings')
      .update({ selected_services: items, total_duration: total, end_time: endTime })
      .eq('id', b.id)
      .eq('status', 'confirmed')
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    updated.push({ id: b.id, branch_id: b.branch_id, date: b.date, start_time: b.start_time, end_time: endTime, customer_name: b.customer_name, old_end_time: b.end_time })
  }

  // A longer time can now run into her next appointment. Nothing is moved
  // automatically — the admin is told which ones so they can 改派 or call.
  const conflicts: Array<{ date: string; times: string; customers: string }> = []
  if (updated.length > 0) {
    const dates = Array.from(new Set(updated.map((u) => u.date)))
    const { data: dayRows } = await db
      .from('bookings')
      .select('id, date, start_time, end_time, customer_name')
      .eq('stylist_id', stylist.id)
      .eq('status', 'confirmed')
      .in('date', dates)
    const seen = new Set<string>()
    for (const u of updated) {
      for (const other of dayRows || []) {
        if (other.id === u.id || other.date !== u.date) continue
        const pair = [u.id, other.id].sort().join(':')
        if (seen.has(pair)) continue
        seen.add(pair)
        if (timeToMinutes(other.start_time) < timeToMinutes(u.end_time) && timeToMinutes(other.end_time) > timeToMinutes(u.start_time)) {
          conflicts.push({
            date: u.date,
            times: `${u.start_time.slice(0, 5)}–${u.end_time} 與 ${other.start_time.slice(0, 5)}–${other.end_time.slice(0, 5)}`,
            customers: `${u.customer_name} / ${other.customer_name}`,
          })
        }
      }
    }
    // One signal per branch is enough: open calendars just re-fetch. A
    // booking's branch_id is its own snapshot, so use those, not hers.
    for (const branchId of Array.from(new Set(updated.map((u) => u.branch_id)))) {
      await emitBookingEvent(db, { bookingId: null, branchId, action: 'updated' })
    }
  }

  return NextResponse.json({ success: true, updated, conflicts })
}
