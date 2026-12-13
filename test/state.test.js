import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_BASE_URL,
  MAX_EVENTS,
  fetchHistoricalEvents,
  fetchPreviousSnapshot,
  hydrateArchives,
  hydrateState
} from '../src/state.js'

describe('stateless live-site state and archive hydrator', () => {
  it('appends cache-busting query and hydrates state, historical events, and monthly archives', async () => {
    const requests = []
    const mockFetch = async (url, init) => {
      requests.push({ url, init })
      if (url.includes('/api/v1/state.json')) {
        return new Response(JSON.stringify({
          targets: {
            'acme-tos': { sha256: 'abc123', firstSeenAt: '2026-12-01T00:00:00Z' }
          }
        }), { status: 200 })
      }
      if (url.includes('/api/v1/changes.json')) {
        return new Response(JSON.stringify({
          changes: [
            { eventId: 'evt-1', targetId: 'acme-tos' },
            { eventId: 'evt-2', targetId: 'acme-tos' }
          ]
        }), { status: 200 })
      }
      if (url.includes('/api/v1/events/evt-1.json')) {
        return new Response(JSON.stringify({ eventId: 'evt-1', hunks: [] }), { status: 200 })
      }
      if (url.includes('/api/v1/events/evt-2.json')) {
        return new Response('Not found', { status: 404 })
      }
      if (url.includes('/api/v1/archive/index.json')) {
        return new Response(JSON.stringify({ months: ['2026-11'] }), { status: 200 })
      }
      if (url.includes('/api/v1/archive/2026-11.json')) {
        return new Response(JSON.stringify({ events: [{ eventId: 'evt-old' }] }), { status: 200 })
      }
      throw new Error(`Unexpected URL ${url}`)
    }

    const state = await hydrateState({
      fetchImpl: mockFetch,
      nowMs: 1700000000000
    })

    assert.equal(DEFAULT_BASE_URL, 'https://drift.codin.gg')
    assert.equal(MAX_EVENTS, 250)
    assert.equal(state.isColdStart, false)
    assert.equal(state.targetsState['acme-tos'].sha256, 'abc123')
    assert.equal(state.changes.length, 2)
    assert.deepEqual(state.eventsById['evt-1'], { eventId: 'evt-1', hunks: [] })
    assert.equal(state.eventsById['evt-2'], undefined)
    assert.deepEqual(state.archives, {
      months: ['2026-11'],
      shards: { '2026-11': [{ eventId: 'evt-old' }] }
    })

    assert.ok(requests[0].url.startsWith('https://drift.codin.gg/api/v1/state.json?cb=1700000000000'))
    assert.equal(requests[0].init.headers['Cache-Control'], 'no-cache')
  })

  it('enters cold-start mode cleanly on HTTP 404 for state.json', async () => {
    const state = await hydrateState({
      baseUrl: 'https://drift.codin.gg/',
      allowColdStart: false,
      fetchImpl: async () => new Response('Not Found', { status: 404 })
    })

    assert.deepEqual(state, {
      isColdStart: true,
      schemaVersion: null,
      targetsState: {},
      changes: [],
      eventsById: {},
      archives: { months: [], shards: {} },
      previousSnapshots: {}
    })
  })

  it('falls back to http:// when GitHub Pages custom-domain TLS cert is still provisioning (ERR_TLS_CERT_ALTNAME_INVALID)', async () => {
    const state = await hydrateState({
      baseUrl: 'https://drift.codin.gg',
      allowColdStart: false,
      hydrateArchives: false,
      fetchImpl: async (url) => {
        if (url.startsWith('https://')) {
          const err = new Error('fetch failed')
          err.cause = { code: 'ERR_TLS_CERT_ALTNAME_INVALID' }
          throw err
        }
        if (url.includes('state.json')) {
          return new Response(JSON.stringify({ schemaVersion: 2, targets: { a: { sha256: '123' } } }), { status: 200 })
        }
        return new Response(JSON.stringify({ changes: [] }), { status: 200 })
      }
    })

    assert.equal(state.isColdStart, false)
    assert.equal(state.schemaVersion, 2)
    assert.equal(state.targetsState.a.sha256, '123')
  })

  it('throws on 5xx or network failures unless allowColdStart is enabled', async () => {
    await assert.rejects(
      () => hydrateState({
        allowColdStart: false,
        fetchImpl: async () => new Response('Error', { status: 503 })
      }),
      /HTTP 503/
    )

    await assert.rejects(
      () => hydrateState({
        allowColdStart: false,
        fetchImpl: async () => { throw new Error('ECONNREFUSED') }
      }),
      /ECONNREFUSED/
    )

    const offlineCold = await hydrateState({
      allowColdStart: true,
      fetchImpl: async () => { throw new Error('ENOTFOUND') }
    })
    assert.equal(offlineCold.isColdStart, true)

    const serverErrCold = await hydrateState({
      allowColdStart: true,
      fetchImpl: async () => new Response('Bad Gateway', { status: 502 })
    })
    assert.equal(serverErrCold.isColdStart, true)
  })

  it('handles missing or degraded changes.json and archive index 404s', async () => {
    const res404Changes = await hydrateState({
      allowColdStart: false,
      fetchImpl: async (url) => {
        if (url.includes('state.json')) return new Response(JSON.stringify({ targets: {} }), { status: 200 })
        return new Response('Missing', { status: 404 })
      }
    })
    assert.deepEqual(res404Changes.changes, [])
    assert.deepEqual(res404Changes.archives, { months: [], shards: {} })

    await assert.rejects(
      () => hydrateState({
        allowColdStart: false,
        fetchImpl: async (url) => {
          if (url.includes('state.json')) return new Response(JSON.stringify({ targets: {} }), { status: 200 })
          return new Response('Err', { status: 500 })
        }
      }),
      /HTTP 500/
    )

    const noEvents = await hydrateState({
      hydrateEvents: false,
      hydrateArchives: false,
      allowColdStart: true,
      fetchImpl: async (url) => {
        if (url.includes('state.json')) return new Response(JSON.stringify({ targets: {} }), { status: 200 })
        throw new Error('changes timeout')
      }
    })
    assert.deepEqual(noEvents.eventsById, {})
    assert.deepEqual(noEvents.archives, { months: [], shards: {} })
  })

  it('retries historical event fetches and refuses to silently orphan events when allowColdStart is false', async () => {
    assert.deepEqual(await fetchHistoricalEvents([]), {})

    let e1Attempts = 0
    const recovered = await fetchHistoricalEvents(['e1'], {
      allowColdStart: false,
      retryBackoffMs: 1,
      fetchImpl: async () => {
        e1Attempts += 1
        if (e1Attempts === 1) return new Response('Bad Gateway', { status: 502 })
        return new Response(JSON.stringify({ eventId: 'e1' }), { status: 200 })
      }
    })
    assert.equal(e1Attempts, 2)
    assert.deepEqual(recovered, { e1: { eventId: 'e1' } })

    await assert.rejects(
      () => fetchHistoricalEvents(['e2'], {
        allowColdStart: false,
        retryBackoffMs: 1,
        sleepImpl: async () => {},
        fetchImpl: async () => new Response('Service Unavailable', { status: 503 })
      }),
      /Failed to hydrate historical event e2/
    )

    await assert.rejects(
      () => hydrateArchives({
        allowColdStart: false,
        retryBackoffMs: 1,
        sleepImpl: async () => {},
        fetchImpl: async () => new Response('Forbidden', { status: 403 })
      }),
      /Failed to hydrate archive index/
    )
  })

  it('fetches previous markdown snapshots and tolerates 404 or network failures', async () => {
    const okText = await fetchPreviousSnapshot('cloudflare-kv', {
      nowMs: 42,
      fetchImpl: async (url) => {
        assert.ok(url.endsWith('/snapshots/cloudflare-kv.md?cb=42'))
        return new Response('# Snapshot\n', { status: 200 })
      }
    })
    assert.equal(okText, '# Snapshot\n')

    const missing = await fetchPreviousSnapshot('missing', {
      fetchImpl: async () => new Response('No', { status: 404 })
    })
    assert.equal(missing, null)

    const failed = await fetchPreviousSnapshot('err', {
      fetchImpl: async () => { throw new Error('timeout') }
    })
    assert.equal(failed, null)
  })
})
