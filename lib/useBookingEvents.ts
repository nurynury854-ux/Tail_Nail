'use client'

import { useEffect, useRef, useState } from 'react'
import { supabase } from '@/lib/supabase'

// How long a visible page may go without any refetch. While the socket is live,
// pushes carry every change and this only backstops a lost push; with no usable
// socket it IS the update mechanism (the on-screen "每5分鐘" label promises this
// figure — change both together). Every refetch is a Vercel function call billed
// as CPU time, and a desktop left open on a calendar polls all day long: at once
// a minute this poll was the bulk of a free-tier CPU budget. The owner agreed
// (2026-11) that five minutes is fresh enough for a page with a broken socket.
const SAFETY_NET_POLL_MS = 5 * 60_000
// How often the page checks whether that much time has passed. Client-side only.
const POLL_TICK_MS = 60_000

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
 *               Still correct, but only as current as the 5-minute poll.
 *
 * Pages surface this, because "live" and "minutes behind" look identical on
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
 *     "at most 5 minutes stale" instead of "stale until reload". The clock
 *     restarts on every refetch, so a live page rarely polls at all.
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
      if (!disposed) setStatus(next)
    }

    const onVisible = () => {
      if (document.visibilityState === 'visible') refetch()
    }
    document.addEventListener('visibilitychange', onVisible)
    // Refetch once the page has gone SAFETY_NET_POLL_MS without any refetch (a
    // push, wake-up or rejoin resets that clock). The slack absorbs timer
    // jitter, which would otherwise push the refetch out by one extra tick.
    const poll = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return
      if (Date.now() - lastRefetchAt >= SAFETY_NET_POLL_MS - 5_000) refetch()
    }, POLL_TICK_MS)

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
