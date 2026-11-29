'use client'

import { useCallback, useEffect, useState } from 'react'
import { Loader2, RotateCcw, X } from 'lucide-react'
import toast from 'react-hot-toast'

type Row = {
  service_id: string
  service_name: string
  hand: number
  foot: number
  hand_default: number
  foot_default: number
}

type SaveResult = {
  updated: Array<{ date: string; start_time: string; end_time: string; old_end_time: string; customer_name: string }>
  conflicts: Array<{ date: string; times: string; customers: string }>
}

/**
 * Kenny sets how long one stylist takes for each service. Saving a cell also
 * re-times her upcoming bookings that include it (done server-side).
 */
export default function StylistDurationsModal({
  stylistId,
  stylistName,
  onClose,
  onChanged,
}: {
  stylistId: string
  stylistName: string
  onClose: () => void
  /** Bookings were re-timed — the caller's booking list is stale. */
  onChanged: () => void
}) {
  const [rows, setRows] = useState<Row[]>([])
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState('')
  const [lastResult, setLastResult] = useState<SaveResult | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch(`/api/stylists/${stylistId}/durations`, { cache: 'no-store' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error || '讀取操作時間失敗')
        return
      }
      setRows(data.rows || [])
      setDrafts({})
    } finally {
      setLoading(false)
    }
  }, [stylistId])

  useEffect(() => {
    load()
  }, [load])

  const save = async (row: Row, category: 'hand' | 'foot', minutes: number | null) => {
    const key = `${row.service_id}:${category}`
    setSaving(key)
    try {
      const res = await fetch(`/api/stylists/${stylistId}/durations`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ service_id: row.service_id, category, minutes }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error || '儲存失敗')
        return
      }
      const result = data as SaveResult
      setLastResult(result)
      toast.success(
        result.updated.length > 0
          ? `已更新，並重新計算 ${result.updated.length} 筆未來預約的時間`
          : '已更新（沒有需要調整的未來預約）',
      )
      if (result.updated.length > 0) onChanged()
      await load()
    } finally {
      setSaving('')
    }
  }

  const cell = (row: Row, category: 'hand' | 'foot') => {
    const key = `${row.service_id}:${category}`
    const current = row[category]
    const def = row[`${category}_default`]
    const draft = drafts[key] ?? String(current)
    const parsed = Number(draft)
    const dirty = draft !== String(current)
    const valid = Number.isInteger(parsed) && parsed >= 5 && parsed <= 600
    return (
      <td className="px-2 py-1.5">
        <div className="flex items-center gap-1">
          <input
            type="number"
            inputMode="numeric"
            min={5}
            max={600}
            step={5}
            value={draft}
            onChange={(e) => setDrafts((d) => ({ ...d, [key]: e.target.value }))}
            className={`w-16 rounded-lg border px-2 py-1 text-sm ${current !== def ? 'border-rose bg-rose/5' : 'border-blush'}`}
          />
          {dirty ? (
            <button
              onClick={() => save(row, category, parsed)}
              disabled={!valid || saving === key}
              className="text-xs px-2 py-1 rounded bg-rose text-white disabled:opacity-40"
            >
              {saving === key ? '…' : '存'}
            </button>
          ) : current !== def ? (
            <button
              onClick={() => save(row, category, null)}
              disabled={saving === key}
              title={`恢復預設 ${def} 分鐘`}
              className="text-warmgray hover:text-rose-dark"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          ) : null}
        </div>
      </td>
    )
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-charcoal/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative bg-white rounded-3xl shadow-medium w-full max-w-lg max-h-[90vh] overflow-y-auto p-6">
        <div className="flex items-center justify-between mb-2">
          <h2 className="font-playfair text-xl text-charcoal font-bold">{stylistName} 的操作時間</h2>
          <button onClick={onClose} className="p-2 hover:bg-blush rounded-full">
            <X className="w-5 h-5 text-warmgray" />
          </button>
        </div>
        <p className="text-xs text-warmgray mb-4">
          單位：分鐘。改完按「存」，系統會立即重新計算她未來預約的結束時間並更新行事曆。粉色框代表已和預設不同，按 ↺ 恢復預設。
        </p>

        {loading ? (
          <div className="flex items-center gap-2 text-sm text-warmgray py-6">
            <Loader2 className="w-4 h-4 animate-spin" /> 載入中...
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-warmgray text-left">
              <tr>
                <th className="px-2 py-1">項目</th>
                <th className="px-2 py-1">手部</th>
                <th className="px-2 py-1">足部</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.service_id} className="border-t border-blush/60">
                  <td className="px-2 py-1.5 text-charcoal">{row.service_name}</td>
                  {cell(row, 'hand')}
                  {cell(row, 'foot')}
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {lastResult && lastResult.updated.length > 0 && (
          <div className="mt-4 rounded-xl bg-cream p-3 text-xs text-charcoal space-y-1">
            <p className="font-semibold">已重新計算的預約：</p>
            {lastResult.updated.map((u) => (
              <p key={`${u.date}${u.start_time}${u.customer_name}`}>
                {u.date.slice(5)} {u.start_time.slice(0, 5)}　{u.customer_name}　結束 {u.old_end_time.slice(0, 5)} → {u.end_time}
              </p>
            ))}
          </div>
        )}
        {lastResult && lastResult.conflicts.length > 0 && (
          <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800 space-y-1">
            <p className="font-semibold">⚠️ 時間拉長後和她的下一位客人重疊，請到預約列表改派或聯絡客人：</p>
            {lastResult.conflicts.map((c) => (
              <p key={`${c.date}${c.times}`}>
                {c.date.slice(5)}　{c.times}　{c.customers}
              </p>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
