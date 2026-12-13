import { createHash } from 'node:crypto'

import { USER_AGENT } from './fetcher.js'

export const GENESIS_EVENT_HASH = '0'.repeat(64)

/**
 * Computes a deterministic Merkle chain SHA-256 hash for an immutable drift event.
 * @param {{ eventId: string, targetId: string, detectedAt: string, previousSha256: string, currentSha256: string, stats?: { additions?: number, deletions?: number } }} event
 * @param {string | null | undefined} [prevEventSha256]
 * @returns {string}
 */
export function computeEventHash (event, prevEventSha256 = GENESIS_EVENT_HASH) {
  const canonicalPayload = JSON.stringify({
    prevEventSha256: prevEventSha256 || GENESIS_EVENT_HASH,
    eventId: event.eventId,
    targetId: event.targetId,
    detectedAt: event.detectedAt,
    previousSha256: event.previousSha256,
    currentSha256: event.currentSha256,
    additions: event.stats?.additions ?? 0,
    deletions: event.stats?.deletions ?? 0
  })
  return createHash('sha256').update(canonicalPayload, 'utf8').digest('hex')
}

/**
 * Verifies an ordered list of events (newest-first or oldest-first) against their Merkle chain hashes.
 * @param {Array<{ eventId: string, prevEventSha256?: string, eventSha256?: string, targetId: string, detectedAt: string, previousSha256: string, currentSha256: string, stats?: object }>} events
 * @returns {{ valid: boolean, checked: number, brokenEventId: string | null }}
 */
export function verifyEventChain (events) {
  if (!Array.isArray(events) || events.length === 0) {
    return { valid: true, checked: 0, brokenEventId: null }
  }

  // Order oldest -> newest when input is chronological reverse (newest first).
  const ordered = events.length > 1 && events[0].detectedAt > events[events.length - 1].detectedAt
    ? [...events].reverse()
    : [...events]

  let expectedPrev = ordered[0].prevEventSha256 || GENESIS_EVENT_HASH
  for (const evt of ordered) {
    if (!evt.eventSha256) {
      return { valid: false, checked: ordered.length, brokenEventId: evt.eventId }
    }
    if ((evt.prevEventSha256 || GENESIS_EVENT_HASH) !== expectedPrev) {
      return { valid: false, checked: ordered.length, brokenEventId: evt.eventId }
    }
    const computed = computeEventHash(evt, expectedPrev)
    if (computed !== evt.eventSha256) {
      return { valid: false, checked: ordered.length, brokenEventId: evt.eventId }
    }
    expectedPrev = evt.eventSha256
  }

  return { valid: true, checked: ordered.length, brokenEventId: null }
}

/**
 * Triggers a best-effort non-blocking Wayback Machine (`web.archive.org/save/`) capture.
 * Never throws: returns captured archive URL string or null on timeout/error.
 * @param {string} targetUrl
 * @param {{ fetchImpl?: typeof fetch, enabled?: boolean, timeoutMs?: number, detectedAt?: string }} [options]
 * @returns {Promise<string | null>}
 */
export async function archiveToWayback (targetUrl, options = {}) {
  const enabled = options.enabled ?? process.env.DRIFT_WAYBACK !== '0'
  if (!enabled || !targetUrl) {
    return null
  }

  const fetchImpl = options.fetchImpl || globalThis.fetch
  const timeoutMs = options.timeoutMs ?? 5000
  const saveEndpoint = `https://web.archive.org/save/${targetUrl}`

  try {
    const res = await fetchImpl(saveEndpoint, {
      method: 'GET',
      headers: {
        'User-Agent': USER_AGENT
      },
      signal: AbortSignal.timeout(timeoutMs)
    })

    const contentLoc = res.headers?.get('content-location') || res.headers?.get('location')
    if (contentLoc) {
      if (contentLoc.startsWith('https://web.archive.org/')) return contentLoc
      if (contentLoc.startsWith('/web/')) return `https://web.archive.org${contentLoc}`
    }

    if (res.ok) {
      const iso = options.detectedAt || Temporal.Now.instant().toString()
      const stamp = iso.replace(/[-:T]/g, '').slice(0, 14)
      return `https://web.archive.org/web/${stamp}/${targetUrl}`
    }

    return null
  } catch {
    return null
  }
}
