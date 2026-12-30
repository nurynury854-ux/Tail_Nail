import { NextRequest, NextResponse } from 'next/server'
import { hasSupabaseConfig, createAdminClient } from '@/lib/supabase'
import { isAdminRequest } from '@/lib/adminAuth'
import { applyDueTransfers, loadPendingTransfers } from '@/lib/stylistTransfers'
import { taipeiToday } from '@/lib/dateTW'
import type { Booking } from '@/lib/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const db = createAdminClient()

// Kenny schedules a stylist's move to another branch from a given date.
//
// GET    ?to_branch_id=&effective_date=  → her pending move, and the bookings
//        that would block that move (confirmed, at her current branch, on or
//        after the date). Without params only the pending move is returned.
// POST   { to_branch_id, effective_date } → schedule it. Refused with 409 and
//        the blocking list while any such booking exists: each one has to be
//        decided first (move with her to the new branch, give to another
//        stylist here, or cancel).
// DELETE → cancel the pending move.

async function loadStylist(id: string) {
  const { data } = await db!.from('stylists').select('id, name, branch_id, is_active').eq('id', id).maybeSingle()
  return data as { id: string; name: string; branch_id: string; is_active: boolean } | null
}

async function blockingBookings(stylist: { id: string; branch_id: string }, toBranchId: string, effectiveDate: string) {
  const { data, error } = await db!
    .from('bookings')
    .select('*')
    .eq('stylist_id', stylist.id)
    .eq('status', 'confirmed')
    .neq('branch_id', toBranchId)
    .gte('date', effectiveDate)
    .order('date', { ascending: true })
    .order('start_time', { ascending: true })
  return { bookings: (data || []) as Booking[], error }
}

function validate(toBranchId: string, effectiveDate: string, stylist: { branch_id: string }): string | null {
  if (!toBranchId) return '請選擇要調去的分店'
  if (toBranchId === stylist.branch_id) return '她已經在這間分店'
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) return '請選擇生效日期'
  if (effectiveDate < taipeiToday()) return '生效日期不能是過去的日期'
  return null
}

export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  if (!(await isAdminRequest(request))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasSupabaseConfig || !db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 500 })

  const stylist = await loadStylist(params.id)
  if (!stylist) return NextResponse.json({ error: '找不到此美甲師' }, { status: 404 })
  const pending = (await loadPendingTransfers(db)).find((t) => t.stylist_id === stylist.id) || null

  const { searchParams } = new URL(request.url)
  const toBranchId = searchParams.get('to_branch_id') || ''
  const effectiveDate = searchParams.get('effective_date') || ''
  if (!toBranchId || !effectiveDate) return NextResponse.json({ pending, blocking: [] })

  const invalid = validate(toBranchId, effectiveDate, stylist)
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 })
  const { bookings, error } = await blockingBookings(stylist, toBranchId, effectiveDate)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ pending, blocking: bookings })
}

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  if (!(await isAdminRequest(request))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasSupabaseConfig || !db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 500 })

  const body = (await request.json().catch(() => ({}))) as { to_branch_id?: string; effective_date?: string }
  const toBranchId = String(body.to_branch_id || '')
  const effectiveDate = String(body.effective_date || '')

  const stylist = await loadStylist(params.id)
  if (!stylist) return NextResponse.json({ error: '找不到此美甲師' }, { status: 404 })
  if (!stylist.is_active) return NextResponse.json({ error: '請先啟用這位美甲師' }, { status: 400 })
  const invalid = validate(toBranchId, effectiveDate, stylist)
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 })

  const { data: branch } = await db.from('branches').select('id, name').eq('id', toBranchId).maybeSingle()
  if (!branch) return NextResponse.json({ error: '找不到要調去的分店' }, { status: 400 })

  // Never move her while customers are still booked with her here from that
  // day on — each one has to be decided by the owner first.
  const { bookings, error: blockError } = await blockingBookings(stylist, toBranchId, effectiveDate)
  if (blockError) return NextResponse.json({ error: blockError.message }, { status: 500 })
  if (bookings.length > 0) {
    return NextResponse.json(
      { error: `${stylist.name} 在 ${effectiveDate} 之後還有 ${bookings.length} 筆原分店的預約，請逐筆處理後再排定調店`, blocking: bookings },
      { status: 409 },
    )
  }

  // Replace any earlier pending move for her.
  await db.from('stylist_transfers').update({ status: 'cancelled' }).eq('stylist_id', stylist.id).eq('status', 'scheduled')
  const { data, error } = await db
    .from('stylist_transfers')
    .insert({ stylist_id: stylist.id, from_branch_id: stylist.branch_id, to_branch_id: toBranchId, effective_date: effectiveDate })
    .select()
    .single()
  if (error) {
    const missing = /stylist_transfers/.test(error.message)
    return NextResponse.json(
      { error: missing ? '資料表尚未建立，請先執行 supabase/stylist_transfers.sql' : error.message },
      { status: 500 },
    )
  }

  // Effective today → carry it out now.
  const applied = (await applyDueTransfers(db)) > 0
  return NextResponse.json({ success: true, transfer: data, applied, branch_name: branch.name })
}

export async function DELETE(request: NextRequest, { params }: { params: { id: string } }) {
  if (!(await isAdminRequest(request))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasSupabaseConfig || !db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 500 })

  // Bookings already moved to the new branch for her stay there; the admin is
  // told about them so they can be handled.
  const pending = (await loadPendingTransfers(db)).find((t) => t.stylist_id === params.id)
  if (!pending) return NextResponse.json({ error: '沒有待生效的調店' }, { status: 404 })

  const { data: stranded } = await db
    .from('bookings')
    .select('id, date, start_time, customer_name')
    .eq('stylist_id', params.id)
    .eq('status', 'confirmed')
    .eq('branch_id', pending.to_branch_id)
    .gte('date', taipeiToday())

  const { error } = await db.from('stylist_transfers').update({ status: 'cancelled' }).eq('id', pending.id).eq('status', 'scheduled')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ success: true, stranded: stranded || [] })
}
