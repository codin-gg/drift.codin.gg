export const DEFAULT_BASE_URL = 'https://drift.codin.gg'
export const MAX_EVENTS = 250

const RETRYABLE_HYDRATION_STATUSES = new Set([429, 500, 502, 503, 504])

function defaultSleep (ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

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
    schemaVersion: null,
    targetsState: {},
    changes: [],
    eventsById: {},
    archives: { months: [], shards: {} },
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

function isTlsAltNameProvisioningError (err) {
  return err?.cause?.code === 'ERR_TLS_CERT_ALTNAME_INVALID'
}

async function fetchWithHttpProvisioningFallback (fetchImpl, url, init) {
  try {
    return await fetchImpl(url, init)
  } catch (err) {
    if (url.startsWith('https://') && isTlsAltNameProvisioningError(err)) {
      return await fetchImpl(`http://${url.slice('https://'.length)}`, init)
    }
    throw err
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
    const res = await fetchWithHttpProvisioningFallback(fetchImpl, url, requestInit(timeoutMs))
    if (!res.ok) {
      return null
    }
    return await res.text()
  } catch {
    return null
  }
}

async function fetchJsonWithRetry (url, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const sleepImpl = options.sleepImpl || defaultSleep
  const timeoutMs = options.timeoutMs ?? 15000
  const retryBackoffMs = options.retryBackoffMs ?? 300

  let lastError = null
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt > 0) {
      await sleepImpl(retryBackoffMs)
    }

    let res
    try {
      res = await fetchWithHttpProvisioningFallback(fetchImpl, url, requestInit(timeoutMs))
    } catch (err) {
      lastError = err
      continue
    }

    if (res.status === 404) {
      return { status: 404, data: null }
    }

    if (RETRYABLE_HYDRATION_STATUSES.has(res.status)) {
      lastError = new Error(`HTTP ${res.status}`)
      continue
    }

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`)
    }

    return { status: 200, data: await res.json() }
  }

  throw lastError || new Error('Hydration request failed')
}

/**
 * Fetches immutable historical event JSON payloads from the live site (up to MAX_EVENTS).
 * Retries transient 5xx/network hiccups and throws (unless allowColdStart) so active events are never silently orphaned.
 * @param {string[]} eventIds
 * @param {{ baseUrl?: string, fetchImpl?: typeof fetch, sleepImpl?: (ms: number) => Promise<void>, retryBackoffMs?: number, allowColdStart?: boolean, nowMs?: number, timeoutMs?: number, concurrency?: number }} [options]
 * @returns {Promise<Record<string, object>>}
 */
export async function fetchHistoricalEvents (eventIds, options = {}) {
  if (!Array.isArray(eventIds) || eventIds.length === 0) {
    return {}
  }

  const baseUrl = resolveBaseUrl(options)
  const nowMs = options.nowMs ?? Date.now()
  const concurrency = Math.max(1, options.concurrency ?? 8)
  const allowColdStart = options.allowColdStart ?? process.env.ALLOW_COLD_START === '1'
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
        const result = await fetchJsonWithRetry(url, options)
        if (result.status === 200 && result.data) {
          eventsById[eventId] = result.data
        }
      } catch (err) {
        if (!allowColdStart) {
          throw new Error(`Failed to hydrate historical event ${eventId} from ${url}: ${err.message}`)
        }
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()))
  return eventsById
}

/**
 * Hydrates monthly compacted archive shards (`/api/v1/archive/index.json` + `/api/v1/archive/<YYYY>-<MM>.json`).
 * @param {{ baseUrl?: string, fetchImpl?: typeof fetch, sleepImpl?: (ms: number) => Promise<void>, retryBackoffMs?: number, allowColdStart?: boolean, nowMs?: number, timeoutMs?: number }} [options]
 * @returns {Promise<{ months: string[], shards: Record<string, object[]> }>}
 */
export async function hydrateArchives (options = {}) {
  const baseUrl = resolveBaseUrl(options)
  const nowMs = options.nowMs ?? Date.now()
  const allowColdStart = options.allowColdStart ?? process.env.ALLOW_COLD_START === '1'
  const indexUrl = buildCacheBustedUrl(baseUrl, '/api/v1/archive/index.json', nowMs)

  let indexRes
  try {
    indexRes = await fetchJsonWithRetry(indexUrl, options)
  } catch (err) {
    if (allowColdStart) return { months: [], shards: {} }
    throw new Error(`Failed to hydrate archive index from ${indexUrl}: ${err.message}`)
  }

  if (indexRes.status === 404 || !Array.isArray(indexRes.data?.months)) {
    return { months: [], shards: {} }
  }

  const months = indexRes.data.months.filter((m) => /^\d{4}-\d{2}$/.test(m))
  const shards = {}

  for (const month of months) {
    const shardUrl = buildCacheBustedUrl(baseUrl, `/api/v1/archive/${month}.json`, nowMs)
    try {
      const shardRes = await fetchJsonWithRetry(shardUrl, options)
      if (shardRes.status === 200) {
        const entries = Array.isArray(shardRes.data)
          ? shardRes.data
          : Array.isArray(shardRes.data?.events)
            ? shardRes.data.events
            : []
        shards[month] = entries
      }
    } catch (err) {
      if (!allowColdStart) {
        throw new Error(`Failed to hydrate archive shard ${month} from ${shardUrl}: ${err.message}`)
      }
    }
  }

  return { months, shards }
}

/**
 * Hydrates live state.json, changes.json, historical events, and archive shards from drift.codin.gg.
 * Enters cold-start mode automatically on HTTP 404 (first deploy) or when ALLOW_COLD_START=1.
 * @param {object} [options]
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
    stateRes = await fetchWithHttpProvisioningFallback(fetchImpl, stateUrl, requestInit(timeoutMs))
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
  const schemaVersion = Number.isInteger(stateData?.schemaVersion) ? stateData.schemaVersion : null
  const targetsState = stateData && typeof stateData.targets === 'object' && stateData.targets !== null
    ? stateData.targets
    : {}

  const changesUrl = buildCacheBustedUrl(baseUrl, '/api/v1/changes.json', nowMs)
  let changes = []
  try {
    const changesRes = await fetchWithHttpProvisioningFallback(fetchImpl, changesUrl, requestInit(timeoutMs))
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
      ...options,
      baseUrl,
      fetchImpl,
      nowMs,
      timeoutMs,
      allowColdStart
    })
  }

  const archives = options.hydrateArchives === false
    ? { months: [], shards: {} }
    : await hydrateArchives({
      ...options,
      baseUrl,
      fetchImpl,
      nowMs,
      timeoutMs,
      allowColdStart
    })

  return {
    isColdStart: false,
    schemaVersion,
    targetsState,
    changes,
    eventsById,
    archives,
    previousSnapshots: {}
  }
}
