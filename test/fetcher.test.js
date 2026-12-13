import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { USER_AGENT, fetchAllTargets, fetchTarget } from '../src/fetcher.js'

const LONG_BODY = 'These Terms of Service govern your use of the API platform. '.repeat(25)
const VALID_HTML = `<main><h1>Terms</h1><p>${LONG_BODY}</p></main>`

function makeTarget (overrides = {}) {
  return {
    id: 'acme-tos',
    url: 'https://acme.example/terms',
    format: 'html',
    fallbackUrl: null,
    fallbackFormat: null,
    extractRootTag: 'main',
    minExpectedChars: 250,
    ignorePatterns: [],
    ...overrides
  }
}

describe('bounded upstream fetch pool, ETag 304 caching, and fallback failover', () => {
  it('fetches and normalizes a valid 200 HTML response with honest User-Agent and ETag capture', async () => {
    let seenHeaders = null
    const result = await fetchTarget(makeTarget(), {
      fetchImpl: async (_url, init) => {
        seenHeaders = init.headers
        return new Response(VALID_HTML, {
          status: 200,
          headers: { ETag: '"v1-etag"', 'Last-Modified': 'Sun, 13 Dec 2026 12:00:00 GMT' }
        })
      }
    })

    assert.equal(result.ok, true)
    assert.equal(result.notModified, false)
    assert.equal(result.status, 200)
    assert.equal(result.etag, '"v1-etag"')
    assert.equal(result.lastModified, 'Sun, 13 Dec 2026 12:00:00 GMT')
    assert.equal(seenHeaders['User-Agent'], USER_AGENT)
    assert.match(result.sha256, /^[a-f0-9]{64}$/)
    assert.ok(result.markdown.length >= 250)
  })

  it('sends If-None-Match / If-Modified-Since and short-circuits HTTP 304 Not Modified', async () => {
    let reqHeaders = null
    const result = await fetchTarget(makeTarget(), {
      previousState: {
        sha256: 'abc123',
        etag: '"etag-42"',
        lastModified: 'Sun, 13 Dec 2026 00:00:00 GMT'
      },
      fetchImpl: async (_url, init) => {
        reqHeaders = init.headers
        return new Response(null, { status: 304 })
      }
    })

    assert.equal(reqHeaders['If-None-Match'], '"etag-42"')
    assert.equal(reqHeaders['If-Modified-Since'], 'Sun, 13 Dec 2026 00:00:00 GMT')
    assert.equal(result.ok, true)
    assert.equal(result.notModified, true)
    assert.equal(result.status, 304)
    assert.equal(result.etag, '"etag-42"')
  })

  it('fails over automatically to fallbackUrl (including markdown/json formats) when primary degrades', async () => {
    const mdBody = `# Rate Limits\n\n${LONG_BODY}`
    const target = makeTarget({
      url: 'https://acme.example/spa-terms',
      fallbackUrl: 'https://acme.example/terms.md'
    })

    const res = await fetchTarget(target, {
      fetchImpl: async (url) => {
        if (url.endsWith('/spa-terms')) {
          return new Response('<main>Loading...</main>', { status: 200 })
        }
        return new Response(mdBody, { status: 200 })
      }
    })

    assert.equal(res.ok, true)
    assert.equal(res.usedFallback, true)
    assert.equal(res.format, 'markdown')
    assert.equal(res.resolvedUrl, 'https://acme.example/terms.md')
    assert.match(res.primaryFailure, /^TOO_SHORT/)

    const bothFail = await fetchTarget(target, {
      fetchImpl: async () => new Response('Forbidden', { status: 403 })
    })
    assert.equal(bothFail.ok, false)
    assert.equal(bothFail.usedFallback, false)
    assert.equal(bothFail.fallbackFailure, 'HTTP 403')

    const badJson = await fetchTarget(makeTarget({ format: 'json', url: 'https://acme.example/spec.json' }), {
      fetchImpl: async () => new Response('{corrupt-json', { status: 200 })
    })
    assert.equal(badJson.ok, false)
    assert.match(badJson.detail, /^PARSE_ERROR/)
  })

  it('retries once on 429, 503, or network timeout and succeeds on second attempt', async () => {
    const sleeps = []
    let calls = 0

    const result = await fetchTarget(makeTarget(), {
      retryBackoffMs: 1500,
      sleepImpl: async (ms) => { sleeps.push(ms) },
      fetchImpl: async () => {
        calls += 1
        if (calls === 1) return new Response('Rate limited', { status: 429 })
        return new Response(VALID_HTML, { status: 200 })
      }
    })

    assert.equal(result.ok, true)
    assert.equal(calls, 2)
    assert.deepEqual(sleeps, [1500])

    let retryCalls = 0
    const defaultSleepRes = await fetchTarget(makeTarget(), {
      retryBackoffMs: 1,
      fetchImpl: async () => {
        retryCalls += 1
        if (retryCalls === 1) return new Response('Busy', { status: 503 })
        return new Response(VALID_HTML, { status: 200 })
      }
    })
    assert.equal(defaultSleepRes.ok, true)

    let netCalls = 0
    const netResult = await fetchTarget(makeTarget(), {
      retryBackoffMs: 50,
      sleepImpl: async () => {},
      fetchImpl: async () => {
        netCalls += 1
        throw new Error('Request timed out')
      }
    })
    assert.equal(netCalls, 2)
    assert.equal(netResult.ok, false)
    assert.equal(netResult.reason, 'FETCH_DEGRADED')
    assert.equal(netResult.detail, 'Request timed out')
  })

  it('does not retry on non-retryable 403/404 and rejects bot interstitials and short stubs', async () => {
    let calls = 0
    const result = await fetchTarget(makeTarget(), {
      sleepImpl: async () => { throw new Error('Should not sleep') },
      fetchImpl: async () => {
        calls += 1
        return new Response('Forbidden', { status: 403 })
      }
    })

    assert.equal(calls, 1)
    assert.equal(result.ok, false)
    assert.equal(result.status, 403)

    const challenge = '<main><title>Just a moment...</title><p>Enable JavaScript and cookies to continue.</p></main>'
    const botRes = await fetchTarget(makeTarget({ minExpectedChars: 200 }), {
      fetchImpl: async () => new Response(challenge, { status: 200 })
    })
    assert.equal(botRes.ok, false)
    assert.equal(botRes.detail, 'BOT_INTERSTITIAL')
  })

  it('enforces bounded concurrency (<= 8) and 500ms per-hostname spacing', async () => {
    assert.deepEqual(await fetchAllTargets([]), [])

    let active = 0
    let maxActive = 0
    const sleeps = []
    let virtualNow = 1000

    const targets = [
      makeTarget({ id: 'gh-1', url: 'https://docs.github.com/a' }),
      makeTarget({ id: 'gh-2', url: 'https://docs.github.com/b' }),
      makeTarget({ id: 'gh-3', url: 'https://docs.github.com/c' }),
      ...Array.from({ length: 10 }, (_, i) => makeTarget({
        id: `other-${i}`,
        url: `https://host-${i}.example/tos`
      }))
    ]

    const results = await fetchAllTargets(targets, {
      concurrency: 8,
      hostSpacingMs: 500,
      nowImpl: () => virtualNow,
      sleepImpl: async (ms) => {
        sleeps.push(ms)
        virtualNow += ms
      },
      fetchImpl: async () => {
        active += 1
        maxActive = Math.max(maxActive, active)
        await new Promise((resolve) => setTimeout(resolve, 5))
        active -= 1
        return new Response(VALID_HTML, { status: 200 })
      }
    })

    assert.equal(results.length, 13)
    assert.ok(results.every((r) => r.ok))
    assert.ok(maxActive <= 8)
    assert.ok(sleeps.filter((ms) => ms === 500).length >= 2)
  })
})
