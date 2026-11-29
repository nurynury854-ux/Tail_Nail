export type ServiceDurations = { hand: number; foot: number }

import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * `durationOverrides`: Kenny's per-stylist adjustments from /admin, keyed
 * `${service_id}:${category}` → minutes (see loadDurationOverrides). They win
 * over everything below.
 */
export type StylistRef =
  | { id?: string | null; name?: string | null; durationOverrides?: Record<string, number> }
  | null
  | undefined

export const overrideKey = (serviceId: string, category: 'hand' | 'foot') => `${serviceId}:${category}`

/**
 * stylist_id → her adjusted times. Fails soft (empty) if the table isn't there
 * yet, so the site keeps booking on the default times before the migration
 * (supabase/stylist_duration_overrides.sql) is run.
 */
export async function loadDurationOverrides(
  db: SupabaseClient,
  stylistIds: string[],
): Promise<Record<string, Record<string, number>>> {
  const map: Record<string, Record<string, number>> = {}
  if (stylistIds.length === 0) return map
  const { data, error } = await db
    .from('stylist_duration_overrides')
    .select('stylist_id, service_id, category, minutes')
    .in('stylist_id', stylistIds)
  if (error) {
    console.warn(`stylist_duration_overrides unavailable, using default times: ${error.message}`)
    return map
  }
  for (const row of data || []) {
    ;(map[row.stylist_id] ||= {})[overrideKey(row.service_id, row.category)] = row.minutes
  }
  return map
}

export const UNIVERSAL_DURATIONS: Record<string, ServiceDurations> = {
  'svc-main-solid':        { hand: 60,  foot: 40  },
  'svc-main-cat-eye':      { hand: 90,  foot: 60  },
  'svc-main-gradient':     { hand: 90,  foot: 60  },
  'svc-main-french':       { hand: 90,  foot: 90  },
  'svc-main-mirror':       { hand: 90,  foot: 90  },
  'svc-main-store-style':  { hand: 120, foot: 90  },
  'svc-main-custom-style': { hand: 120, foot: 120 },
  'svc-addon-remove':      { hand: 35,  foot: 35  },
  'svc-addon-care':        { hand: 40,  foot: 60  },
  'svc-addon-shape':       { hand: 20,  foot: 30  },
  'svc-addon-thicken':     { hand: 35,  foot: 35  },
  'svc-addon-extension':   { hand: 60,  foot: 60  },
  'svc-addon-repair':      { hand: 30,  foot: 30  },
}

// Per-stylist exceptions to UNIVERSAL_DURATIONS: 自帶圖款式 is 2h for everyone
// except 不點, who keeps the old 2.5h.
//
// Matched by name as well as by id, because a stylist created from /admin gets a
// UUID instead of the seeded sty-* id — the same reason supabase/seed.sql rows are
// re-matched by name in the spec SQL files.
const STYLIST_DURATION_OVERRIDES: Array<{
  ids: string[]
  names: string[]
  durations: Record<string, ServiceDurations>
}> = [
  {
    ids: ['sty-budian'],
    names: ['不點'],
    durations: { 'svc-main-custom-style': { hand: 150, foot: 150 } },
  },
]

function overridesForStylist(stylist: StylistRef): Record<string, ServiceDurations> {
  if (!stylist) return {}
  const id = stylist.id?.trim()
  const name = stylist.name?.trim()
  const match = STYLIST_DURATION_OVERRIDES.find(
    (row) => (id && row.ids.includes(id)) || (name && row.names.includes(name))
  )
  return match?.durations || {}
}

// Minutes one service takes for this stylist; undefined when the service is unknown.
// Pass no stylist (不指定, or before one is chosen) to get the universal time.
export function durationForStylist(
  serviceId: string,
  category: 'hand' | 'foot',
  stylist?: StylistRef
): number | undefined {
  const adjusted = stylist?.durationOverrides?.[overrideKey(serviceId, category)]
  if (adjusted != null) return adjusted
  const durations = overridesForStylist(stylist)[serviceId] ?? UNIVERSAL_DURATIONS[serviceId]
  return durations?.[category]
}

/** The time this stylist gets with no /admin adjustment — what 恢復預設 returns to. */
export function defaultDurationForStylist(serviceId: string, category: 'hand' | 'foot', stylist?: StylistRef) {
  return durationForStylist(serviceId, category, stylist ? { id: stylist.id, name: stylist.name } : null)
}

// service_id → minutes for every service, as /api/service-durations returns it.
export function durationMapForStylist(
  category: 'hand' | 'foot',
  stylist?: StylistRef
): Record<string, number> {
  const result: Record<string, number> = {}
  for (const id of Object.keys(UNIVERSAL_DURATIONS)) {
    result[id] = durationForStylist(id, category, stylist)!
  }
  return result
}
