import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase'
import { applyDueTransfers } from '@/lib/stylistTransfers'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// GET /api/cron/stylist-transfers — carries out scheduled branch moves whose
// day has come. Runs at 00:05 Taiwan (16:05 UTC) via vercel.json. GET
// /api/stylists also applies due moves on read, so a missed run is harmless.
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret) return NextResponse.json({ error: 'CRON_SECRET not configured' }, { status: 503 })
  if (request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }
  const admin = createAdminClient()
  if (!admin) return NextResponse.json({ error: 'Supabase 未設定' }, { status: 500 })
  const applied = await applyDueTransfers(admin)
  return NextResponse.json({ applied })
}
