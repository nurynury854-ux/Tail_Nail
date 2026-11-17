'use client'

import { useEffect, useRef, useState } from 'react'
import { supabase } from '@/lib/supabase'

// How long a page may go without a refetch. With no usable socket the poll IS
// the update mechanism, so it stays at a minute (the on-screen "每分鐘" label
// promises that). While the socket is live, pushes carry every change and the
// poll only backstops a push that was lost (emit timed out, socket died without
// telling us) — so it runs far less often. Every refetch is a Vercel function
// call billed as CPU time, and a desktop left open on a calendar polls all day
// long: at one a minute, this poll was the bulk of a free-tier CPU budget.
const SAFETY_NET_POLL_MS = 60_000
const LIVE_SAFETY_NET_POLL_MS = 5 * 60_000

// A burst of pushes — /admin auto-completing a day's finished bookings sends one
// per booking — must cost one refetch per device, not one per push. Wait for the
// burst to go quiet, but never hold a refetch back longer than the cap.
const PUSH_COALESCE_MS = 1_000
const PUSH_MAX_WAIT_MS = 3_000

/**
 * How fresh the page actually is right now:
 *   'idle'    — nothing selected yet, not watching anything.
 *   'live'    — websocket joined; a change shows up in about a second.
 *   'polling' — no usable socket (Realtime not enabled for the table, missing
 *               NEXT_PUBLIC_SUPABASE_* at build time, a proxy in the way).
 *               Still correct, but only as current as the 60s poll.
 *
 * Pages surface this, because "live" and "a minute behind" look identical on
 * screen and staff have no console to check on a phone.
 */
export type BookingEventsStatus = 'idle' | 'live' | 'polling'

/**
 * Keeps a page's booking data current without anyone pressing refresh.
 *
 * The server writes a PII-free row to `booking_events` on every booking change
 * (lib/bookingEvents.ts) and Supabase pushes it over a websocket; `onChange`
 * then re-fetches through the redacting API. A push alone is not enough on
 * phones — Safari drops the socket the moment the screen locks — so the same
 * refetch also runs:
 *   • on SUBSCRIBED, which fires on the first join AND on every rejoin after a
 *     drop, so anything that happened while disconnected is picked up;
 *   • when the tab becomes visible again, without waiting on reconnect backoff;
 *   • on a slow safety-net poll while visible, so a broken socket (Realtime not
 *     enabled for the table, missing env, corporate proxy) degrades to
 *     "at most a minute stale" instead of "stale until reload". While the
 *     socket is live the poll backs off to every 5 minutes (see above).
 *
 * Pushes are coalesced (PUSH_COALESCE_MS) but never dropped: a push means the
 * data changed, so a refetch always follows it, even if one just ran — that
 * earlier one may have read the rows before the change landed.
 *
 * `branchId`: a branch id to watch just that branch, `null` to watch every
 * branch, or `undefined` to not subscribe yet (nothing selected).
 */
export function useBookingEvents(
  branchId: string | null | undefined,
  onChange: () => void,
): BookingEventsStatus {
  const [status, setStatus] = useState<BookingEventsStatus>('idle')

  // Latest callback without resubscribing every time the page's load() identity changes.
  const onChangeRef = useRef(onChange)
  useEffect(() => {
    onChangeRef.current = onChange
  }, [onChange])

  useEffect(() => {
    if (branchId === undefined) {
      setStatus('idle')
      return
    }
    let lastRefetchAt = 0
    const refetch = () => {
      lastRefetchAt = Date.now()
      onChangeRef.current()
    }

    // Channel teardown is async, so a late CLOSED/ERROR (or push) from the
    // channel we are replacing must not touch the state of the one that replaced it.
    let disposed = false
    let live = false

    let pushTimer: number | undefined
    let burstStartedAt = 0
    const onPush = () => {
      if (disposed) return
      const now = Date.now()
      if (pushTimer === undefined) burstStartedAt = now
      else window.clearTimeout(pushTimer)
      const wait = Math.max(0, Math.min(PUSH_COALESCE_MS, burstStartedAt + PUSH_MAX_WAIT_MS - now))
      pushTimer = window.setTimeout(() => {
        pushTimer = undefined
        refetch()
      }, wait)
    }

    const report = (next: BookingEventsStatus) => {
      if (disposed) return
      live = next === 'live'
      setStatus(next)
    }

    const onVisible = () => {
      if (document.visibilityState === 'visible') refetch()
    }
    document.addEventListener('visibilitychange', onVisible)
    // Ticks every minute either way, so dropping from live to polling takes
    // effect within a minute. Without a socket every tick refetches, as it
    // always has. While live it only refetches once the page has gone
    // LIVE_SAFETY_NET_POLL_MS without any refetch (a push, wake-up or rejoin
    // resets that clock); the slack absorbs timer jitter, which would otherwise
    // push that refetch out by one extra tick.
    const poll = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return
      if (!live || Date.now() - lastRefetchAt >= LIVE_SAFETY_NET_POLL_MS - 5_000) refetch()
    }, SAFETY_NET_POLL_MS)

    const channel = supabase
      ?.channel(`booking-events-${branchId ?? 'all'}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'booking_events',
          ...(branchId ? { filter: `branch_id=eq.${branchId}` } : {}),
        },
        onPush,
      )
      .subscribe((status, err) => {
        if (status === 'SUBSCRIBED') {
          report('live')
          refetch()
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          // Not fatal — the poll above still keeps the page current — but say so
          // in the console AND on screen, so a silent misconfiguration is
          // diagnosable by whoever is standing in front of it.
          report('polling')
          if (status !== 'CLOSED') {
            console.warn(`booking_events realtime ${status}; falling back to polling`, err ?? '')
          }
        }
      })
    if (!supabase) {
      report('polling')
      console.warn('Supabase not configured; booking updates fall back to polling')
    }

    return () => {
      disposed = true
      document.removeEventListener('visibilitychange', onVisible)
      window.clearInterval(poll)
      if (pushTimer !== undefined) window.clearTimeout(pushTimer)
      if (channel) supabase?.removeChannel(channel)
    }
  }, [branchId])

  return status
}
