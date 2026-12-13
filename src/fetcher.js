import { normalizeHtml } from './normalize.js'

export const USER_AGENT = 'Mozilla/5.0 (compatible; drift.codin.gg/0.1; +https://drift.codin.gg)'

const RETRYABLE_STATUSES = new Set([429, 502, 503, 504])

const BOT_INTERSTITIAL_RE = /(?:Just a moment\.\.\.|cf-browser-verification|Enable JavaScript and cookies to continue|Attention Required!\s*\|\s*Cloudflare)/i

function defaultSleep (ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Fetches and normalizes a single target URL with 15s timeout, 1 retry on 429/5xx/timeout,
 * and anti-flap validation against bot interstitials and truncated responses.
 * @param {{ id: string, url: string, extractRootTag?: string, minExpectedChars: number, ignorePatterns?: string[] }} target
 * @param {{ fetchImpl?: typeof fetch, sleepImpl?: (ms: number) => Promise<void>, timeoutMs?: number, retryBackoffMs?: number, normalizeFn?: typeof normalizeHtml }} [options]
 */
export async function fetchTarget (target, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const sleepImpl = options.sleepImpl || defaultSleep
  const timeoutMs = options.timeoutMs ?? 15000
  const retryBackoffMs = options.retryBackoffMs ?? 1500
  const normalizeFn = options.normalizeFn || normalizeHtml

  let lastStatus = 0
  let lastError = null

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt > 0) {
      await sleepImpl(retryBackoffMs)
    }

    let res
    try {
      res = await fetchImpl(target.url, {
        method: 'GET',
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9'
        },
        signal: AbortSignal.timeout(timeoutMs)
      })
    } catch (err) {
      lastStatus = 0
      lastError = err.message
      continue
    }

    lastStatus = res.status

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
        detail: `HTTP ${res.status}`
      }
    }

    const rawHtml = await res.text()
    const { markdown, sha256 } = normalizeFn(rawHtml, target)

    if (BOT_INTERSTITIAL_RE.test(rawHtml) && markdown.length < target.minExpectedChars * 1.5) {
      return {
        ok: false,
        targetId: target.id,
        reason: 'FETCH_DEGRADED',
        status: res.status,
        detail: 'BOT_INTERSTITIAL'
      }
    }

    if (markdown.length < target.minExpectedChars) {
      return {
        ok: false,
        targetId: target.id,
        reason: 'FETCH_DEGRADED',
        status: res.status,
        detail: `TOO_SHORT (${markdown.length} < ${target.minExpectedChars})`
      }
    }

    return {
      ok: true,
      targetId: target.id,
      status: 200,
      markdown,
      sha256,
      rawLength: rawHtml.length
    }
  }

  return {
    ok: false,
    targetId: target.id,
    reason: 'FETCH_DEGRADED',
    status: lastStatus,
    detail: lastError || 'FETCH_FAILED'
  }
}

/**
 * Fetches all targets using a bounded worker pool (concurrency=8) with per-hostname spacing (500ms).
 * @param {Array<{ id: string, url: string, extractRootTag?: string, minExpectedChars: number, ignorePatterns?: string[] }>} targets
 * @param {{ concurrency?: number, hostSpacingMs?: number, nowImpl?: () => number, sleepImpl?: (ms: number) => Promise<void>, fetchImpl?: typeof fetch, timeoutMs?: number, retryBackoffMs?: number }} [options]
 */
export async function fetchAllTargets (targets, options = {}) {
  if (!Array.isArray(targets) || targets.length === 0) {
    return []
  }

  const concurrency = Math.max(1, options.concurrency ?? 8)
  const hostSpacingMs = Math.max(0, options.hostSpacingMs ?? 500)
  const nowImpl = options.nowImpl || (() => Date.now())
  const sleepImpl = options.sleepImpl || defaultSleep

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
      results[idx] = await fetchTarget(target, { ...options, sleepImpl })
    }
  }

  const workerCount = Math.min(concurrency, targets.length)
  await Promise.all(Array.from({ length: workerCount }, () => worker()))
  return results
}
