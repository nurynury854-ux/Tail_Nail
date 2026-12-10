'use client'

import { useMemo } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameMonth,
  startOfMonth,
  startOfWeek,
} from 'date-fns'

export interface CalBooking {
  id: string
  branch_id?: string
  stylist_id?: string | null
  customer_name?: string | null
  phone?: string | null
  selected_services?: Array<{ service_id: string; service_name?: string }>
  category?: string | null
  date: string
  start_time: string
  end_time: string
  total_duration?: number | null
  note?: string | null
  status: string
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'] // Monday-first

function serviceLabel(b: CalBooking): string {
  const names = (b.selected_services || []).map((s) => s.service_name || s.service_id)
  return names[0] || '—'
}

/** 手部／足部. Null for legacy rows booked before the field was recorded. */
export function categoryLabel(category?: string | null): string | null {
  if (category === 'hand') return '手部'
  if (category === 'foot') return '足部'
  return null
}

/** One technician off for one whole day, drawn as a chip on that day's cell. */
export interface CalLeave {
  date: string
  stylist_id: string
  stylist_name: string
}

export default function AppointmentCalendar({
  month,
  bookings,
  onMonthChange,
  onSelect,
  branchName,
  stylistName,
  stylistNames,
  leaves,
}: {
  month: Date
  bookings: CalBooking[]
  onMonthChange: (m: Date) => void
  onSelect: (b: CalBooking) => void
  branchName?: string
  stylistName?: string
  /** Branch-wide view: stylist_id -> name. When set, each entry is labelled with its stylist. */
  stylistNames?: Record<string, string>
  /** Full-day leave to mark on the grid. Scoped by the caller to what's on screen. */
  leaves?: CalLeave[]
}) {
  const byDate = useMemo(() => {
    const map: Record<string, CalBooking[]> = {}
    for (const b of bookings) (map[b.date] ||= []).push(b)
    for (const k of Object.keys(map)) map[k].sort((a, b) => a.start_time.localeCompare(b.start_time))
    return map
  }, [bookings])

  const leavesByDate = useMemo(() => {
    const map: Record<string, CalLeave[]> = {}
    for (const l of leaves || []) (map[l.date] ||= []).push(l)
    for (const k of Object.keys(map)) map[k].sort((a, b) => a.stylist_name.localeCompare(b.stylist_name))
    return map
  }, [leaves])

  const weeks = useMemo(() => {
    const start = startOfWeek(startOfMonth(month), { weekStartsOn: 1 })
    const end = endOfWeek(endOfMonth(month), { weekStartsOn: 1 })
    const days = eachDayOfInterval({ start, end })
    const rows: Date[][] = []
    for (let i = 0; i < days.length; i += 7) rows.push(days.slice(i, i + 7))
    return rows
  }, [month])

  return (
    <div className="rounded-2xl border border-blush bg-white p-3 sm:p-4">
      {/* Header: month nav + whose calendar */}
      <div className="flex items-center justify-between mb-3">
        <button onClick={() => onMonthChange(addMonths(month, -1))} className="p-2 rounded-lg hover:bg-blush text-charcoal" aria-label="上個月">
          <ChevronLeft size={18} />
        </button>
        <div className="text-center">
          <p className="font-playfair text-lg text-charcoal">{format(month, 'yyyy 年 M 月')}</p>
          {(branchName || stylistName) && (
            <p className="text-xs text-warmgray">{[branchName, stylistName].filter(Boolean).join('・')}</p>
          )}
        </div>
        <button onClick={() => onMonthChange(addMonths(month, 1))} className="p-2 rounded-lg hover:bg-blush text-charcoal" aria-label="下個月">
          <ChevronRight size={18} />
        </button>
      </div>

      {/* Weekday header */}
      <div className="grid grid-cols-7 text-center text-xs text-warmgray mb-1">
        {WEEKDAYS.map((d) => (
          <div key={d} className="py-1">{d}</div>
        ))}
      </div>

      {/* Weeks */}
      <div className="grid grid-cols-7 gap-1">
        {weeks.flat().map((day) => {
          const dateStr = format(day, 'yyyy-MM-dd')
          const appts = byDate[dateStr] || []
          const dayLeaves = leavesByDate[dateStr] || []
          // Cancelled entries stay listed as a record, but the count is the
          // day's actual workload, so they are excluded from it.
          const activeCount = appts.reduce((n, b) => (b.status === 'cancelled' ? n : n + 1), 0)
          const inMonth = isSameMonth(day, month)
          return (
            <div
              key={dateStr}
              className={`min-h-[76px] rounded-lg border p-1 text-left align-top ${
                inMonth ? 'border-blush bg-white' : 'border-transparent bg-blush/20'
              }`}
            >
              {/* Day number + how many live appointments it has, so a missing entry is obvious. */}
              <div className="flex items-center justify-between mb-0.5">
                <span className={`text-xs ${inMonth ? 'text-charcoal' : 'text-warmgray/50'}`}>
                  {format(day, 'd')}
                </span>
                {activeCount > 0 && (
                  <span className="text-[10px] text-warmgray tabular-nums">{activeCount}</span>
                )}
              </div>
              {/* Who is off. Sits above the appointments because it explains a
                  thin day rather than being another thing happening on it. */}
              {dayLeaves.length > 0 && (
                <div className="space-y-0.5 mb-0.5">
                  {dayLeaves.map((l) => (
                    <span
                      key={`${l.date}:${l.stylist_id}`}
                      className="block rounded px-1 py-px text-[10px] leading-tight font-medium truncate bg-charcoal/10 text-charcoal"
                      title={`${l.stylist_name} 休假`}
                    >
                      休 {l.stylist_name}
                    </span>
                  ))}
                </div>
              )}
              {/* Render EVERY appointment — never hide any. A very busy day scrolls
                  inside its own cell instead of collapsing entries out of sight. */}
              <div className="space-y-0.5 max-h-40 overflow-y-auto">
                {appts.map((b) => {
                  const cancelled = b.status === 'cancelled'
                  return (
                    <button
                      key={b.id}
                      onClick={() => !cancelled && onSelect(b)}
                      disabled={cancelled}
                      title={cancelled ? '已取消，無法結帳' : undefined}
                      className={`w-full rounded px-1 py-0.5 text-left transition ${
                        cancelled ? 'bg-warmgray/10 opacity-70 cursor-not-allowed' : 'bg-rose/10 hover:bg-rose/20'
                      }`}
                    >
                      <span className={`block text-[10px] leading-tight font-semibold ${cancelled ? 'text-warmgray line-through' : 'text-rose-dark'}`}>
                        {b.start_time}{cancelled ? ' 已取消' : ''}
                      </span>
                      {/* Branch-wide view: show whose appointment this is. */}
                      {stylistNames && b.stylist_id && stylistNames[b.stylist_id] && (
                        <span className={`block text-[10px] leading-tight font-medium truncate ${cancelled ? 'text-warmgray line-through' : 'text-charcoal'}`}>
                          {stylistNames[b.stylist_id]}
                        </span>
                      )}
                      {/* 手部／足部 sits with the service name so it reads at a
                          glance without opening the appointment. */}
                      <span className={`block text-[10px] leading-tight truncate ${cancelled ? 'text-warmgray line-through' : 'text-charcoal'}`}>
                        {categoryLabel(b.category) && (
                          <span
                            className={`mr-1 rounded px-1 py-px font-semibold ${
                              cancelled
                                ? 'bg-warmgray/15 text-warmgray'
                                : b.category === 'foot'
                                  ? 'bg-charcoal/10 text-charcoal'
                                  : 'bg-rose/20 text-rose-dark'
                            }`}
                          >
                            {categoryLabel(b.category)}
                          </span>
                        )}
                        {serviceLabel(b)}
                      </span>
                      {b.customer_name && (
                        <span className="block text-[10px] leading-tight text-warmgray truncate">{b.customer_name}</span>
                      )}
                    </button>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>

      {bookings.length === 0 && (
        <p className="text-center text-sm text-warmgray mt-4">本月無預約</p>
      )}
    </div>
  )
}
