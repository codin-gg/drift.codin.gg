export const DEFAULT_BASE_URL = 'https://drift.codin.gg'
export const MAX_EVENTS = 250

function resolveBaseUrl (options = {}) {
  const raw = options.baseUrl ?? process.env.DRIFT_BASE_URL ?? DEFAULT_BASE_URL
  return String(raw).replace(/\/+$/, '')
}

function buildCacheBustedUrl (baseUrl, path, nowMs) {
  const cleanPath = path.startsWith('/') ? path : `/${path}`
  return `${baseUrl}${cleanPath}?cb=${nowMs}`
}

function coldStartState () {
  return {
    isColdStart: true,
    targetsState: {},
    changes: [],
    eventsById: {},
    previousSnapshots: {}
  }
}

function requestInit (timeoutMs) {
  return {
    method: 'GET',
    headers: {
      'Cache-Control': 'no-cache',
      Pragma: 'no-cache',
      Accept: 'application/json, text/markdown, text/plain;q=0.9'
    },
    signal: AbortSignal.timeout(timeoutMs)
  }
}

/**
 * Fetches a single previous normalized Markdown snapshot from the live deployed site.
 * @param {string} targetId
 * @param {{ baseUrl?: string, fetchImpl?: typeof fetch, nowMs?: number, timeoutMs?: number }} [options]
 * @returns {Promise<string | null>}
 */
export async function fetchPreviousSnapshot (targetId, options = {}) {
  const baseUrl = resolveBaseUrl(options)
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const nowMs = options.nowMs ?? Date.now()
  const timeoutMs = options.timeoutMs ?? 15000
  const url = buildCacheBustedUrl(baseUrl, `/snapshots/${encodeURIComponent(targetId)}.md`, nowMs)

  try {
    const res = await fetchImpl(url, requestInit(timeoutMs))
    if (!res.ok) {
      return null
    }
    return await res.text()
  } catch {
    return null
  }
}

/**
 * Fetches immutable historical event JSON payloads from the live site (up to MAX_EVENTS).
 * @param {string[]} eventIds
 * @param {{ baseUrl?: string, fetchImpl?: typeof fetch, nowMs?: number, timeoutMs?: number, concurrency?: number }} [options]
 * @returns {Promise<Record<string, object>>}
 */
export async function fetchHistoricalEvents (eventIds, options = {}) {
  if (!Array.isArray(eventIds) || eventIds.length === 0) {
    return {}
  }

  const baseUrl = resolveBaseUrl(options)
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const nowMs = options.nowMs ?? Date.now()
  const timeoutMs = options.timeoutMs ?? 15000
  const concurrency = Math.max(1, options.concurrency ?? 8)
  const ids = eventIds.slice(0, MAX_EVENTS)
  const eventsById = {}

  let cursor = 0
  const workerCount = Math.min(concurrency, ids.length)

  async function worker () {
    while (cursor < ids.length) {
      const idx = cursor
      cursor += 1
      const eventId = ids[idx]
      const url = buildCacheBustedUrl(baseUrl, `/api/v1/events/${encodeURIComponent(eventId)}.json`, nowMs)
      try {
        const res = await fetchImpl(url, requestInit(timeoutMs))
        if (res.ok) {
          eventsById[eventId] = await res.json()
        }
      } catch {
        // Skip unreachable historical event gracefully without aborting hydration.
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()))
  return eventsById
}

/**
 * Hydrates live state.json, changes.json, and historical events from drift.codin.gg.
 * Gracefully enters cold-start mode on 404 or when ALLOW_COLD_START=1.
 * @param {{ baseUrl?: string, fetchImpl?: typeof fetch, nowMs?: number, timeoutMs?: number, allowColdStart?: boolean, hydrateEvents?: boolean }} [options]
 */
export async function hydrateState (options = {}) {
  const baseUrl = resolveBaseUrl(options)
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const nowMs = options.nowMs ?? Date.now()
  const timeoutMs = options.timeoutMs ?? 15000
  const allowColdStart = options.allowColdStart ?? process.env.ALLOW_COLD_START === '1'

  const stateUrl = buildCacheBustedUrl(baseUrl, '/api/v1/state.json', nowMs)
  let stateRes
  try {
    stateRes = await fetchImpl(stateUrl, requestInit(timeoutMs))
  } catch (err) {
    if (allowColdStart) return coldStartState()
    throw new Error(`Failed to hydrate state from ${stateUrl}: ${err.message}`)
  }

  if (stateRes.status === 404) {
    return coldStartState()
  }

  if (!stateRes.ok) {
    if (allowColdStart) return coldStartState()
    throw new Error(`Failed to hydrate state from ${stateUrl}: HTTP ${stateRes.status}`)
  }

  const stateData = await stateRes.json()
  const targetsState = stateData && typeof stateData.targets === 'object' && stateData.targets !== null
    ? stateData.targets
    : {}

  const changesUrl = buildCacheBustedUrl(baseUrl, '/api/v1/changes.json', nowMs)
  let changes = []
  try {
    const changesRes = await fetchImpl(changesUrl, requestInit(timeoutMs))
    if (changesRes.status === 404) {
      changes = []
    } else if (!changesRes.ok) {
      if (!allowColdStart) {
        throw new Error(`Failed to hydrate changes from ${changesUrl}: HTTP ${changesRes.status}`)
      }
    } else {
      const changesData = await changesRes.json()
      const rawList = Array.isArray(changesData)
        ? changesData
        : Array.isArray(changesData?.changes)
          ? changesData.changes
          : []
      changes = rawList.slice(0, MAX_EVENTS)
    }
  } catch (err) {
    if (!allowColdStart) {
      throw new Error(`Failed to hydrate changes from ${changesUrl}: ${err.message}`)
    }
  }

  let eventsById = {}
  if (options.hydrateEvents !== false && changes.length > 0) {
    const eventIds = changes.map((entry) => entry.eventId).filter(Boolean)
    eventsById = await fetchHistoricalEvents(eventIds, {
      baseUrl,
      fetchImpl,
      nowMs,
      timeoutMs
    })
  }

  return {
    isColdStart: false,
    targetsState,
    changes,
    eventsById,
    previousSnapshots: {}
  }
}
