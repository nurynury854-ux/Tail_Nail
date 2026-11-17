'use client'

import { createContext, useContext, useEffect, useState } from 'react'
import type { CheckoutRole } from '@/lib/checkoutTypes'

export interface ClientSession {
  accountId: string
  role: CheckoutRole
  branchId: string | null
  stylistId: string | null
  displayName: string
  username: string
}

interface SessionContextValue {
  session: ClientSession | null
  loading: boolean
  refresh: () => Promise<void>
}

const SessionContext = createContext<SessionContextValue>({
  session: null,
  loading: true,
  refresh: async () => {},
})

export function CheckoutSessionProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<ClientSession | null>(null)
  const [loading, setLoading] = useState(true)

  const refresh = async () => {
    try {
      const res = await fetch('/api/checkout/me', { cache: 'no-store' })
      if (res.ok) setSession(await res.json())
      else setSession(null)
    } catch {
      setSession(null)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    refresh()
    // Re-check the live role/scope when the tab regains focus, so an account-type
    // switch (or transfer/deactivation) reflects in the UI without a re-login.
    //
    // This is also what keeps a working device logged in: /api/checkout/me
    // renews the session cookie, so the 12-hour window runs from the last time
    // someone came back to the tab, not from login. Phones need
    // visibilitychange for that — returning from a locked screen does not
    // reliably fire `focus`, and a stylist whose session quietly ended is
    // exactly the case where the calendar appears to stop updating.
    //
    // Returning to a tab usually fires BOTH events, and on a desktop `focus`
    // fires on every click back into the window; each check is a billed
    // function call plus a DB read. One check per few seconds is plenty for
    // these background re-checks (the context's refresh(), used right after
    // login/logout, is not throttled).
    let lastBackgroundCheckAt = 0
    const recheck = () => {
      const now = Date.now()
      if (now - lastBackgroundCheckAt < 5_000) return
      lastBackgroundCheckAt = now
      refresh()
    }
    const onFocus = () => recheck()
    const onVisible = () => {
      if (document.visibilityState === 'visible') recheck()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <SessionContext.Provider value={{ session, loading, refresh }}>
      {children}
    </SessionContext.Provider>
  )
}

export function useCheckoutSession() {
  return useContext(SessionContext)
}

export const ROLE_LABELS: Record<CheckoutRole, string> = {
  owner: '老闆',
  manager: '店長',
  stylist: '美甲師',
}

export function formatNTD(n: number): string {
  return `NT$ ${Math.round(n || 0).toLocaleString('en-US')}`
}
