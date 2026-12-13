import { normalizeContent } from './normalize.js'
import { inferFormatFromUrl } from './schema.js'

export const USER_AGENT = 'Mozilla/5.0 (compatible; drift.codin.gg/0.2; +https://drift.codin.gg)'

const RETRYABLE_STATUSES = new Set([429, 502, 503, 504])

const BOT_INTERSTITIAL_RE = /(?:Just a moment\.\.\.|cf-browser-verification|Enable JavaScript and cookies to continue|Attention Required!\s*\|\s*Cloudflare)/i

function defaultSleep (ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function acceptHeaderForFormat (format) {
  if (format === 'markdown') {
    return 'text/markdown,text/plain;q=0.95,text/html;q=0.5'
  }
  if (format === 'json' || format === 'openapi') {
    return 'application/json,text/plain;q=0.9'
  }
  return 'text/html,application/xhtml+xml,text/plain;q=0.9'
}

async function fetchSingleCandidate (target, candidateUrl, candidateFormat, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const sleepImpl = options.sleepImpl || defaultSleep
  const timeoutMs = options.timeoutMs ?? 15000
  const retryBackoffMs = options.retryBackoffMs ?? 1500
  const normalizeFn = options.normalizeFn || normalizeContent
  const previousState = options.previousState || null

  const canUseConditional = Boolean(
    previousState?.sha256 &&
    (!previousState.resolvedUrl || previousState.resolvedUrl === candidateUrl) &&
    (previousState.etag || previousState.lastModified)
  )

  const headers = {
    'User-Agent': USER_AGENT,
    Accept: acceptHeaderForFormat(candidateFormat)
  }

  if (canUseConditional) {
    if (previousState.etag) headers['If-None-Match'] = previousState.etag
    if (previousState.lastModified) headers['If-Modified-Since'] = previousState.lastModified
  }

  let lastStatus = 0
  let lastError = null

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt > 0) {
      await sleepImpl(retryBackoffMs)
    }

    let res
    try {
      res = await fetchImpl(candidateUrl, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(timeoutMs)
      })
    } catch (err) {
      lastStatus = 0
      lastError = err.message
      continue
    }

    lastStatus = res.status

    if (canUseConditional && res.status === 304) {
      return {
        ok: true,
        notModified: true,
        targetId: target.id,
        status: 304,
        resolvedUrl: candidateUrl,
        format: candidateFormat,
        etag: res.headers?.get('etag') || previousState.etag || null,
        lastModified: res.headers?.get('last-modified') || previousState.lastModified || null
      }
    }

    if (RETRYABLE_STATUSES.has(res.status)) {
      lastError = `HTTP ${res.status}`
      continue
    }

    if (res.status !== 200) {
      return {
        ok: false,
        targetId: target.id,
        reason: 'FETCH_DEGRADED',
        status: res.status,
        resolvedUrl: candidateUrl,
        detail: `HTTP ${res.status}`
      }
    }

    const rawBody = await res.text()
    let normalized
    try {
      normalized = normalizeFn(rawBody, { ...target, url: candidateUrl, format: candidateFormat })
    } catch (err) {
      return {
        ok: false,
        targetId: target.id,
        reason: 'FETCH_DEGRADED',
        status: res.status,
        resolvedUrl: candidateUrl,
        detail: `PARSE_ERROR (${err.message})`
      }
    }

    const { markdown, sha256 } = normalized

    if (BOT_INTERSTITIAL_RE.test(rawBody) && markdown.length < target.minExpectedChars * 1.5) {
      return {
        ok: false,
        targetId: target.id,
        reason: 'FETCH_DEGRADED',
        status: res.status,
        resolvedUrl: candidateUrl,
        detail: 'BOT_INTERSTITIAL'
      }
    }

    if (markdown.length < target.minExpectedChars) {
      return {
        ok: false,
        targetId: target.id,
        reason: 'FETCH_DEGRADED',
        status: res.status,
        resolvedUrl: candidateUrl,
        detail: `TOO_SHORT (${markdown.length} < ${target.minExpectedChars})`
      }
    }

    return {
      ok: true,
      notModified: false,
      targetId: target.id,
      status: 200,
      resolvedUrl: candidateUrl,
      format: candidateFormat,
      etag: res.headers?.get('etag') || null,
      lastModified: res.headers?.get('last-modified') || null,
      markdown,
      sha256,
      rawLength: rawBody.length
    }
  }

  return {
    ok: false,
    targetId: target.id,
    reason: 'FETCH_DEGRADED',
    status: lastStatus,
    resolvedUrl: candidateUrl,
    detail: lastError || 'FETCH_FAILED'
  }
}

/**
 * Fetches and normalizes a single target URL with conditional ETag/304 support,
 * 1 retry on 429/5xx/timeout, automatic fallbackUrl failover, and anti-flap guards.
 * @param {{ id: string, url: string, format?: string, fallbackUrl?: string | null, fallbackFormat?: string | null, extractRootTag?: string, minExpectedChars: number, ignorePatterns?: string[] }} target
 * @param {object} [options]
 */
export async function fetchTarget (target, options = {}) {
  const primaryFormat = target.format || 'html'
  const primaryResult = await fetchSingleCandidate(target, target.url, primaryFormat, options)

  if (primaryResult.ok || !target.fallbackUrl) {
    return { ...primaryResult, usedFallback: false }
  }

  const fallbackFormat = target.fallbackFormat || inferFormatFromUrl(target.fallbackUrl, primaryFormat)
  const fallbackResult = await fetchSingleCandidate(target, target.fallbackUrl, fallbackFormat, options)
  if (fallbackResult.ok) {
    return {
      ...fallbackResult,
      usedFallback: true,
      primaryFailure: primaryResult.detail
    }
  }

  return {
    ...primaryResult,
    usedFallback: false,
    fallbackFailure: fallbackResult.detail
  }
}

/**
 * Fetches all targets using a bounded worker pool (concurrency=8) with per-hostname spacing (500ms).
 * @param {object[]} targets
 * @param {object} [options]
 */
export async function fetchAllTargets (targets, options = {}) {
  if (!Array.isArray(targets) || targets.length === 0) {
    return []
  }

  const concurrency = Math.max(1, options.concurrency ?? 8)
  const hostSpacingMs = Math.max(0, options.hostSpacingMs ?? 500)
  const nowImpl = options.nowImpl || Date.now
  const sleepImpl = options.sleepImpl || defaultSleep
  const targetsState = options.targetsState || null

  const results = new Array(targets.length)
  const nextHostSlot = new Map()
  let cursor = 0

  async function reserveHostSlot (urlString) {
    if (hostSpacingMs === 0) return
    const hostname = new URL(urlString).hostname.toLowerCase()
    const prevReady = nextHostSlot.get(hostname) ?? 0
    const now = nowImpl()
    const scheduled = Math.max(now, prevReady)
    nextHostSlot.set(hostname, scheduled + hostSpacingMs)
    const waitMs = scheduled - now
    if (waitMs > 0) {
      await sleepImpl(waitMs)
    }
  }

  async function worker () {
    while (cursor < targets.length) {
      const idx = cursor
      cursor += 1
      const target = targets[idx]
      await reserveHostSlot(target.url)
      results[idx] = await fetchTarget(target, {
        ...options,
        sleepImpl,
        previousState: options.previousState ?? targetsState?.[target.id] ?? null
      })
    }
  }

  const workerCount = Math.min(concurrency, targets.length)
  await Promise.all(Array.from({ length: workerCount }, () => worker()))
  return results
}
