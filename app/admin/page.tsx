'use client'

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useBookingEvents } from '@/lib/useBookingEvents'
import {
  Search,
  Plus,
  X,
  RefreshCw,
  Loader2,
  ChevronDown,
  CheckCircle,
  XCircle,
  Clock,
  Calendar,
  Sparkles,
  Phone,
  MessageCircle,
  Building2,
  Scissors,
  Settings,
  Trash2,
  AlertTriangle,
} from 'lucide-react'
import toast from 'react-hot-toast'
import { Booking, BRANCHES, SERVICES, Branch, Service, Stylist, StylistGrade, StylistWeight } from '@/lib/types'
import { formatPrice, formatDuration, calculateEndTime } from '@/lib/bookingUtils'
import { taipeiToday } from '@/lib/dateTW'
import ReassignBookingModal, { preferenceHint } from '@/components/admin/ReassignBookingModal'
import StylistDurationsModal from '@/components/admin/StylistDurationsModal'
import TransferStylistModal from '@/components/admin/TransferStylistModal'

type FilterState = {
  branch_id: string
  date: string
  status: string
  search: string
}

type ManualBooking = {
  branch_id: string
  service_id: string
  stylist_id: string
  // 手部／足部 — required; the booking API rejects an unspecified 部位.
  category: '' | 'hand' | 'foot'
  date: string
  start_time: string
  customer_name: string
  line_id: string
  phone: string
}

type BranchForm = {
  name: string
  address: string
  staff_count: string
  phone: string
}

type StylistForm = {
  branch_id: string
  name: string
  bio: string
}

type WeeklyForm = {
  dayKey: 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday' | 'sunday'
  dayOfWeek: number
  startTime: string
  endTime: string
  isWorking: boolean
}

type OverrideForm = {
  pendingDate: string
  dates: string[]
  startTime: string
  endTime: string
  isOffOrClosed: boolean
  reason: string
}

type SchedulePayload = {
  branchHours: Record<string, string | null> | null
  stylistWeekly: Array<{
    id: string
    day_of_week: number
    start_time?: string | null
    end_time?: string | null
    is_working: boolean
  }>
  branchOverrides: Array<{
    id: string
    branch_id: string
    date: string
    open_time?: string | null
    close_time?: string | null
    is_closed: boolean
    reason?: string | null
  }>
  stylistOverrides: Array<{
    id: string
    stylist_id: string
    date: string
    start_time?: string | null
    end_time?: string | null
    is_off: boolean
    reason?: string | null
  }>
}

const DAY_OPTIONS = [
  { key: 'sunday', label: '週日', value: 0 },
  { key: 'monday', label: '週一', value: 1 },
  { key: 'tuesday', label: '週二', value: 2 },
  { key: 'wednesday', label: '週三', value: 3 },
  { key: 'thursday', label: '週四', value: 4 },
  { key: 'friday', label: '週五', value: 5 },
  { key: 'saturday', label: '週六', value: 6 },
] as const

// Quick-jump nav sections for the admin page top bar
const ADMIN_SECTIONS = [
  { id: 'admin-stats', label: '月份統計' },
  { id: 'admin-branches', label: '分店管理' },
  { id: 'admin-stylists', label: '設計師管理' },
  { id: 'admin-schedule', label: '排班' },
  { id: 'admin-grades', label: '設計師等級設定' },
  { id: 'admin-weights', label: '不指定派單權重' },
  { id: 'admin-overrides', label: '近期覆蓋設定' },
  { id: 'admin-bookings', label: '預約記錄' },
] as const

const STATUS_LABEL: Record<string, string> = {
  confirmed: '已確認',
  completed: '已完成',
  cancelled: '已取消',
}

const statusBadge = (status: string) => {
  const map: Record<string, string> = {
    confirmed: 'bg-green-100 text-green-700 border-green-200',
    cancelled: 'bg-red-100 text-red-700 border-red-200',
    completed: 'bg-gray-100 text-gray-600 border-gray-200',
  }
  return map[status] || 'bg-blush text-rose border-rose-light'
}

