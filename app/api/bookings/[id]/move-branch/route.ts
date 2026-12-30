import { NextRequest, NextResponse } from 'next/server'
import { hasSupabaseConfig, createAdminClient } from '@/lib/supabase'
import { isAdminRequest } from '@/lib/adminAuth'
import { emitBookingEvent } from '@/lib/bookingEvents'
import { evaluateStylistsForSlot } from '@/lib/bookingAvailability'
import { buildCandidateBranchIds, lookupOaBranch, sendCustomerPush } from '@/lib/lineNotify'
import { formatSelectedServicesLine, generateChangeMessage } from '@/lib/bookingUtils'
import type { Booking } from '@/lib/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const db = createAdminClient()

// POST { to_branch_id, notify } — keep the same stylist, date and time but
// move the booking to the branch she is being transferred to. Used to clear a
// booking that blocks a scheduled transfer. The new branch is checked like any
// booking (hours, foot equipment, her other bookings) before anything changes.
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  if (!(await isAdminRequest(request))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasSupabaseConfig || !db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 500 })

  const body = (await request.json().catch(() => ({}))) as { to_branch_id?: string; notify?: boolean }
  const toBranchId = String(body.to_branch_id || '')
  if (!toBranchId) return NextResponse.json({ error: '請選擇分店' }, { status: 400 })

  const { data: row, error: loadError } = await db.from('bookings').select('*').eq('id', params.id).maybeSingle()
  if (loadError) return NextResponse.json({ error: loadError.message }, { status: 500 })
  const booking = row as Booking | null
  if (!booking) return NextResponse.json({ error: '找不到此預約' }, { status: 404 })
  if (booking.status !== 'confirmed') return NextResponse.json({ error: '只能移動「已確認」的預約' }, { status: 400 })
  if (!booking.stylist_id) return NextResponse.json({ error: '此預約沒有美甲師' }, { status: 400 })
  if (booking.branch_id === toBranchId) return NextResponse.json({ error: '預約已經在這間分店' }, { status: 400 })
  if (booking.category !== 'hand' && booking.category !== 'foot') {
    return NextResponse.json({ error: '此預約沒有記錄手部／足部，無法檢查新分店的時段' }, { status: 400 })
  }

  const startTime = booking.start_time.slice(0, 5)
  const evaluation = await evaluateStylistsForSlot(db, {
    branchId: toBranchId,
    date: booking.date,
    startTime,
    category: booking.category,
    services: booking.selected_services || [],
    stylistId: booking.stylist_id,
    excludeBookingId: booking.id,
    ignoreBranchMembership: true,
  })
  if (!evaluation.ok) return NextResponse.json({ error: evaluation.error }, { status: evaluation.status })
  const check = evaluation.checks[0]
  if (!check) return NextResponse.json({ error: '此美甲師已停用' }, { status: 409 })
  if (!check.ok) return NextResponse.json({ error: `新分店無法安排：${check.reason}` }, { status: 409 })

  const { data: updated, error } = await db
    .from('bookings')
    .update({
      branch_id: toBranchId,
      end_time: check.endTime,
      total_duration: check.total,
      selected_services: check.items,
    })
    .eq('id', booking.id)
    .eq('status', 'confirmed')
    .select()
    .maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!updated) return NextResponse.json({ error: '預約狀態已變更，請重新整理' }, { status: 409 })

  for (const branchId of [booking.branch_id, toBranchId]) {
    await emitBookingEvent(db, { bookingId: booking.id, branchId, action: 'updated' })
  }

  let lineNotificationSent = false
  if (body.notify && booking.line_id) {
    const message =
      `📍 美甲師調店通知 | 小尾巴美甲\n\n` +
      `${check.stylist.name} 將調到「${evaluation.branchName}」服務，您的預約已一併改到新分店，日期與時間不變。\n\n` +
      generateChangeMessage({
        branchName: evaluation.branchName,
        serviceLine: formatSelectedServicesLine(check.items),
        date: booking.date,
        startTime,
        endTime: check.endTime,
        stylistName: check.stylist.name,
      })
    const provenBranchId = await lookupOaBranch(db, booking.id)
    const result = await sendCustomerPush(booking.line_id, message, buildCandidateBranchIds(provenBranchId, booking.branch_id))
    lineNotificationSent = result.sent
    if (!result.sent) console.warn(`Move-branch LINE message FAILED for booking ${booking.id}: ${result.errors.join(' | ')}`)
  }

  return NextResponse.json({ ...updated, line_notification_sent: lineNotificationSent, branch_name: evaluation.branchName })
}
