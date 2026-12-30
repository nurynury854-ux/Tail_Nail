import { NextRequest, NextResponse } from 'next/server'
import { hasSupabaseConfig, createAdminClient } from '@/lib/supabase'
import { BRANCHES, SERVICES, Booking, Stylist, StylistGrade, TimeSlot } from '@/lib/types'
import { defaultWorkingHoursByDay, timeToMinutes, minutesToTime } from '@/lib/bookingUtils'
import { buildStylistOverrideMap, effectiveBranchClose, getAvailableStylistsForSlot, resolveBranchWindow, resolveStylistWindow } from '@/lib/scheduleUtils'
import { stylistMeetsGrade } from '@/lib/serviceGrades'
import { lastBookableDate } from '@/lib/dateTW'
import { stylistsAtBranchOnDate } from '@/lib/stylistTransfers'
import { durationForStylist, loadDurationOverrides } from '@/lib/serviceDurations'

// Service-role client: the anon key ships in the browser bundle, so tables are
// closed to it by RLS and every server read/write goes through this instead.
const db = createAdminClient()

export const dynamic = 'force-dynamic'
export const revalidate = 0

function jsonNoStore(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers)
  headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0')
  headers.set('Pragma', 'no-cache')
  headers.set('Expires', '0')
  return NextResponse.json(body, { ...init, headers })
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const branchId = searchParams.get('branch_id')
  const date = searchParams.get('date') // YYYY-MM-DD
  const serviceId = searchParams.get('service_id')
  const stylistId = searchParams.get('stylist_id')
  const totalDurationParam = searchParams.get('total_duration')
  const category = searchParams.get('category') as 'hand' | 'foot' | null
  const requiredGrade = searchParams.get('required_grade') as StylistGrade | null
  // 不指定: each stylist is checked against HER OWN time for these services.
  const serviceIds = (searchParams.get('service_ids') || '').split(',').filter(Boolean)

  if (!branchId || !date) {
    return jsonNoStore({ error: 'Missing required params: branch_id, date' }, { status: 400 })
  }

  const service = serviceId ? SERVICES.find((s) => s.id === serviceId) : null
  const totalDuration = Number(totalDurationParam || service?.duration_minutes || 0)

  if (Number.isNaN(totalDuration) || totalDuration <= 0) {
    return jsonNoStore({ error: 'Invalid branch or duration' }, { status: 400 })
  }

  // Parse date
  const [year, month, day] = date.split('-').map(Number)
  const dateObj = new Date(year, month - 1, day)

  // Compute current Taiwan time so past slots can be greyed out when date is today
  const nowTW = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Taipei' }))
  const todayTW = `${nowTW.getFullYear()}-${String(nowTW.getMonth() + 1).padStart(2, '0')}-${String(nowTW.getDate()).padStart(2, '0')}`
  const nowMinutes = date === todayTW ? nowTW.getHours() * 60 + nowTW.getMinutes() : -1

  // Same window POST /api/bookings enforces: through the end of next month.
  if (date > lastBookableDate()) {
    return jsonNoStore({ error: '目前只開放預約本月與下個月' }, { status: 400 })
  }

  if (!hasSupabaseConfig || !db) {
    // Fallback path requires branch from the static list for staff_count
    const branch = BRANCHES.find((b) => b.id === branchId)
    if (!branch) return jsonNoStore({ error: 'Invalid branch' }, { status: 400 })
    const fallbackHours = defaultWorkingHoursByDay(dateObj.getDay())
    if (!fallbackHours) return jsonNoStore({ slots: [], source: 'fallback' })

    const safeOpen = Math.max(fallbackHours.open, 11 * 60)
    const LATEST_START = 19 * 60 // 7pm — last slot that can start
    const EFFECTIVE_CLOSE = Math.max(fallbackHours.close, 22 * 60)
    const slots: TimeSlot[] = []
    for (let start = safeOpen; start < EFFECTIVE_CLOSE; start += 60) {
      if (start > LATEST_START) continue
      const end = start + totalDuration
      const fitsInHours = end <= EFFECTIVE_CLOSE
      const isPast = nowMinutes >= 0 && start <= nowMinutes
      const isTooEarlyToday = nowMinutes >= 0 && start < 12 * 60
      slots.push({
        time: minutesToTime(start),
        available: fitsInHours && !isPast && !isTooEarlyToday,
        bookingsCount: 0,
        availableStylists: fitsInHours && !isPast && !isTooEarlyToday ? branch.staff_count : 0,
      })
    }
    return jsonNoStore({ slots, source: 'fallback' })
  }

  try {
    const { data: existingBookings, error: bookingError } = await db
      .from('bookings')
      .select('*')
      .eq('branch_id', branchId)
      .eq('date', date)
      .eq('status', 'confirmed')

    if (bookingError) {
      console.error('Supabase bookings error:', bookingError)
      return jsonNoStore({ error: bookingError.message }, { status: 500 })
    }

    // Who works here on that date — a scheduled transfer counts from its day.
    const stylistQuery = stylistsAtBranchOnDate<Stylist>(db, {
      branchId,
      date,
      select: 'id, branch_id, name, bio, is_active, grade',
      stylistId,
    })

    const [{ data: stylists, error: stylistsError }, { data: branchHours, error: branchHoursError }, { data: branchOverride, error: branchOverrideError }] = await Promise.all([
      stylistQuery,
      db.from('branch_working_hours').select('*').eq('branch_id', branchId).maybeSingle(),
      db.from('branch_day_overrides').select('*').eq('branch_id', branchId).eq('date', date).maybeSingle(),
    ])

    if (stylistsError || branchHoursError || branchOverrideError) {
      const firstError = stylistsError || branchHoursError || branchOverrideError
      console.error('Supabase schedule dependency error:', firstError)
      return jsonNoStore({ error: firstError?.message || 'Failed to resolve schedule data' }, { status: 500 })
    }

    const allStylists = (stylists || []) as Stylist[]
    const activeStylists = requiredGrade
      ? allStylists.filter((s) => stylistMeetsGrade(s.grade, requiredGrade))
      : allStylists.filter((s) => !!s.grade)
    if (activeStylists.length === 0) {
      return jsonNoStore({ slots: [], source: 'database' })
    }

    const rawBranchWindow = resolveBranchWindow(dateObj, branchHours, branchOverride)
    if (!rawBranchWindow) {
      return jsonNoStore({ slots: [], source: 'database' })
    }
    const LATEST_START = 19 * 60 // 7pm — last slot that can start
    // Regular hours get a grace period so services finishing after the 9pm display
    // close aren't blocked. A day override (holiday/early close) is honoured exactly.
    const EFFECTIVE_CLOSE = effectiveBranchClose(rawBranchWindow)
    const branchWindow = {
      open: Math.max(rawBranchWindow.open, 11 * 60),
      close: EFFECTIVE_CLOSE,
    }

    const stylistIds = activeStylists.map((stylist) => stylist.id)
    const [{ data: weeklyRows, error: weeklyError }, { data: stylistOverrides, error: stylistOverrideError }] = await Promise.all([
      db.from('stylist_weekly_hours').select('*').in('stylist_id', stylistIds),
      db.from('stylist_day_overrides').select('*').in('stylist_id', stylistIds).eq('date', date),
    ])

    if (weeklyError || stylistOverrideError) {
      const firstError = weeklyError || stylistOverrideError
      console.error('Supabase stylist schedule error:', firstError)
      return jsonNoStore({ error: firstError?.message || 'Failed to resolve stylist schedule' }, { status: 500 })
    }

    const weeklyMap: Record<string, Array<{ day_of_week: number; start_time?: string | null; end_time?: string | null; is_working: boolean }>> = {}
    for (const row of weeklyRows || []) {
      if (!weeklyMap[row.stylist_id]) weeklyMap[row.stylist_id] = []
      weeklyMap[row.stylist_id].push(row)
    }

    const overrideMap = buildStylistOverrideMap(stylistOverrides || [])

    const bookingsByStylist: Record<string, Booking[]> = {}
    for (const booking of (existingBookings || []) as Booking[]) {
      if (!booking.stylist_id) continue
      if (!bookingsByStylist[booking.stylist_id]) bookingsByStylist[booking.stylist_id] = []
      bookingsByStylist[booking.stylist_id].push(booking)
    }

    const day = dateObj.getDay()
    const stylistWindows: Record<string, { open: number; close: number } | null> = {}
    for (const stylist of activeStylists) {
      const w = resolveStylistWindow(day, weeklyMap[stylist.id] || [], overrideMap[stylist.id])
      if (!w) {
        stylistWindows[stylist.id] = null
      } else {
        const effectiveClose = w.close >= rawBranchWindow.close
          ? Math.max(w.close, branchWindow.close)
          : w.close
        stylistWindows[stylist.id] = { open: w.open, close: effectiveClose }
      }
    }

    const durationOverrides = serviceIds.length && category ? await loadDurationOverrides(db, stylistIds) : {}
    const durationFor = (st: Stylist) =>
      serviceIds.length && category
        ? serviceIds.reduce(
            (sum, id) => sum + (durationForStylist(id, category, { id: st.id, name: st.name, durationOverrides: durationOverrides[st.id] }) ?? 0),
            0,
          ) || totalDuration
        : totalDuration
    const durByStylist: Record<string, number> = {}
    for (const st of activeStylists) durByStylist[st.id] = durationFor(st)
    const minDuration = Math.min(...Object.values(durByStylist))

    const slots: TimeSlot[] = []
    for (let start = branchWindow.open; start < branchWindow.close; start += 60) {
      if (start > LATEST_START) continue

      // Grey out slots that have passed or are before noon for same-day bookings
      if (nowMinutes >= 0 && (start <= nowMinutes || start < 12 * 60)) {
        slots.push({ time: minutesToTime(start), available: false, bookingsCount: 0, availableStylists: 0 })
        continue
      }

      const end = start + minDuration

      if (end > branchWindow.close) {
        // Service extends past closing — grey out (applies to 7pm with a very long service)
        slots.push({
          time: minutesToTime(start),
          available: false,
          bookingsCount: 0,
          availableStylists: 0,
        })
        continue
      }

      // Foot services share one piece of equipment per branch — if any foot booking
      // overlaps this slot, the slot is blocked for everyone regardless of stylist.
      if (category === 'foot') {
        const hasFootConflict = (existingBookings || []).some((booking) => {
          if ((booking as Booking & { category?: string }).category !== 'foot') return false
          const bStart = timeToMinutes(booking.start_time)
          const bEnd = timeToMinutes(booking.end_time)
          return bStart < end && bEnd > start
        })
        if (hasFootConflict) {
          slots.push({ time: minutesToTime(start), available: false, bookingsCount: 0, availableStylists: 0 })
          continue
        }
      }

      const availableStylistIds = activeStylists.flatMap((st) =>
        getAvailableStylistsForSlot({
          stylists: [st],
          stylistWindows,
          bookingsByStylist,
          start,
          end: start + durByStylist[st.id],
        }),
      )

      const freeDurations = availableStylistIds.map((id) => durByStylist[id])
      slots.push({
        time: minutesToTime(start),
        minDuration: freeDurations.length ? Math.min(...freeDurations) : undefined,
        maxDuration: freeDurations.length ? Math.max(...freeDurations) : undefined,
        available: availableStylistIds.length > 0,
        bookingsCount: (existingBookings || []).filter((booking) => {
          const bStart = timeToMinutes(booking.start_time)
          const bEnd = timeToMinutes(booking.end_time)
          return bStart < end && bEnd > start
        }).length,
        availableStylists: availableStylistIds.length,
        stylistIds: availableStylistIds,
      })
    }

    return jsonNoStore({ slots, source: 'database' })
  } catch (err) {
    console.error('Slots API error:', err)
    return jsonNoStore({ error: 'Failed to fetch availability' }, { status: 500 })
  }
}