export default function AdminPage() {
  const [bookings, setBookings] = useState<Booking[]>([])
  const [loading, setLoading] = useState(true)
  const [filters, setFilters] = useState<FilterState>({ branch_id: '', date: '', status: '', search: '' })
  const [statsMonth, setStatsMonth] = useState(() => {
    const nowTW = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Taipei' }))
    return `${nowTW.getFullYear()}-${String(nowTW.getMonth() + 1).padStart(2, '0')}`
  })
  const [statsBranch, setStatsBranch] = useState('') // '' = all branches
  const [showAddModal, setShowAddModal] = useState(false)
  const [reassignTarget, setReassignTarget] = useState<Booking | null>(null)
  const [onlyNeedsReassign, setOnlyNeedsReassign] = useState(false)
  // A stylist can't be stopped/removed while customers are still booked with
  // her: this lists them so each can be moved to someone with the time.
  const [durationsFor, setDurationsFor] = useState<Stylist | null>(null)
  const [transferFor, setTransferFor] = useState<Stylist | null>(null)
  const [removalBlock, setRemovalBlock] = useState<{ stylist: Stylist; bookings: Booking[] } | null>(null)
  const [addForm, setAddForm] = useState<ManualBooking>({
    branch_id: '',
    service_id: '',
    stylist_id: '',
    category: '',
    date: '',
    start_time: '',
    customer_name: '',
    line_id: '',
    phone: '',
  })
  const [addLoading, setAddLoading] = useState(false)

  const [branches, setBranches] = useState<Branch[]>(BRANCHES)
  const [services, setServices] = useState<Service[]>(SERVICES)
  const [stylists, setStylists] = useState<Stylist[]>([])

  const [branchForm, setBranchForm] = useState<BranchForm>({ name: '', address: '', staff_count: '2', phone: '' })
  const [stylistForm, setStylistForm] = useState<StylistForm>({ branch_id: '', name: '', bio: '' })

  const [scheduleTarget, setScheduleTarget] = useState<'branch' | 'stylist'>('branch')
  const [scheduleBranchId, setScheduleBranchId] = useState('')
  const [scheduleStylistId, setScheduleStylistId] = useState('')
  const [weeklyForm, setWeeklyForm] = useState<WeeklyForm>({
    dayKey: 'monday',
    dayOfWeek: 1,
    startTime: '11:00',
    endTime: '21:00',
    isWorking: true,
  })
  const [overrideForm, setOverrideForm] = useState<OverrideForm>({
    pendingDate: '',
    dates: [],
    startTime: '11:00',
    endTime: '21:00',
    isOffOrClosed: false,
    reason: '',
  })
  const [scheduleData, setScheduleData] = useState<SchedulePayload>({
    branchHours: null,
    stylistWeekly: [],
    branchOverrides: [],
    stylistOverrides: [],
  })
  const [allOverrides, setAllOverrides] = useState<{
    branchOverrides: SchedulePayload['branchOverrides']
    stylistOverrides: SchedulePayload['stylistOverrides']
  }>({ branchOverrides: [], stylistOverrides: [] })
  const [savingGrade, setSavingGrade] = useState<string | null>(null)
  const [savingWeight, setSavingWeight] = useState<string | null>(null)

  const fetchMasterData = useCallback(async () => {
    try {
      const [branchRes, serviceRes, stylistRes] = await Promise.all([
        fetch('/api/branches'),
        fetch('/api/services'),
        fetch('/api/stylists?active=false'),
      ])

      if (branchRes.ok) {
        const branchData = (await branchRes.json()) as Branch[]
        if (Array.isArray(branchData) && branchData.length > 0) {
          setBranches(branchData)
        }
      }

      if (serviceRes.ok) {
        const serviceData = (await serviceRes.json()) as Service[]
        if (Array.isArray(serviceData) && serviceData.length > 0) {
          setServices(serviceData)
        }
      }

      if (stylistRes.ok) {
        const stylistData = (await stylistRes.json()) as Stylist[]
        setStylists(Array.isArray(stylistData) ? stylistData : [])
      }
    } catch {
      toast.error('載入管理資料失敗')
    }
  }, [])

  const fetchAllOverrides = useCallback(async () => {
    try {
      const res = await fetch('/api/schedules')
      if (!res.ok) return
      const data = (await res.json()) as SchedulePayload
      setAllOverrides({ branchOverrides: data.branchOverrides, stylistOverrides: data.stylistOverrides })
    } catch { /* non-fatal */ }
  }, [])

  // Every filter change fires its own request, and a phone's native date picker
  // fires one per spinner stop — so responses can arrive out of order and an
  // older date's rows can land last and overwrite the filter the admin actually
  // chose. Each run claims a sequence number; only the newest run may touch
  // state, and the previous run's in-flight GET is aborted.
  const bookingsRequestId = useRef(0)
  const bookingsAbort = useRef<AbortController | null>(null)

  // `silent` is for unattended refreshes (realtime push, tab focus, poll): the
  // table stays on screen and is swapped for the new rows in place, instead of
  // flashing the loading spinner every time someone books.
  const fetchBookings = useCallback(async ({ silent = false } = {}) => {
    bookingsAbort.current?.abort()
    const controller = new AbortController()
    bookingsAbort.current = controller
    const requestId = ++bookingsRequestId.current
    const isStale = () => bookingsRequestId.current !== requestId

    if (!silent) setLoading(true)
    try {
      const params = new URLSearchParams()
      if (filters.branch_id) params.set('branch_id', filters.branch_id)
      if (filters.date) params.set('date', filters.date)
      if (filters.status) params.set('status', filters.status)
      const query = params.toString()
      const get = () => fetch(`/api/bookings?${query}`, { cache: 'no-store', signal: controller.signal })

      const res = await get()
      if (isStale()) return
      if (!res.ok) {
        // Never leave the previous filter's rows on screen — that reads as a
        // successful filter showing some other date's bookings.
        setBookings([])
        toast.error(res.status === 401 ? '管理員登入已過期，請重新登入' : '載入預約失敗')
        return
      }

      const data = await res.json()
      if (isStale()) return
      const bookingList: Booking[] = Array.isArray(data) ? data : []
      const now = new Date()
      const pastConfirmed = bookingList.filter((b) => {
        if (b.status !== 'confirmed') return false
        return new Date(`${b.date}T${b.end_time}`) < now
      })
      if (pastConfirmed.length === 0) {
        setBookings(bookingList)
        return
      }

      await Promise.all(
        pastConfirmed.map((b) =>
          fetch(`/api/bookings/${b.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'completed' }),
          })
        )
      )
      if (isStale()) return
      const res2 = await get()
      if (isStale()) return
      if (res2.ok) {
        const data2 = await res2.json()
        if (isStale()) return
        setBookings(Array.isArray(data2) ? data2 : [])
      } else {
        // The status updates went through; show the pre-update list rather than
        // wiping the table.
        setBookings(bookingList)
      }
    } catch {
      if (isStale()) return
      setBookings([])
      toast.error('載入預約失敗')
    } finally {
      if (!isStale()) setLoading(false)
    }
  }, [filters.branch_id, filters.date, filters.status])

  const fetchSchedules = useCallback(async () => {
    try {
      const params = new URLSearchParams()
      if (scheduleTarget === 'branch' && scheduleBranchId) params.set('branch_id', scheduleBranchId)
      if (scheduleTarget === 'stylist' && scheduleStylistId) params.set('stylist_id', scheduleStylistId)

      const res = await fetch(`/api/schedules?${params.toString()}`)
      if (!res.ok) return
      const data = (await res.json()) as SchedulePayload
      setScheduleData(data)
    } catch {
      toast.error('載入排班失敗')
    }
  }, [scheduleTarget, scheduleBranchId, scheduleStylistId])

  useEffect(() => {
    fetchMasterData()
    fetchAllOverrides()
  }, [fetchMasterData, fetchAllOverrides])

  useEffect(() => {
    fetchBookings()
  }, [fetchBookings])

  // Live updates: a new customer booking, a cancellation from the checkout
  // calendar, etc. lands here without pressing 刷新. See useBookingEvents.
  // A store manager scheduling 排休 from the checkout side changes this panel's
  // 休假 list too, and it rides the same booking_events channel — so pull the
  // schedule back as well, under the same condition the effect below uses.
  const refreshBookingsSilently = useCallback(() => {
    fetchBookings({ silent: true })
    if ((scheduleTarget === 'branch' && scheduleBranchId) || (scheduleTarget === 'stylist' && scheduleStylistId)) {
      fetchSchedules()
    }
  }, [fetchBookings, fetchSchedules, scheduleTarget, scheduleBranchId, scheduleStylistId])
  useBookingEvents(filters.branch_id || null, refreshBookingsSilently)

  useEffect(() => {
    if ((scheduleTarget === 'branch' && scheduleBranchId) || (scheduleTarget === 'stylist' && scheduleStylistId)) {
      fetchSchedules()
    }
  }, [scheduleTarget, scheduleBranchId, scheduleStylistId, fetchSchedules])

  // Pre-populate weekly form from DB when stylist or day changes
  useEffect(() => {
    if (scheduleTarget !== 'stylist' || !scheduleStylistId) return
    const existing = scheduleData.stylistWeekly.find((r) => r.day_of_week === weeklyForm.dayOfWeek)
    if (existing) {
      setWeeklyForm((f) => ({
        ...f,
        startTime: existing.start_time || '11:00',
        endTime: existing.end_time || '21:00',
        isWorking: existing.is_working,
      }))
    } else {
      setWeeklyForm((f) => ({ ...f, startTime: '11:00', endTime: '21:00', isWorking: true }))
    }
  }, [scheduleTarget, scheduleStylistId, scheduleData.stylistWeekly, weeklyForm.dayOfWeek])

  // Pre-populate weekly form from DB when branch or day changes
  useEffect(() => {
    if (scheduleTarget !== 'branch' || !scheduleBranchId || !scheduleData.branchHours) return
    const open = scheduleData.branchHours[`${weeklyForm.dayKey}_open`]
    const close = scheduleData.branchHours[`${weeklyForm.dayKey}_close`]
    setWeeklyForm((f) => ({
      ...f,
      startTime: open || '11:00',
      endTime: close || '21:00',
      isWorking: open !== null && open !== undefined,
    }))
  }, [scheduleTarget, scheduleBranchId, scheduleData.branchHours, weeklyForm.dayKey])

  const handleCancel = async (id: string) => {
    if (!confirm('確定取消此預約？')) return
    try {
      const res = await fetch(`/api/bookings/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'cancelled' }),
      })
      if (res.ok) {
        // The status change and the customer's LINE notice can succeed
        // independently — don't let one imply the other.
        const data = await res.json().catch(() => ({}))
        if (data.line_notification_sent) {
          toast.success('預約已取消，並已通知客人')
        } else {
          toast('預約已取消，但 LINE 通知未送達，請自行聯繫客人', { icon: '⚠️' })
        }
        fetchBookings()
      }
    } catch {
      toast.error('取消預約失敗')
    }
  }

  const handleComplete = async (id: string) => {
    try {
      const res = await fetch(`/api/bookings/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'completed' }),
      })
      if (res.ok) {
        toast.success('已標記為完成')
        fetchBookings()
      }
    } catch {
      toast.error('更新預約失敗')
    }
  }

  const handleAddBooking = async () => {
    const { branch_id, service_id, category, date, start_time, customer_name, line_id } = addForm
    if (!branch_id || !service_id || !category || !date || !start_time || !customer_name || !line_id) {
      toast.error('請填寫必填的預約欄位')
      return
    }

    const service = services.find((s) => s.id === service_id)
    if (!service) {
      toast.error('所選服務無效')
      return
    }

    setAddLoading(true)
    try {
      const end_time = calculateEndTime(start_time, service.duration_minutes || 120)
      const res = await fetch('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...addForm,
          stylist_id: addForm.stylist_id || null,
          end_time,
          status: 'confirmed',
        }),
      })

      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: '新增預約失敗' }))
        toast.error(err.error || '新增預約失敗')
        return
      }

      toast.success('預約新增成功')
      setShowAddModal(false)
      setAddForm({
        branch_id: '',
        service_id: '',
        stylist_id: '',
        category: '',
        date: '',
        start_time: '',
        customer_name: '',
        line_id: '',
        phone: '',
      })
      fetchBookings()
    } catch {
      toast.error('新增預約時發生錯誤')
    } finally {
      setAddLoading(false)
    }
  }

  const handleAddBranch = async () => {
    if (!branchForm.name.trim() || !branchForm.address.trim()) {
      toast.error('分店名稱與地址為必填')
      return
    }

    const res = await fetch('/api/branches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: branchForm.name,
        address: branchForm.address,
        staff_count: Number(branchForm.staff_count || 2),
        phone: branchForm.phone,
      }),
    })

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: '新增分店失敗' }))
      toast.error(err.error || '新增分店失敗')
      return
    }

    toast.success('分店已新增')
    setBranchForm({ name: '', address: '', staff_count: '2', phone: '' })
    fetchMasterData()
  }

  // The line under each branch name on the booking page (stored as `address`,
  // which nothing else reads) — Kenny writes whatever he wants there.
  const [editingBranchText, setEditingBranchText] = useState<{ id: string; text: string } | null>(null)
  const handleSaveBranchText = async () => {
    if (!editingBranchText) return
    const res = await fetch(`/api/branches/${editingBranchText.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: editingBranchText.text }),
    })
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: '儲存失敗' }))
      toast.error(err.error || '儲存失敗')
      return
    }
    toast.success('預約頁文字已更新')
    setEditingBranchText(null)
    fetchMasterData()
  }

  const handleDeleteBranch = async (id: string) => {
    if (!confirm('確定刪除此分店？將同時移除相關排班與設計師。')) return

    const res = await fetch(`/api/branches/${id}`, { method: 'DELETE' })
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: '刪除分店失敗' }))
      toast.error(err.error || '刪除分店失敗')
      return
    }

    toast.success('分店已刪除')
    fetchMasterData()
    fetchBookings()
  }

  const handleAddStylist = async (force = false) => {
    if (!stylistForm.branch_id || !stylistForm.name.trim()) {
      toast.error('請選擇分店並輸入設計師姓名')
      return
    }

    const res = await fetch('/api/stylists', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        branch_id: stylistForm.branch_id,
        name: stylistForm.name,
        bio: stylistForm.bio,
        force,
      }),
    })

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: '新增設計師失敗' }))
      // Duplicate-name guard: this is almost always someone transferring
      // branches, which must go through 帳號管理 instead — see the API route
      // for why adding a second row silently breaks her own calendar.
      if (res.status === 409 && err.existing) {
        if (confirm(`${err.error}\n\n如果確定是不同的人，按「確定」強制新增。`)) {
          await handleAddStylist(true)
        }
        return
      }
      toast.error(err.error || '新增設計師失敗')
      return
    }

    toast.success('設計師已新增')
    setStylistForm({ branch_id: '', name: '', bio: '' })
    fetchMasterData()
  }

  const handleToggleStylist = async (stylist: Stylist) => {
    const res = await fetch(`/api/stylists/${stylist.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active: !stylist.is_active }),
    })

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: '更新設計師狀態失敗' }))
      if (res.status === 409 && Array.isArray(err.upcoming)) {
        toast.error(err.error)
        setRemovalBlock({ stylist, bookings: err.upcoming })
        return
      }
      toast.error(err.error || '更新設計師狀態失敗')
      return
    }

    toast.success(stylist.is_active ? '設計師已停用' : '設計師已啟用')
    fetchMasterData()
  }

  // Load what removing a stylist touches. If customers are still booked with
  // her, open the reassign list and report that removal must wait.
  const loadImpactOrBlock = async (stylist: Stylist) => {
    const res = await fetch(`/api/stylists/${stylist.id}`, { cache: 'no-store' })
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: '讀取設計師資料失敗' }))
      toast.error(err.error || '讀取設計師資料失敗')
      return null
    }
    const impact = (await res.json()) as {
      bookingCount: number
      accounts: Array<{ username: string; is_active: boolean }>
      upcoming: Booking[]
    }
    if (impact.upcoming.length > 0) {
      toast.error(`${stylist.name} 還有 ${impact.upcoming.length} 筆已預約的客人，請先改派`)
      setRemovalBlock({ stylist, bookings: impact.upcoming })
      return null
    }
    return impact
  }

  // Erase a stylist's name entirely. Only possible once no customer is booked
  // with her; her past bookings then need a holder (the database won't orphan
  // them), and her logins are deleted with her.
  const handlePermanentDeleteStylist = async (stylist: Stylist) => {
    const impact = await loadImpactOrBlock(stylist)
    if (!impact) return

    let reassignQuery = ''
    let holderName = ''
    if (impact.bookingCount > 0) {
      const others = stylists.filter((s) => s.id !== stylist.id && s.is_active)
      const list = others
        .map((s, i) => `${i + 1}. ${s.name}（${branches.find((b) => b.id === s.branch_id)?.name || '未知分店'}）`)
        .join('\n')
      const pick = prompt(
        `永久刪除「${stylist.name}」：她的名字、登入帳號會從系統消失，無法復原。\n` +
          `她的 ${impact.bookingCount} 筆過去預約紀錄會改掛到你選的美甲師名下。\n\n請輸入接手者的編號：\n${list}`,
      )
      if (!pick) return
      const target = others[Number(pick) - 1]
      if (!target) {
        toast.error('編號不正確')
        return
      }
      holderName = target.name
      reassignQuery = `&reassign_to=${target.id}`
    }
    if (!confirm(`再次確認：永久刪除「${stylist.name}」${holderName ? `，過去預約紀錄改掛「${holderName}」` : ''}？無法復原。`)) return

    const res = await fetch(`/api/stylists/${stylist.id}?permanent=true${reassignQuery}`, { method: 'DELETE' })
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: '刪除設計師失敗' }))
      if (res.status === 409 && Array.isArray(err.upcoming)) setRemovalBlock({ stylist, bookings: err.upcoming })
      toast.error(err.error || '刪除設計師失敗')
      return
    }
    toast.success(`${stylist.name} 已永久刪除`)
    fetchMasterData()
  }

  const handleDeleteStylist = async (stylist: Stylist) => {
    // Show the admin everything removal touches before it happens: her logins
    // go off with her, and upcoming customers still need someone to take them.
    const impactRes = await fetch(`/api/stylists/${stylist.id}`)
    if (!impactRes.ok) {
      const err = await impactRes.json().catch(() => ({ error: '讀取設計師資料失敗' }))
      toast.error(err.error || '讀取設計師資料失敗')
      return
    }
    const impact = (await impactRes.json()) as {
      bookingCount: number
      accounts: Array<{ username: string; is_active: boolean }>
      upcoming: Booking[]
    }
    // Customers still booked with her must be moved first — no way past this.
    if (impact.upcoming.length > 0) {
      toast.error(`${stylist.name} 還有 ${impact.upcoming.length} 筆已預約的客人，請先改派`)
      setRemovalBlock({ stylist, bookings: impact.upcoming })
      return
    }

    const hasHistory = impact.bookingCount > 0 || impact.accounts.length > 0
    const lines = [`確定讓「${stylist.name}」離職／刪除？`, '']
    if (hasHistory) {
      lines.push(`• 設計師改為停用：客人不能再預約她，${impact.bookingCount} 筆歷史預約保留她的名字`)
      const activeLogins = impact.accounts.filter((a) => a.is_active).map((a) => a.username)
      if (activeLogins.length > 0) lines.push(`• 一併停用登入帳號：${activeLogins.join('、')}`)
    } else {
      lines.push('• 沒有任何預約或帳號，將直接刪除')
    }
    if (!confirm(lines.join('\n'))) return

    const res = await fetch(`/api/stylists/${stylist.id}`, { method: 'DELETE' })
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: '刪除設計師失敗' }))
      if (res.status === 409 && Array.isArray(err.upcoming)) setRemovalBlock({ stylist, bookings: err.upcoming })
      toast.error(err.error || '刪除設計師失敗')
      return
    }

    const result = await res.json().catch(() => ({}))
    toast.success(result.deactivated ? `${stylist.name} 已停用，紀錄保留` : '設計師已移除')
    fetchMasterData()
  }

  const handleSetGrade = async (stylistId: string, grade: StylistGrade | null) => {
    setSavingGrade(stylistId)
    try {
      const res = await fetch(`/api/stylists/${stylistId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grade }),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: '更新等級失敗' }))
        toast.error(err.error || '更新等級失敗')
        return
      }
      setStylists((prev) => prev.map((s) => (s.id === stylistId ? { ...s, grade } : s)))
      toast.success('等級已更新')
    } catch {
      toast.error('更新等級失敗')
    } finally {
      setSavingGrade(null)
    }
  }

  const handleSetWeight = async (stylistId: string, selection_weight: StylistWeight | null) => {
    setSavingWeight(stylistId)
    try {
      const res = await fetch(`/api/stylists/${stylistId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selection_weight }),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: '更新權重失敗' }))
        toast.error(err.error || '更新權重失敗')
        return
      }
      setStylists((prev) => prev.map((s) => (s.id === stylistId ? { ...s, selection_weight } : s)))
      toast.success('指派權重已更新')
    } catch {
      toast.error('更新權重失敗')
    } finally {
      setSavingWeight(null)
    }
  }

  const handleSaveWeekly = async () => {
    if (scheduleTarget === 'branch') {
      if (!scheduleBranchId) {
        toast.error('請先選擇分店')
        return
      }

      const res = await fetch('/api/schedules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'branch_weekly',
          branch_id: scheduleBranchId,
          day_key: weeklyForm.dayKey,
          open_time: weeklyForm.isWorking ? weeklyForm.startTime : null,
          close_time: weeklyForm.isWorking ? weeklyForm.endTime : null,
        }),
      })

      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: '更新分店時段失敗' }))
        toast.error(err.error || '更新分店時段失敗')
        return
      }

      toast.success('分店每週時段已更新')
      fetchSchedules()
      return
    }

    if (!scheduleStylistId) {
      toast.error('請先選擇設計師')
      return
    }

    const res = await fetch('/api/schedules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'stylist_weekly',
        stylist_id: scheduleStylistId,
        day_of_week: weeklyForm.dayOfWeek,
        start_time: weeklyForm.isWorking ? weeklyForm.startTime : null,
        end_time: weeklyForm.isWorking ? weeklyForm.endTime : null,
        is_working: weeklyForm.isWorking,
      }),
    })

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: '更新設計師每週時段失敗' }))
      toast.error(err.error || '更新設計師每週時段失敗')
      return
    }

    toast.success('設計師每週時段已更新')
    fetchSchedules()
  }

  const handleAddOverride = async () => {
    // Include a date still sitting in the picker that wasn't added to the list yet
    const dates = Array.from(
      new Set([...overrideForm.dates, ...(overrideForm.pendingDate ? [overrideForm.pendingDate] : [])])
    ).sort()

    if (dates.length === 0) {
      toast.error('請選擇日期')
      return
    }

    if (scheduleTarget === 'branch') {
      if (!scheduleBranchId) {
        toast.error('請先選擇分店')
        return
      }
    } else if (!scheduleStylistId) {
      toast.error('請先選擇設計師')
      return
    }

    const buildBody = (date: string) =>
      scheduleTarget === 'branch'
        ? {
            type: 'branch_override',
            branch_id: scheduleBranchId,
            date,
            open_time: overrideForm.isOffOrClosed ? null : overrideForm.startTime,
            close_time: overrideForm.isOffOrClosed ? null : overrideForm.endTime,
            is_closed: overrideForm.isOffOrClosed,
            reason: overrideForm.reason,
          }
        : {
            type: 'stylist_override',
            stylist_id: scheduleStylistId,
            date,
            start_time: overrideForm.isOffOrClosed ? null : overrideForm.startTime,
            end_time: overrideForm.isOffOrClosed ? null : overrideForm.endTime,
            is_off: overrideForm.isOffOrClosed,
            reason: overrideForm.reason,
          }

    const results = await Promise.all(
      dates.map((date) =>
        fetch('/api/schedules', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(buildBody(date)),
        })
          .then((res) => ({ date, ok: res.ok }))
          .catch(() => ({ date, ok: false }))
      )
    )

    const failed = results.filter((r) => !r.ok).map((r) => r.date)
    const label = scheduleTarget === 'branch' ? '分店' : '設計師'

    if (failed.length === 0) {
      toast.success(`${label}特定日設定已儲存（${dates.length} 天）`)
    } else if (failed.length === dates.length) {
      toast.error(`${label}特定日設定儲存失敗`)
    } else {
      toast.error(`部分日期儲存失敗：${failed.join('、')}`)
    }

    if (failed.length < dates.length) {
      setOverrideForm({ pendingDate: '', dates: [], startTime: '11:00', endTime: '21:00', isOffOrClosed: false, reason: '' })
      fetchSchedules()
      fetchAllOverrides()
    }
  }

  const handleDeleteOverride = async (type: 'branch_override' | 'stylist_override', id: string) => {
    const res = await fetch(`/api/schedules?type=${type}&id=${id}`, { method: 'DELETE' })
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: '刪除覆蓋設定失敗' }))
      toast.error(err.error || '刪除覆蓋設定失敗')
      return
    }

    toast.success('覆蓋設定已刪除')
    fetchSchedules()
    fetchAllOverrides()
  }

  // An upcoming booking whose stylist has left (deactivated, or lost entirely
  // before stylist deletion was fixed) has nobody to serve the customer.
  const todayTW = taipeiToday()
  const needsReassign = (b: Booking) => {
    if (b.status !== 'confirmed' || b.date < todayTW || stylists.length === 0) return false
    const stylist = stylists.find((s) => s.id === b.stylist_id)
    return !stylist || !stylist.is_active
  }
  const needsReassignCount = bookings.filter(needsReassign).length

  const filteredBookings = bookings.filter((b) => {
    if (onlyNeedsReassign && !needsReassign(b)) return false
    if (!filters.search) return true
    const q = filters.search.toLowerCase()
    return (
      b.customer_name?.toLowerCase().includes(q) ||
      b.line_id?.toLowerCase().includes(q) ||
      b.phone?.toLowerCase().includes(q)
    )
  })

  // Monthly stats — filtered by appointment date (YYYY-MM) for the selected month
  const sortedStatsBranches = useMemo(
    () =>
      [...branches].sort((a, b) => {
        const na = Number(a.id)
        const nb = Number(b.id)
        if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb
        return String(a.id).localeCompare(String(b.id))
      }),
    [branches]
  )

  const monthlyBookings = bookings.filter(
    (b) => (b.date || '').startsWith(statsMonth) && (!statsBranch || b.branch_id === statsBranch)
  )
  const stats = {
    total: monthlyBookings.length,
    completed: monthlyBookings.filter((b) => b.status === 'completed').length,
    cancelled: monthlyBookings.filter((b) => b.status === 'cancelled').length,
  }

  const stylistsBySelectedBranch = useMemo(
    () => stylists.filter((s) => s.branch_id === addForm.branch_id && s.is_active),
    [stylists, addForm.branch_id]
  )

  const scheduleStylists = useMemo(
    () => (scheduleBranchId ? stylists.filter((s) => s.branch_id === scheduleBranchId) : stylists),
    [stylists, scheduleBranchId]
  )

  return (
    <div className="min-h-screen pt-16">
      <div className="bg-charcoal py-10 px-4">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <Sparkles className="w-5 h-5 text-rose-light" />
              <span className="text-rose-light text-sm font-semibold uppercase tracking-widest">管理員登入</span>
            </div>
            <h1 className="font-playfair text-3xl md:text-4xl text-white font-bold">管理員後台</h1>
            <p className="text-white/50 text-sm mt-1">預約・分店・設計師・排班</p>
          </div>
          <div className="flex gap-3">
            <button
              onClick={() => {
                fetchBookings()
                fetchMasterData()
                fetchSchedules()
                fetchAllOverrides()
              }}
              className="flex items-center gap-2 bg-white/10 hover:bg-white/20 text-white px-4 py-2.5 rounded-xl text-sm transition-colors"
            >
              <RefreshCw className="w-4 h-4" /> 刷新
            </button>
            <button
              onClick={() => setShowAddModal(true)}
              className="flex items-center gap-2 bg-rose text-white px-4 py-2.5 rounded-xl text-sm font-semibold hover:bg-rose-dark transition-colors shadow-soft"
            >
              <Plus className="w-4 h-4" /> 新增預約
            </button>
          </div>
        </div>
      </div>

      <div className="sticky top-16 z-30 bg-cream/95 backdrop-blur border-b border-blush shadow-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <nav className="flex gap-2 overflow-x-auto py-3">
            {ADMIN_SECTIONS.map((s) => (
              <button
                key={s.id}
                onClick={() => document.getElementById(s.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                className="whitespace-nowrap px-3 py-1.5 rounded-full border border-blush text-sm text-charcoal hover:bg-blush/40 transition-colors"
              >
                {s.label}
              </button>
            ))}
          </nav>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
        <div id="admin-stats" className="space-y-4 scroll-mt-32">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <h2 className="font-playfair text-xl text-charcoal font-bold flex items-center gap-2">
              <Calendar className="w-5 h-5 text-rose" /> 月份統計
            </h2>
            <div className="flex items-center gap-2 flex-wrap">
              <select
                value={statsBranch}
                onChange={(e) => setStatsBranch(e.target.value)}
                className="px-3 py-2 rounded-lg border border-blush text-sm bg-white"
              >
                <option value="">全部分店</option>
                {sortedStatsBranches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name}
                  </option>
                ))}
              </select>
              <input
                type="month"
                value={statsMonth}
                onChange={(e) => setStatsMonth(e.target.value)}
                className="px-3 py-2 rounded-lg border border-blush text-sm"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {[
              { label: '總計', value: stats.total, icon: Calendar, color: 'text-charcoal', bg: 'bg-white' },
              { label: '已完成', value: stats.completed, icon: CheckCircle, color: 'text-blue-600', bg: 'bg-blue-50' },
              { label: '已取消', value: stats.cancelled, icon: XCircle, color: 'text-red-500', bg: 'bg-red-50' },
            ].map((stat) => (
              <div key={stat.label} className={`${stat.bg} rounded-2xl p-5 shadow-card`}>
                <div className="flex items-center gap-3">
                  <stat.icon className={`w-5 h-5 ${stat.color}`} />
                  <span className="text-warmgray text-sm">{stat.label}</span>
                </div>
                <p className={`font-playfair text-3xl font-bold mt-2 ${stat.color}`}>{stat.value}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="grid lg:grid-cols-3 gap-6">
          <div id="admin-branches" className="bg-white rounded-2xl shadow-card p-5 lg:col-span-1 scroll-mt-32">
            <h2 className="font-playfair text-xl text-charcoal font-bold mb-4 flex items-center gap-2">
              <Building2 className="w-5 h-5 text-rose" /> 分店管理
            </h2>

            <div className="space-y-2 mb-4 max-h-56 overflow-auto pr-1">
              {branches.map((b) => (
                <div key={b.id} className="border border-blush rounded-xl p-3 flex items-start justify-between gap-2">
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-sm text-charcoal">{b.name}</p>
                    {editingBranchText?.id === b.id ? (
                      <div className="mt-1 space-y-1">
                        <textarea
                          value={editingBranchText.text}
                          onChange={(e) => setEditingBranchText({ id: b.id, text: e.target.value })}
                          rows={2}
                          maxLength={200}
                          className="w-full rounded-lg border border-blush px-2 py-1 text-xs"
                          placeholder="預約頁分店名稱下方顯示的文字"
                        />
                        <div className="flex gap-2">
                          <button onClick={handleSaveBranchText} className="text-xs px-2 py-1 rounded bg-rose text-white">儲存</button>
                          <button onClick={() => setEditingBranchText(null)} className="text-xs px-2 py-1 rounded bg-blush text-charcoal">取消</button>
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-warmgray">{b.address || '（預約頁不顯示文字）'}</p>
                    )}
                  </div>
                  <div className="flex gap-2 shrink-0">
                    {editingBranchText?.id !== b.id && (
                      <button
                        onClick={() => setEditingBranchText({ id: b.id, text: b.address || '' })}
                        title="編輯預約頁顯示文字"
                        className="text-xs px-2 py-1 rounded bg-blush text-charcoal"
                      >
                        編輯文字
                      </button>
                    )}
                    <button onClick={() => handleDeleteBranch(b.id)} className="text-red-500 hover:text-red-700">
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="space-y-2">
              <input
                placeholder="分店名稱"
                value={branchForm.name}
                onChange={(e) => setBranchForm((f) => ({ ...f, name: e.target.value }))}
                className="w-full px-3 py-2 rounded-lg border border-blush text-sm"
              />
              <input
                placeholder="地址"
                value={branchForm.address}
                onChange={(e) => setBranchForm((f) => ({ ...f, address: e.target.value }))}
                className="w-full px-3 py-2 rounded-lg border border-blush text-sm"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  placeholder="員工數"
                  value={branchForm.staff_count}
                  onChange={(e) => setBranchForm((f) => ({ ...f, staff_count: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg border border-blush text-sm"
                />
                <input
                  placeholder="電話"
                  value={branchForm.phone}
                  onChange={(e) => setBranchForm((f) => ({ ...f, phone: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg border border-blush text-sm"
                />
              </div>
              <button onClick={handleAddBranch} className="w-full bg-charcoal text-white py-2 rounded-lg text-sm font-semibold">
                新增分店
              </button>
            </div>
          </div>

          <div id="admin-stylists" className="bg-white rounded-2xl shadow-card p-5 lg:col-span-1 scroll-mt-32">
            <h2 className="font-playfair text-xl text-charcoal font-bold mb-4 flex items-center gap-2">
              <Scissors className="w-5 h-5 text-rose" /> 設計師管理
            </h2>

            <div className="space-y-2 mb-4 max-h-56 overflow-auto pr-1">
              {stylists.map((s) => {
                const branch = branches.find((b) => b.id === s.branch_id)
                return (
                  <div key={s.id} className="border border-blush rounded-xl p-3 flex items-start justify-between gap-2">
                    <div>
                      <p className="font-semibold text-sm text-charcoal">{s.name}</p>
                      <p className="text-xs text-warmgray">{branch?.name || '未知分店'}</p>
                      <p className={`text-[11px] mt-0.5 ${s.is_active ? 'text-green-600' : 'text-gray-500'}`}>
                        {s.is_active ? '上班中' : '停用'}
                      </p>
                      {s.is_active && !s.grade && (
                        <p className="text-[11px] mt-0.5 text-red-500">未設定等級，客人無法預約她</p>
                      )}
                      {s.pending_transfer && (
                        <p className="text-[11px] mt-0.5 text-amber-700">
                          {s.pending_transfer.effective_date} 起調到{branches.find((b) => b.id === s.pending_transfer!.to_branch_id)?.name || '其他分店'}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap justify-end gap-2">
                      <button onClick={() => setDurationsFor(s)} className="text-xs px-2 py-1 rounded bg-blush text-charcoal">
                        操作時間
                      </button>
                      {s.is_active && (
                        <button onClick={() => setTransferFor(s)} className="text-xs px-2 py-1 rounded bg-blush text-charcoal">
                          調店
                        </button>
                      )}
                      <button onClick={() => handleToggleStylist(s)} className="text-xs px-2 py-1 rounded bg-blush text-charcoal">
                        {s.is_active ? '停用' : '啟用'}
                      </button>
                      <button onClick={() => handleDeleteStylist(s)} title="離職／刪除" className="text-red-500 hover:text-red-700">
                        <Trash2 className="w-4 h-4" />
                      </button>
                      {!s.is_active && (
                        <button
                          onClick={() => handlePermanentDeleteStylist(s)}
                          title="永久刪除（名字從系統消失）"
                          className="text-xs px-2 py-1 rounded bg-red-500 text-white"
                        >
                          永久刪除
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>

            <div className="space-y-2">
              <select
                value={stylistForm.branch_id}
                onChange={(e) => setStylistForm((f) => ({ ...f, branch_id: e.target.value }))}
                className="w-full px-3 py-2 rounded-lg border border-blush text-sm"
              >
                <option value="">選擇分店...</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
              <input
                placeholder="設計師姓名"
                value={stylistForm.name}
                onChange={(e) => setStylistForm((f) => ({ ...f, name: e.target.value }))}
                className="w-full px-3 py-2 rounded-lg border border-blush text-sm"
              />
              <input
                placeholder="簡介（選填）"
                value={stylistForm.bio}
                onChange={(e) => setStylistForm((f) => ({ ...f, bio: e.target.value }))}
                className="w-full px-3 py-2 rounded-lg border border-blush text-sm"
              />
              <button onClick={() => handleAddStylist()} className="w-full bg-charcoal text-white py-2 rounded-lg text-sm font-semibold">
                新增設計師
              </button>
            </div>
          </div>

          <div id="admin-schedule" className="bg-white rounded-2xl shadow-card p-5 lg:col-span-1 scroll-mt-32">
            <h2 className="font-playfair text-xl text-charcoal font-bold mb-4 flex items-center gap-2">
              <Settings className="w-5 h-5 text-rose" /> 排班
            </h2>

            <div className="grid grid-cols-2 gap-2 mb-3">
              <button
                onClick={() => setScheduleTarget('branch')}
                className={`py-2 rounded-lg text-sm font-semibold ${scheduleTarget === 'branch' ? 'bg-rose text-white' : 'bg-blush text-charcoal'}`}
              >
                分店
              </button>
              <button
                onClick={() => setScheduleTarget('stylist')}
                className={`py-2 rounded-lg text-sm font-semibold ${scheduleTarget === 'stylist' ? 'bg-rose text-white' : 'bg-blush text-charcoal'}`}
              >
                設計師
              </button>
            </div>

            <div className="space-y-2 mb-4">
              <select
                value={scheduleBranchId}
                onChange={(e) => {
                  setScheduleBranchId(e.target.value)
                  if (!scheduleStylistId) setScheduleStylistId('')
                }}
                className="w-full px-3 py-2 rounded-lg border border-blush text-sm"
              >
                <option value="">選擇分店...</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>

              {scheduleTarget === 'stylist' && (
                <select
                  value={scheduleStylistId}
                  onChange={(e) => setScheduleStylistId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-blush text-sm"
                >
                  <option value="">選擇設計師...</option>
                  {scheduleStylists.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              )}
            </div>

            <div className="space-y-2 border border-blush rounded-xl p-3 mb-3">
              <p className="text-xs font-semibold text-charcoal uppercase tracking-wide">每週時段</p>
              <select
                value={weeklyForm.dayOfWeek}
                onChange={(e) => {
                  const dayOfWeek = Number(e.target.value)
                  const selected = DAY_OPTIONS.find((day) => day.value === dayOfWeek)
                  setWeeklyForm((f) => ({
                    ...f,
                    dayOfWeek,
                    dayKey: (selected?.key || 'monday') as WeeklyForm['dayKey'],
                  }))
                }}
                className="w-full px-3 py-2 rounded-lg border border-blush text-sm"
              >
                {DAY_OPTIONS.map((day) => (
                  <option key={day.value} value={day.value}>{day.label}</option>
                ))}
              </select>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="time"
                  value={weeklyForm.startTime}
                  onChange={(e) => setWeeklyForm((f) => ({ ...f, startTime: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg border border-blush text-sm"
                />
                <input
                  type="time"
                  value={weeklyForm.endTime}
                  onChange={(e) => setWeeklyForm((f) => ({ ...f, endTime: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg border border-blush text-sm"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-charcoal">
                <input
                  type="checkbox"
                  checked={weeklyForm.isWorking}
                  onChange={(e) => setWeeklyForm((f) => ({ ...f, isWorking: e.target.checked }))}
                />
                此日有上班
              </label>
              <button onClick={handleSaveWeekly} className="w-full bg-charcoal text-white py-2 rounded-lg text-sm font-semibold">
                保存
              </button>
            </div>

            <div className="space-y-2 border border-blush rounded-xl p-3">
              <p className="text-xs font-semibold text-charcoal uppercase tracking-wide">特定日覆蓋</p>
              <div className="flex gap-2">
                <input
                  type="date"
                  value={overrideForm.pendingDate}
                  onChange={(e) => setOverrideForm((f) => ({ ...f, pendingDate: e.target.value }))}
                  className="flex-1 px-3 py-2 rounded-lg border border-blush text-sm"
                />
                <button
                  type="button"
                  onClick={() =>
                    setOverrideForm((f) => {
                      if (!f.pendingDate || f.dates.includes(f.pendingDate)) return { ...f, pendingDate: '' }
                      return { ...f, dates: [...f.dates, f.pendingDate].sort(), pendingDate: '' }
                    })
                  }
                  className="px-4 py-2 rounded-lg border border-charcoal text-charcoal text-sm font-semibold whitespace-nowrap"
                >
                  新增
                </button>
              </div>
              {overrideForm.dates.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {overrideForm.dates.map((d) => (
                    <span
                      key={d}
                      className="inline-flex items-center gap-1 bg-blush/40 text-charcoal text-xs px-2 py-1 rounded-full"
                    >
                      {d}
                      <button
                        type="button"
                        onClick={() => setOverrideForm((f) => ({ ...f, dates: f.dates.filter((x) => x !== d) }))}
                        className="text-warmgray hover:text-rose font-bold leading-none"
                        aria-label={`移除 ${d}`}
                      >
                        ✕
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div className={`grid grid-cols-2 gap-2 transition-opacity ${overrideForm.isOffOrClosed ? 'opacity-40 pointer-events-none' : ''}`}>
                <input
                  type="time"
                  value={overrideForm.startTime}
                  onChange={(e) => setOverrideForm((f) => ({ ...f, startTime: e.target.value }))}
                  disabled={overrideForm.isOffOrClosed}
                  className="w-full px-3 py-2 rounded-lg border border-blush text-sm"
                />
                <input
                  type="time"
                  value={overrideForm.endTime}
                  onChange={(e) => setOverrideForm((f) => ({ ...f, endTime: e.target.value }))}
                  disabled={overrideForm.isOffOrClosed}
                  className="w-full px-3 py-2 rounded-lg border border-blush text-sm"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-charcoal">
                <input
                  type="checkbox"
                  checked={overrideForm.isOffOrClosed}
                  onChange={(e) => setOverrideForm((f) => ({ ...f, isOffOrClosed: e.target.checked }))}
                />
                {scheduleTarget === 'branch' ? '全天公休' : '設計師全天休假'}
              </label>
              <input
                placeholder="原因（選填）"
                value={overrideForm.reason}
                onChange={(e) => setOverrideForm((f) => ({ ...f, reason: e.target.value }))}
                className="w-full px-3 py-2 rounded-lg border border-blush text-sm"
              />
              <button onClick={handleAddOverride} className="w-full bg-charcoal text-white py-2 rounded-lg text-sm font-semibold">
                保存
              </button>
            </div>
          </div>
        </div>

        {/* ── Grade Assignment Section ── */}
        <div id="admin-grades" className="bg-white rounded-2xl shadow-card p-5 scroll-mt-32">
          <h3 className="font-playfair text-xl text-charcoal font-bold mb-1 flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-rose" /> 設計師等級設定
          </h3>
          <p className="text-xs text-warmgray mb-4">為每位設計師指定等級，系統將依此篩選可接單的設計師。</p>

          {/* Unassigned stylists */}
          {stylists.filter((s) => !s.grade).length > 0 && (
            <div className="mb-5">
              <p className="text-xs font-semibold text-warmgray uppercase tracking-wide mb-2">未設定等級</p>
              <div className="flex flex-wrap gap-2">
                {stylists.filter((s) => !s.grade).map((s) => {
                  const branch = branches.find((b) => b.id === s.branch_id)
                  return (
                    <div key={s.id} className="border border-blush rounded-xl p-2.5 flex items-center gap-2 bg-cream">
                      <div>
                        <p className="text-sm font-semibold text-charcoal">{s.name}</p>
                        <p className="text-[11px] text-warmgray">{branch?.name || ''}</p>
                      </div>
                      <select
                        disabled={savingGrade === s.id}
                        value=""
                        onChange={(e) => handleSetGrade(s.id, e.target.value as StylistGrade)}
                        className="text-xs border border-blush rounded-lg px-1.5 py-1 bg-white text-charcoal"
                      >
                        <option value="" disabled>指定等級</option>
                        <option value="grade2">二級</option>
                        <option value="grade1">一級</option>
                        <option value="special">特級</option>
                      </select>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* Grade columns */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {(
              [
                {
                  key: 'grade2',
                  label: '二級美甲師',
                  desc: '足部：單色、卸甲、保養',
                  color: 'border-blue-200 bg-blue-50',
                },
                {
                  key: 'grade1',
                  label: '一級美甲師',
                  desc: '手足：單色、貓眼、卸甲、加厚、保養、補甲',
                  color: 'border-rose-light bg-blush',
                },
                {
                  key: 'special',
                  label: '特級美甲師',
                  desc: '所有手足服務',
                  color: 'border-amber-200 bg-amber-50',
                },
              ] as { key: StylistGrade; label: string; desc: string; color: string }[]
            ).map((col) => {
              const colStylists = stylists.filter((s) => s.grade === col.key)
              return (
                <div key={col.key} className={`border-2 ${col.color} rounded-2xl p-3`}>
                  <p className="text-sm font-bold text-charcoal mb-0.5">{col.label}</p>
                  <p className="text-[11px] text-warmgray mb-3">{col.desc}</p>
                  {colStylists.length === 0 ? (
                    <p className="text-xs text-warmgray italic">尚無設計師</p>
                  ) : (
                    <div className="space-y-2">
                      {colStylists.map((s) => {
                        const branch = branches.find((b) => b.id === s.branch_id)
                        return (
                          <div key={s.id} className="bg-white border border-blush rounded-xl p-2.5 flex items-center justify-between gap-2">
                            <div>
                              <p className="text-sm font-semibold text-charcoal">{s.name}</p>
                              <p className="text-[11px] text-warmgray">{branch?.name || ''}</p>
                            </div>
                            <select
                              disabled={savingGrade === s.id}
                              value={s.grade ?? ''}
                              onChange={(e) => {
                                const val = e.target.value
                                handleSetGrade(s.id, val === '' ? null : (val as StylistGrade))
                              }}
                              className="text-xs border border-blush rounded-lg px-1.5 py-1 bg-white text-charcoal"
                            >
                              <option value="">未設定</option>
                              <option value="grade2">二級</option>
                              <option value="grade1">一級</option>
                              <option value="special">特級</option>
                            </select>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>

        {/* ── Assignment Weight Section ── */}
        <div id="admin-weights" className="bg-white rounded-2xl shadow-card p-5 scroll-mt-32">
          <h3 className="font-playfair text-xl text-charcoal font-bold mb-1 flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-rose" /> 不指定派單權重
          </h3>
          <p className="text-xs text-warmgray mb-4">
            當客人選「不指定」設計師時，系統會在可預約的設計師中隨機派單，並依當日忙碌程度自動平衡。
            可在此微調個別設計師被派到的機率：「高」較容易、「低」較不容易，預設為一般。空檔／休假者不受影響。
          </p>

          {stylists.length === 0 ? (
            <p className="text-xs text-warmgray italic">尚無設計師</p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
              {stylists.map((s) => {
                const branch = branches.find((b) => b.id === s.branch_id)
                return (
                  <div
                    key={s.id}
                    className={`border rounded-xl p-2.5 flex items-center justify-between gap-2 ${
                      s.is_active ? 'border-blush bg-white' : 'border-gray-200 bg-gray-50 opacity-70'
                    }`}
                  >
                    <div>
                      <p className="text-sm font-semibold text-charcoal">
                        {s.name}
                        {!s.is_active && <span className="text-[11px] text-warmgray ml-1">（停用）</span>}
                      </p>
                      <p className="text-[11px] text-warmgray">{branch?.name || ''}</p>
                    </div>
                    <select
                      disabled={savingWeight === s.id}
                      value={s.selection_weight ?? ''}
                      onChange={(e) => {
                        const val = e.target.value
                        handleSetWeight(s.id, val === '' ? null : (val as StylistWeight))
                      }}
                      className="text-xs border border-blush rounded-lg px-1.5 py-1 bg-white text-charcoal"
                    >
                      <option value="">一般</option>
                      <option value="high">高</option>
                      <option value="low">低</option>
                    </select>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        <div id="admin-overrides" className="bg-white rounded-2xl shadow-card p-5 scroll-mt-32">
          <h3 className="font-playfair text-xl text-charcoal font-bold mb-3">近期覆蓋設定</h3>
          <div className="grid md:grid-cols-2 gap-3 max-h-80 overflow-y-auto pr-1">
            {allOverrides.branchOverrides.map((o) => {
              const branchName = branches.find((b) => b.id === o.branch_id)?.name || o.branch_id
              return (
                <div key={o.id} className="border border-blush rounded-xl p-3 text-sm flex justify-between gap-2">
                  <div>
                    <p className="font-semibold text-charcoal">{branchName} · {o.date}</p>
                    <p className="text-warmgray text-xs">
                      {o.is_closed ? '全天公休' : `${o.open_time || '--'} - ${o.close_time || '--'}`}
                    </p>
                    {o.reason && <p className="text-xs text-warmgray mt-1">{o.reason}</p>}
                  </div>
                  <button onClick={() => handleDeleteOverride('branch_override', o.id)} className="text-red-500 hover:text-red-700">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              )
            })}
            {allOverrides.stylistOverrides.map((o) => {
              const stylist = stylists.find((s) => s.id === o.stylist_id)
              const stylistName = stylist?.name || o.stylist_id
              const branchName = stylist ? (branches.find((b) => b.id === stylist.branch_id)?.name || '') : ''
              return (
                <div key={o.id} className="border border-blush rounded-xl p-3 text-sm flex justify-between gap-2">
                  <div>
                    <p className="font-semibold text-charcoal">
                      {stylistName}
                      {branchName && <span className="font-normal text-warmgray"> · {branchName}</span>}
                      {' · '}{o.date}
                    </p>
                    <p className="text-warmgray text-xs">
                      {o.is_off ? '全天休假' : `${o.start_time || '--'} - ${o.end_time || '--'}`}
                    </p>
                    {o.reason && <p className="text-xs text-warmgray mt-1">{o.reason}</p>}
                  </div>
                  <button onClick={() => handleDeleteOverride('stylist_override', o.id)} className="text-red-500 hover:text-red-700">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              )
            })}
            {allOverrides.branchOverrides.length === 0 && allOverrides.stylistOverrides.length === 0 && (
              <p className="text-sm text-warmgray col-span-2">目前無覆蓋設定。</p>
            )}
          </div>
        </div>

        <div id="admin-bookings" className="bg-white rounded-2xl shadow-card p-5 scroll-mt-32">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-5">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-warmgray" />
              <input
                type="text"
                placeholder="搜尋姓名、LINE ID..."
                value={filters.search}
                onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))}
                className="w-full pl-10 pr-4 py-2.5 rounded-xl border-2 border-blush text-sm focus:outline-none focus:border-rose bg-cream"
              />
            </div>
            <div className="relative">
              <select
                value={filters.branch_id}
                onChange={(e) => setFilters((f) => ({ ...f, branch_id: e.target.value }))}
                className="w-full px-4 py-2.5 rounded-xl border-2 border-blush text-sm focus:outline-none focus:border-rose bg-cream appearance-none cursor-pointer"
              >
                <option value="">所有分店</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
              <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-warmgray pointer-events-none" />
            </div>
            <input
              type="date"
              value={filters.date}
              onChange={(e) => setFilters((f) => ({ ...f, date: e.target.value }))}
              className="w-full px-4 py-2.5 rounded-xl border-2 border-blush text-sm focus:outline-none focus:border-rose bg-cream"
            />
            <div className="relative">
              <select
                value={filters.status}
                onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value }))}
                className="w-full px-4 py-2.5 rounded-xl border-2 border-blush text-sm focus:outline-none focus:border-rose bg-cream appearance-none cursor-pointer"
              >
                <option value="">所有狀態</option>
                <option value="confirmed">已確認</option>
                <option value="completed">已完成</option>
                <option value="cancelled">已取消</option>
              </select>
              <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-warmgray pointer-events-none" />
            </div>
          </div>

          {needsReassignCount > 0 && (
            <div className="mx-6 mb-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800 flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                有 {needsReassignCount} 筆未來預約的美甲師已離職，需要改派
              </span>
              <button
                onClick={() => setOnlyNeedsReassign((v) => !v)}
                className="text-xs font-semibold underline underline-offset-2"
              >
                {onlyNeedsReassign ? '顯示全部預約' : '只看需要改派的'}
              </button>
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center py-24">
              <Loader2 className="w-8 h-8 text-rose animate-spin" />
              <span className="ml-3 text-warmgray">載入預約中...</span>
            </div>
          ) : filteredBookings.length === 0 ? (
            <div className="text-center py-16">
              <Calendar className="w-12 h-12 text-rose-light mx-auto mb-4" />
              <p className="font-playfair text-xl text-charcoal font-semibold mb-2">找不到預約記錄</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full admin-table">
                <thead>
                  <tr className="border-b border-blush">
                    <th className="text-left px-6 py-4">顧客</th>
                    <th className="text-left px-6 py-4">分店</th>
                    <th className="text-left px-6 py-4">服務</th>
                    <th className="text-left px-6 py-4">設計師</th>
                    <th className="text-left px-6 py-4">日期 & 時間</th>
                    <th className="text-left px-6 py-4">狀態</th>
                    <th className="text-right px-6 py-4">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-blush/50">
                  {filteredBookings.map((booking) => {
                    const branch = branches.find((b) => b.id === booking.branch_id)
                    const service = services.find((s) => s.id === booking.service_id)
                    const stylist = stylists.find((s) => s.id === booking.stylist_id)

                    return (
                      <tr key={booking.id} className="hover:bg-cream/60 transition-colors">
                        <td className="px-6 py-4">
                          <p className="font-semibold text-charcoal text-sm">{booking.customer_name}</p>
                          <div className="flex flex-col gap-0.5 mt-1">
                            <span className="text-xs text-warmgray flex items-center gap-1">
                              <MessageCircle className="w-3 h-3 text-rose" />
                              {booking.line_id}
                            </span>
                            {booking.phone && (
                              <span className="text-xs text-warmgray flex items-center gap-1">
                                <Phone className="w-3 h-3 text-rose" />
                                {booking.phone}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-6 py-4 text-sm text-charcoal">
                          {branch?.name || booking.branch_id}
                          {booking.note && (
                            <p className="mt-1 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1 whitespace-pre-line break-words">備註：{booking.note}</p>
                          )}
                        </td>
                        <td className="px-6 py-4">
                          <p className="text-sm text-charcoal">{service?.name || booking.service_id}</p>
                          {service && (
                            <p className="text-xs text-warmgray mt-0.5">
                              {formatPrice(service.price)} · {formatDuration(service.duration_minutes || 120)}
                            </p>
                          )}
                        </td>
                        <td className="px-6 py-4 text-sm text-charcoal">
                          <p>{stylist?.name || '—'}</p>
                          {needsReassign(booking) && (
                            <p className="mt-1 text-xs text-amber-700 flex items-start gap-1">
                              <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" />
                              <span>美甲師已離職，需改派<br />{preferenceHint(booking).text}</span>
                            </p>
                          )}
                        </td>
                        <td className="px-6 py-4">
                          <p className="text-sm text-charcoal font-medium">{booking.date}</p>
                          <p className="text-xs text-warmgray mt-0.5 flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            {booking.start_time} - {booking.end_time}
                          </p>
                        </td>
                        <td className="px-6 py-4">
                          <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold border ${statusBadge(booking.status)}`}>
                            {STATUS_LABEL[booking.status] ?? booking.status}
                          </span>
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex items-center justify-end gap-2">
                            {booking.status === 'confirmed' ? (
                              <>
                                <button
                                  onClick={() => setReassignTarget(booking)}
                                  className={`text-xs font-medium px-3 py-1.5 rounded-lg transition-colors ${
                                    needsReassign(booking) ? 'bg-amber-500 text-white hover:bg-amber-600' : 'text-charcoal hover:bg-blush'
                                  }`}
                                >
                                  改派
                                </button>
                                <button
                                  onClick={() => handleComplete(booking.id)}
                                  className="text-xs text-blue-600 hover:text-blue-700 font-medium px-3 py-1.5 rounded-lg hover:bg-blue-50 transition-colors"
                                >
                                  完成
                                </button>
                                <button
                                  onClick={() => handleCancel(booking.id)}
                                  className="text-xs text-red-500 hover:text-red-700 font-medium px-3 py-1.5 rounded-lg hover:bg-red-50 transition-colors"
                                >
                                  取消
                                </button>
                              </>
                            ) : booking.status === 'completed' ? (
                              <button
                                onClick={() => handleCancel(booking.id)}
                                className="text-xs text-red-500 hover:text-red-700 font-medium px-3 py-1.5 rounded-lg hover:bg-red-50 transition-colors"
                              >
                                取消
                              </button>
                            ) : (
                              <span className="text-xs text-warmgray italic">無可操作</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {durationsFor && (
        <StylistDurationsModal
          stylistId={durationsFor.id}
          stylistName={durationsFor.name}
          onClose={() => setDurationsFor(null)}
          onChanged={() => fetchBookings({ silent: true })}
        />
      )}

      {transferFor && (
        <TransferStylistModal
          stylist={transferFor}
          branches={branches}
          onClose={() => setTransferFor(null)}
          onChanged={() => {
            fetchMasterData()
            fetchBookings({ silent: true })
          }}
        />
      )}

      {removalBlock && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-charcoal/60 backdrop-blur-sm" onClick={() => setRemovalBlock(null)} />
          <div className="relative bg-white rounded-3xl shadow-medium w-full max-w-lg max-h-[90vh] overflow-y-auto p-7">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-playfair text-xl text-charcoal font-bold">先把客人轉給別的美甲師</h2>
              <button onClick={() => setRemovalBlock(null)} className="p-2 hover:bg-blush rounded-full"><X className="w-5 h-5 text-warmgray" /></button>
            </div>
            <p className="text-sm text-charcoal mb-4">
              「{removalBlock.stylist.name}」還有 {removalBlock.bookings.length} 筆已預約的客人。每一筆都要改派給有空的美甲師，全部轉完才能停用或刪除她。
            </p>
            <div className="space-y-2">
              {removalBlock.bookings.map((b) => {
                const hint = preferenceHint(b)
                return (
                  <div key={b.id} className="flex items-center justify-between gap-3 rounded-xl border border-blush px-4 py-3 text-sm">
                    <div>
                      <p className="font-semibold text-charcoal">{b.date} {b.start_time.slice(0, 5)}–{b.end_time.slice(0, 5)}</p>
                      <p className="text-warmgray">{b.customer_name}{b.phone ? `　${b.phone}` : ''}</p>
                      <p className={`text-xs mt-0.5 ${hint.askFirst ? 'text-amber-700' : 'text-green-700'}`}>{hint.text}</p>
                    </div>
                    <button onClick={() => setReassignTarget(b)} className="shrink-0 text-xs font-medium px-3 py-1.5 rounded-lg bg-amber-500 text-white hover:bg-amber-600">
                      改派
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )}

      {reassignTarget && (
        <ReassignBookingModal
          booking={reassignTarget}
          currentStylistName={stylists.find((s) => s.id === reassignTarget.stylist_id)?.name}
          needsReassign={needsReassign(reassignTarget)}
          onClose={() => setReassignTarget(null)}
          onDone={() => {
            const movedId = reassignTarget.id
            setReassignTarget(null)
            // Drop it from the removal list (it's no longer hers); once the list
            // is empty she can finally be stopped/removed.
            setRemovalBlock((prev) => {
              if (!prev) return prev
              const left = prev.bookings.filter((b) => b.id !== movedId)
              if (left.length === 0) {
                toast.success(`${prev.stylist.name} 的客人都已轉出，現在可以停用或刪除她了`)
                return null
              }
              return { ...prev, bookings: left }
            })
            fetchBookings({ silent: true })
          }}
        />
      )}

      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-charcoal/60 backdrop-blur-sm" onClick={() => setShowAddModal(false)} />
          <div className="relative bg-white rounded-3xl shadow-medium w-full max-w-lg max-h-[90vh] overflow-y-auto">
            <div className="p-7">
              <div className="flex items-center justify-between mb-6">
                <h2 className="font-playfair text-2xl text-charcoal font-bold">新增預約</h2>
                <button onClick={() => setShowAddModal(false)} className="p-2 hover:bg-blush rounded-full transition-colors">
                  <X className="w-5 h-5 text-warmgray" />
                </button>
              </div>

              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-charcoal mb-1.5 uppercase tracking-wide">分店 *</label>
                  <select
                    value={addForm.branch_id}
                    onChange={(e) => setAddForm((f) => ({ ...f, branch_id: e.target.value, stylist_id: '' }))}
                    className="w-full px-4 py-2.5 rounded-xl border-2 border-blush focus:outline-none focus:border-rose text-sm bg-cream"
                  >
                    <option value="">選擇分店...</option>
                    {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-charcoal mb-1.5 uppercase tracking-wide">部位 *</label>
                  <select
                    value={addForm.category}
                    onChange={(e) => setAddForm((f) => ({ ...f, category: e.target.value as ManualBooking['category'] }))}
                    className="w-full px-4 py-2.5 rounded-xl border-2 border-blush focus:outline-none focus:border-rose text-sm bg-cream"
                  >
                    <option value="">選擇部位...</option>
                    <option value="hand">手部</option>
                    <option value="foot">足部</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-charcoal mb-1.5 uppercase tracking-wide">服務 *</label>
                  <select
                    value={addForm.service_id}
                    onChange={(e) => setAddForm((f) => ({ ...f, service_id: e.target.value }))}
                    className="w-full px-4 py-2.5 rounded-xl border-2 border-blush focus:outline-none focus:border-rose text-sm bg-cream"
                  >
                    <option value="">選擇服務...</option>
                    {services.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} - {formatPrice(s.price)} ({formatDuration(s.duration_minutes || 120)})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-charcoal mb-1.5 uppercase tracking-wide">設計師（選填）</label>
                  <select
                    value={addForm.stylist_id}
                    onChange={(e) => setAddForm((f) => ({ ...f, stylist_id: e.target.value }))}
                    className="w-full px-4 py-2.5 rounded-xl border-2 border-blush focus:outline-none focus:border-rose text-sm bg-cream"
                  >
                    <option value="">不指定（系統自動分配）</option>
                    {stylistsBySelectedBranch.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-charcoal mb-1.5 uppercase tracking-wide">日期 *</label>
                    <input
                      type="date"
                      value={addForm.date}
                      onChange={(e) => setAddForm((f) => ({ ...f, date: e.target.value }))}
                      className="w-full px-3 py-2.5 rounded-xl border-2 border-blush focus:outline-none focus:border-rose text-sm bg-cream"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-charcoal mb-1.5 uppercase tracking-wide">開始時間 *</label>
                    <input
                      type="time"
                      value={addForm.start_time}
                      onChange={(e) => setAddForm((f) => ({ ...f, start_time: e.target.value }))}
                      className="w-full px-3 py-2.5 rounded-xl border-2 border-blush focus:outline-none focus:border-rose text-sm bg-cream"
                    />
                  </div>
                </div>

                <input
                  type="text"
                  placeholder="顧客姓名 *"
                  value={addForm.customer_name}
                  onChange={(e) => setAddForm((f) => ({ ...f, customer_name: e.target.value }))}
                  className="w-full px-4 py-2.5 rounded-xl border-2 border-blush focus:outline-none focus:border-rose text-sm bg-cream"
                />

                <input
                  type="text"
                  placeholder="LINE ID *"
                  value={addForm.line_id}
                  onChange={(e) => setAddForm((f) => ({ ...f, line_id: e.target.value }))}
                  className="w-full px-4 py-2.5 rounded-xl border-2 border-blush focus:outline-none focus:border-rose text-sm bg-cream"
                />

                <input
                  type="tel"
                  placeholder="電話（選填）"
                  value={addForm.phone}
                  onChange={(e) => setAddForm((f) => ({ ...f, phone: e.target.value }))}
                  className="w-full px-4 py-2.5 rounded-xl border-2 border-blush focus:outline-none focus:border-rose text-sm bg-cream"
                />
              </div>

              <div className="flex gap-3 mt-7">
                <button
                  onClick={() => setShowAddModal(false)}
                  className="flex-1 py-3 rounded-xl border-2 border-blush text-warmgray font-semibold hover:bg-blush transition-colors text-sm"
                >
                  取消
                </button>
                <button
                  onClick={handleAddBooking}
                  disabled={addLoading}
                  className="flex-1 py-3 rounded-xl bg-rose text-white font-semibold hover:bg-rose-dark transition-colors text-sm disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {addLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                  新增預約
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
