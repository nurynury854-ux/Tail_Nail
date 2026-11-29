'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { ChevronLeft, ChevronRight, Lock, Trash2 } from 'lucide-react'
import type { Branch, Stylist } from '@/lib/types'
import type { StylistLeave } from '@/lib/checkoutTypes'
import { useCheckoutSession } from '@/components/checkout/session'
import { taipeiToday } from '@/lib/dateTW'
import { useBookingEvents } from '@/lib/useBookingEvents'

export default function LeavePage() {
  const { session } = useCheckoutSession()
  const isOwner = session?.role === 'owner'

  const [branchId, setBranchId] = useState('')
  const [branches, setBranches] = useState<Branch[]>([])
  const [stylists, setStylists] = useState<Stylist[]>([])
  const [leaves, setLeaves] = useState<StylistLeave[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  const [stylistId, setStylistId] = useState('')
  // Several days can be picked at once; each becomes its own leave entry.
  const [dates, setDates] = useState<string[]>([])
  const [reason, setReason] = useState('')

  // Kenny picks a store; a manager never sees a branch control at all — theirs
  // comes from the session, and the API ignores any branch they send.
  useEffect(() => {
    if (isOwner) {
      fetch('/api/branches')
        .then((r) => (r.ok ? r.json() : []))
        .then((b: Branch[]) => {
          setBranches(b)
          if (b[0]) setBranchId((prev) => prev || b[0].id)
        })
        .catch(() => setBranches([]))
    } else if (session?.branchId) {
      setBranchId(session.branchId)
    }
  }, [isOwner, session])

  useEffect(() => {
    if (!branchId) return
    fetch(`/api/stylists?branch_id=${branchId}&active=true`)
      .then((r) => (r.ok ? r.json() : []))
      .then(setStylists)
      .catch(() => setStylists([]))
    setStylistId('')
  }, [branchId])

  const load = useCallback(async () => {
    if (!branchId) return
    setLoading(true)
    try {
      const res = await fetch(`/api/checkout/leave?branch_id=${branchId}`, { cache: 'no-store' })
      const data = await res.json()
      if (!res.ok) {
        toast.error(data.error || '讀取排休失敗')
        setLeaves([])
        return
      }
      setLeaves(data.leaves || [])
    } catch {
      toast.error('讀取排休失敗')
      setLeaves([])
    } finally {
      setLoading(false)
    }
  }, [branchId])

  useEffect(() => {
    load()
  }, [load])

  // Leave can also be set/removed from elsewhere (另一位店長, or Kenny via
  // /admin), so this list needs the same live-refresh the calendar has —
  // without it, a concurrent change here goes stale with no self-correction.
  const liveStatus = useBookingEvents(branchId || undefined, load)

  const add = async () => {
    if (!stylistId) {
      toast.error('請選擇美甲師')
      return
    }
    if (dates.length === 0) {
      toast.error('請至少選一天')
      return
    }
    setSaving(true)
    const failed: string[] = []
    const failedDates: string[] = []
    const booked: string[] = []
    let name = ''
    try {
      // One request per day, so each day gets the same checks, log entry and
      // "already booked" count as a single-day leave.
      for (const date of dates) {
        try {
          const res = await fetch('/api/checkout/leave', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ branch_id: branchId, stylist_id: stylistId, date, reason }),
          })
          const data = await res.json().catch(() => ({}))
          if (!res.ok) {
            failed.push(`${date.slice(5)}：${data.error || '排休失敗'}`)
            failedDates.push(date)
            continue
          }
          name = data.stylist_name
          if (data.booking_count > 0) booked.push(`${date.slice(5)}（${data.booking_count} 筆）`)
        } catch {
          failed.push(`${date.slice(5)}：連線失敗`)
          failedDates.push(date)
        }
      }
      const okCount = dates.length - failed.length
      if (okCount > 0) toast.success(`已為 ${name} 排休 ${okCount} 天`)
      // Leave never cancels an appointment — the manager has to call those
      // customers, so say it loudly rather than burying it in the list.
      if (booked.length > 0) {
        toast(`以下日期仍有已確認預約，請聯絡客人改期：${booked.join('、')}`, { icon: '⚠️', duration: 10000 })
      }
      if (failed.length > 0) toast.error(failed.join('\n'), { duration: 10000 })
      // Keep only the days that didn't go through, so they can be retried.
      setDates(failedDates)
      if (failed.length === 0) setReason('')
      load()
    } finally {
      setSaving(false)
    }
  }

  const remove = async (leave: StylistLeave) => {
    const res = await fetch(`/api/checkout/leave?id=${leave.id}`, { method: 'DELETE' })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      toast.error(data.error || '取消排休失敗')
      return
    }
    toast.success('已取消排休')
    load()
  }

  const grouped = useMemo(() => {
    const byDate = new Map<string, StylistLeave[]>()
    for (const leave of leaves) {
      const list = byDate.get(leave.date) || []
      list.push(leave)
      byDate.set(leave.date, list)
    }
    return Array.from(byDate.entries())
  }, [leaves])

  const inputCls = 'rounded-lg border border-blush px-3 py-2 text-sm'

  // Nav already hides this from technicians and the API rejects them; this just
  // avoids a failed fetch for anyone who types the URL.
  if (session && !isOwner && session.role !== 'manager') {
    return <p className="text-warmgray">此頁面僅限老闆與店長。</p>
  }

  return (
    <div className="space-y-5">
      <h1 className="font-playfair text-2xl text-charcoal">排休</h1>

      {isOwner && (
        <select value={branchId} onChange={(e) => setBranchId(e.target.value)} className={inputCls}>
          {branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      )}

      <p className="text-sm text-warmgray">
        {isOwner
          ? '老闆可檢視與調整所有分店的排休，包含店長設定的紀錄。'
          : '店長可為本店美甲師安排整天休假。排休後該美甲師當日不接受預約、不排值日生，也不會被「不指定」的隨機派單選到。所有異動都會記錄給老闆。'}
      </p>

      <div className="rounded-2xl border border-blush bg-white p-5 space-y-3">
        <h2 className="font-playfair text-lg text-charcoal">新增排休</h2>
        <div className="flex flex-wrap gap-2 items-center">
          <select value={stylistId} onChange={(e) => setStylistId(e.target.value)} className={inputCls}>
            <option value="">— 選擇美甲師 —</option>
            {stylists.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="原因（選填）"
            maxLength={100}
            className={`${inputCls} flex-1 min-w-[10rem]`}
          />
          <button
            onClick={add}
            disabled={!stylistId || dates.length === 0 || saving}
            className="bg-rose text-white px-4 py-2 rounded-lg text-sm hover:opacity-90 disabled:opacity-50"
          >
            {saving ? '儲存中…' : dates.length > 1 ? `排休 ${dates.length} 天` : '排休'}
          </button>
        </div>
        <MultiDatePicker selected={dates} onChange={setDates} />
        <p className="text-xs text-warmgray">點選日期可一次選多天，再點一次取消。整天休假。若當天已有預約，系統不會自動取消，需另行聯絡客人。</p>
      </div>

      <div className="rounded-2xl border border-blush bg-white p-5">
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-playfair text-lg text-charcoal">未來排休</h2>
          <span className="text-xs text-warmgray">
            {liveStatus === 'live' ? '● 即時更新中' : liveStatus === 'polling' ? '○ 自動更新（每5分鐘）' : ''}
          </span>
        </div>
        {loading ? (
          <p className="text-warmgray text-sm">載入中…</p>
        ) : grouped.length === 0 ? (
          <p className="text-warmgray text-sm">未來 60 天內尚無排休</p>
        ) : (
          <div className="space-y-4">
            {grouped.map(([day, entries]) => (
              <div key={day}>
                <p className="text-xs text-warmgray mb-1">{day}</p>
                <ul className="divide-y divide-blush/60">
                  {entries.map((leave) => (
                    <li key={leave.id} className="flex items-center gap-3 py-2 text-sm">
                      <span className="text-charcoal font-medium">{leave.stylist_name}</span>
                      {leave.reason && <span className="text-warmgray">{leave.reason}</span>}
                      {leave.booking_count > 0 && (
                        <span className="text-xs text-rose-dark bg-rose/10 rounded-full px-2 py-0.5">
                          當日尚有 {leave.booking_count} 筆預約
                        </span>
                      )}
                      <span className="ml-auto text-xs text-warmgray">
                        {leave.created_by_name
                          ? `${leave.created_by_name}（${leave.created_by_role === 'owner' ? '老闆' : '店長'}）`
                          : '老闆'}
                      </span>
                      {leave.locked ? (
                        <span
                          className="inline-flex items-center gap-1 text-xs text-warmgray"
                          title="此排休由老闆設定，店長無法修改"
                        >
                          <Lock size={13} /> 鎖定
                        </span>
                      ) : (
                        <button
                          onClick={() => remove(leave)}
                          className="inline-flex items-center gap-1 text-xs text-rose-dark hover:underline"
                        >
                          <Trash2 size={13} /> 取消
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

/** A month grid where each tap toggles a day; past days can't be picked. */
function MultiDatePicker({ selected, onChange }: { selected: string[]; onChange: (dates: string[]) => void }) {
  const today = taipeiToday()
  const [month, setMonth] = useState(today.slice(0, 7))

  const cells = useMemo(() => {
    const [y, m] = month.split('-').map(Number)
    const daysInMonth = new Date(y, m, 0).getDate()
    const lead = (new Date(y, m - 1, 1).getDay() + 6) % 7 // Monday-first
    const list: Array<string | null> = Array(lead).fill(null)
    for (let d = 1; d <= daysInMonth; d++) list.push(`${month}-${String(d).padStart(2, '0')}`)
    return list
  }, [month])

  const shift = (delta: number) => {
    const [y, m] = month.split('-').map(Number)
    const d = new Date(y, m - 1 + delta, 1)
    setMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`)
  }
  const toggle = (date: string) =>
    onChange(selected.includes(date) ? selected.filter((d) => d !== date) : [...selected, date].sort())

  return (
    <div className="max-w-sm space-y-2">
      <div className="flex items-center justify-between">
        <button onClick={() => shift(-1)} disabled={month <= today.slice(0, 7)} className="p-1.5 rounded-lg hover:bg-blush disabled:opacity-30" aria-label="上個月">
          <ChevronLeft size={16} />
        </button>
        <span className="text-sm text-charcoal">{month.replace('-', ' 年 ')} 月</span>
        <button onClick={() => shift(1)} className="p-1.5 rounded-lg hover:bg-blush" aria-label="下個月">
          <ChevronRight size={16} />
        </button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center text-xs">
        {['一', '二', '三', '四', '五', '六', '日'].map((d) => (
          <span key={d} className="text-warmgray py-1">{d}</span>
        ))}
        {cells.map((date, i) =>
          date ? (
            <button
              key={date}
              onClick={() => toggle(date)}
              disabled={date < today}
              className={`rounded-lg py-2 ${
                selected.includes(date) ? 'bg-rose text-white' : 'bg-white border border-blush text-charcoal hover:bg-blush'
              } disabled:opacity-30 disabled:hover:bg-white`}
            >
              {Number(date.slice(8))}
            </button>
          ) : (
            <span key={`pad-${i}`} />
          ),
        )}
      </div>
      {selected.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 text-xs">
          <span className="text-warmgray">已選 {selected.length} 天：</span>
          {selected.map((d) => (
            <span key={d} className="rounded-full bg-rose/10 text-rose-dark px-2 py-0.5">{d.slice(5)}</span>
          ))}
          <button onClick={() => onChange([])} className="text-warmgray hover:underline ml-1">清除</button>
        </div>
      )}
    </div>
  )
}
