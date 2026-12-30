'use client'

import { useCallback, useEffect, useState } from 'react'
import { Loader2, X } from 'lucide-react'
import toast from 'react-hot-toast'
import type { Booking, Branch } from '@/lib/types'
import ReassignBookingModal, { preferenceHint } from './ReassignBookingModal'

type Pending = { id: string; from_branch_id: string; to_branch_id: string; effective_date: string } | null

function todayTW(): string {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' })
}

/**
 * Kenny schedules "this stylist works at branch X from date D". Everything
 * tied to her (grade, leave, hours, per-service times, login) moves with her
 * on D. Her bookings at the current branch from D on must each be decided
 * first: move with her, give to another stylist here, or cancel.
 */
export default function TransferStylistModal({
  stylist,
  branches,
  onClose,
  onChanged,
}: {
  stylist: { id: string; name: string; branch_id: string }
  branches: Branch[]
  onClose: () => void
  /** Stylists or bookings changed — the caller's lists are stale. */
  onChanged: () => void
}) {
  const [pending, setPending] = useState<Pending>(null)
  const [toBranch, setToBranch] = useState('')
  const [date, setDate] = useState('')
  const [blocking, setBlocking] = useState<Booking[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [busyId, setBusyId] = useState('')
  const [notify, setNotify] = useState(true)
  const [reassignTarget, setReassignTarget] = useState<Booking | null>(null)

  const branchName = (id: string) => branches.find((b) => b.id === id)?.name || id
  const others = branches.filter((b) => b.id !== stylist.branch_id)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const qs = toBranch && date ? `?to_branch_id=${toBranch}&effective_date=${date}` : ''
      const res = await fetch(`/api/stylists/${stylist.id}/transfer${qs}`, { cache: 'no-store' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error || '讀取失敗')
        setBlocking(null)
        return
      }
      setPending(data.pending || null)
      setBlocking(toBranch && date ? data.blocking || [] : null)
    } finally {
      setLoading(false)
    }
  }, [stylist.id, toBranch, date])

  useEffect(() => {
    load()
  }, [load])

  const schedule = async () => {
    setSaving(true)
    try {
      const res = await fetch(`/api/stylists/${stylist.id}/transfer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to_branch_id: toBranch, effective_date: date }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.status === 409) {
        setBlocking(data.blocking || [])
        toast.error(data.error)
        return
      }
      if (!res.ok) {
        toast.error(data.error || '排定失敗')
        return
      }
      toast.success(
        data.applied
          ? `${stylist.name} 已調到 ${data.branch_name}`
          : `已排定：${stylist.name} 從 ${date} 起調到 ${data.branch_name}`,
      )
      onChanged()
      onClose()
    } finally {
      setSaving(false)
    }
  }

  const cancelPending = async () => {
    if (!confirm('確定取消這次調店？')) return
    const res = await fetch(`/api/stylists/${stylist.id}/transfer`, { method: 'DELETE' })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      toast.error(data.error || '取消失敗')
      return
    }
    const stranded = (data.stranded || []) as Array<{ date: string; start_time: string; customer_name: string }>
    if (stranded.length > 0) {
      toast(
        `已取消調店。注意：已有 ${stranded.length} 筆預約先轉到新分店，請到預約列表處理：` +
          stranded.map((b) => `${b.date.slice(5)} ${b.start_time.slice(0, 5)} ${b.customer_name}`).join('、'),
        { icon: '⚠️', duration: 10000 },
      )
    } else {
      toast.success('已取消調店')
    }
    onChanged()
    await load()
  }

  const moveWithHer = async (b: Booking) => {
    setBusyId(b.id)
    try {
      const res = await fetch(`/api/bookings/${b.id}/move-branch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to_branch_id: toBranch, notify }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error || '轉店失敗')
        return
      }
      if (notify && b.line_id && !data.line_notification_sent) {
        toast('已轉到新分店，但 LINE 通知未送達，請自行聯繫客人', { icon: '⚠️' })
      } else {
        toast.success(notify && data.line_notification_sent ? '已轉到新分店，並已通知客人' : '已轉到新分店')
      }
      onChanged()
      await load()
    } finally {
      setBusyId('')
    }
  }

  const cancelBooking = async (b: Booking) => {
    if (!confirm(`確定取消 ${b.customer_name} ${b.date} ${b.start_time.slice(0, 5)} 的預約？`)) return
    setBusyId(b.id)
    try {
      const res = await fetch(`/api/bookings/${b.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'cancelled' }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error || '取消失敗')
        return
      }
      toast(data.line_notification_sent ? '預約已取消，並已通知客人' : '預約已取消，但 LINE 通知未送達，請自行聯繫客人', {
        icon: data.line_notification_sent ? '✅' : '⚠️',
      })
      onChanged()
      await load()
    } finally {
      setBusyId('')
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-charcoal/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative bg-white rounded-3xl shadow-medium w-full max-w-lg max-h-[90vh] overflow-y-auto p-6">
        <div className="flex items-center justify-between mb-2">
          <h2 className="font-playfair text-xl text-charcoal font-bold">{stylist.name} 調店</h2>
          <button onClick={onClose} className="p-2 hover:bg-blush rounded-full">
            <X className="w-5 h-5 text-warmgray" />
          </button>
        </div>
        <p className="text-xs text-warmgray mb-4">
          目前在「{branchName(stylist.branch_id)}」。到生效日當天，她的等級、休假、上班時間、各項目操作時間和登入帳號會一起轉到新分店；以前的報表、K單、獎金不會變動。
        </p>

        {pending && (
          <div className="mb-4 rounded-xl bg-cream p-3 text-sm flex items-center justify-between gap-3">
            <span>
              已排定：<b>{pending.effective_date}</b> 起調到「{branchName(pending.to_branch_id)}」
            </span>
            <button onClick={cancelPending} className="shrink-0 text-xs px-3 py-1.5 rounded-lg border border-rose text-rose-dark">
              取消調店
            </button>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3 mb-4">
          <label className="text-sm">
            <span className="block text-warmgray mb-1">調去分店</span>
            <select value={toBranch} onChange={(e) => setToBranch(e.target.value)} className="w-full rounded-lg border border-blush px-3 py-2">
              <option value="">請選擇</option>
              {others.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            <span className="block text-warmgray mb-1">生效日期</span>
            <input type="date" min={todayTW()} value={date} onChange={(e) => setDate(e.target.value)} className="w-full rounded-lg border border-blush px-3 py-2" />
          </label>
        </div>

        {loading && (
          <div className="flex items-center gap-2 text-sm text-warmgray py-2">
            <Loader2 className="w-4 h-4 animate-spin" /> 檢查中...
          </div>
        )}

        {!loading && blocking && blocking.length > 0 && (
          <div className="mb-4">
            <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3 mb-3">
              她在 {date} 之後還有 <b>{blocking.length}</b> 筆「{branchName(stylist.branch_id)}」的預約。請每一筆選擇：跟著她轉到「{branchName(toBranch)}」、改派給原分店其他美甲師，或取消。全部處理完才能排定調店。
            </p>
            <label className="flex items-center gap-2 text-xs text-charcoal mb-2">
              <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
              轉到新分店時用 LINE 通知客人
            </label>
            <div className="space-y-2">
              {blocking.map((b) => {
                const hint = preferenceHint(b)
                return (
                  <div key={b.id} className="rounded-xl border border-blush px-4 py-3 text-sm">
                    <p className="font-semibold text-charcoal">
                      {b.date} {b.start_time.slice(0, 5)}–{b.end_time.slice(0, 5)}
                    </p>
                    <p className="text-warmgray">
                      {b.customer_name}
                      {b.phone ? `　${b.phone}` : ''}
                    </p>
                    <p className={`text-xs mt-0.5 ${hint.askFirst ? 'text-amber-700' : 'text-green-700'}`}>{hint.text}</p>
                    <div className="flex flex-wrap gap-2 mt-2">
                      <button
                        disabled={busyId === b.id}
                        onClick={() => moveWithHer(b)}
                        className="text-xs px-3 py-1.5 rounded-lg bg-rose text-white disabled:opacity-40"
                      >
                        跟著轉到{branchName(toBranch)}
                      </button>
                      <button
                        disabled={busyId === b.id}
                        onClick={() => setReassignTarget(b)}
                        className="text-xs px-3 py-1.5 rounded-lg bg-amber-500 text-white disabled:opacity-40"
                      >
                        改派原分店美甲師
                      </button>
                      <button
                        disabled={busyId === b.id}
                        onClick={() => cancelBooking(b)}
                        className="text-xs px-3 py-1.5 rounded-lg border border-red-300 text-red-600 disabled:opacity-40"
                      >
                        取消預約
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {!loading && blocking && blocking.length === 0 && (
          <p className="text-sm text-green-700 mb-4">她在 {date} 之後沒有原分店的預約，可以直接排定。</p>
        )}

        <button
          onClick={schedule}
          disabled={!toBranch || !date || saving || loading || (blocking?.length ?? 0) > 0}
          className="w-full bg-rose text-white py-2.5 rounded-lg font-semibold disabled:opacity-40"
        >
          {saving ? '排定中...' : pending ? '改成這個調店安排' : '排定調店'}
        </button>
      </div>

      {reassignTarget && (
        <ReassignBookingModal
          booking={reassignTarget}
          currentStylistName={stylist.name}
          needsReassign={false}
          onClose={() => setReassignTarget(null)}
          onDone={() => {
            setReassignTarget(null)
            onChanged()
            load()
          }}
        />
      )}
    </div>
  )
}
