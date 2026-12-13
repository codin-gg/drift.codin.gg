import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
  GENESIS_EVENT_HASH,
  archiveToWayback,
  computeEventHash,
  verifyEventChain
} from '../src/archiver.js'

describe('Merkle event hash chain and Wayback Machine archiver', () => {
  it('computes deterministic hash-chained events and detects tampering', () => {
    assert.deepEqual(verifyEventChain([]), { valid: true, checked: 0, brokenEventId: null })

    const evt1 = {
      eventId: '20261201-000000-acme-11111111',
      targetId: 'acme',
      detectedAt: '2026-12-01T00:00:00Z',
      previousSha256: 'aaa',
      currentSha256: 'bbb',
      stats: { additions: 2, deletions: 1 },
      prevEventSha256: GENESIS_EVENT_HASH
    }
    evt1.eventSha256 = computeEventHash(evt1, GENESIS_EVENT_HASH)

    const evt2 = {
      eventId: '20261213-120000-acme-22222222',
      targetId: 'acme',
      detectedAt: '2026-12-13T12:00:00Z',
      previousSha256: 'bbb',
      currentSha256: 'ccc',
      stats: { additions: 1, deletions: 1 },
      prevEventSha256: evt1.eventSha256
    }
    evt2.eventSha256 = computeEventHash(evt2, evt1.eventSha256)

    // Validates both newest-first and oldest-first ordering.
    assert.deepEqual(verifyEventChain([evt2, evt1]), {
      valid: true,
      checked: 2,
      brokenEventId: null
    })
    assert.deepEqual(verifyEventChain([evt1, evt2]), {
      valid: true,
      checked: 2,
      brokenEventId: null
    })

    // Detect payload mutation.
    const tampered = { ...evt2, stats: { additions: 99, deletions: 1 } }
    assert.deepEqual(verifyEventChain([tampered, evt1]), {
      valid: false,
      checked: 2,
      brokenEventId: evt2.eventId
    })

    // Detect broken prevEventSha256 link or missing eventSha256.
    assert.equal(verifyEventChain([{ ...evt2, prevEventSha256: 'bad' }, evt1]).valid, false)
    assert.equal(verifyEventChain([{ ...evt1, eventSha256: undefined }]).valid, false)
  })

  it('captures Wayback Machine archive URLs and degrades to null safely on failures', async () => {
    assert.equal(await archiveToWayback('https://acme.example', { enabled: false }), null)

    const fromHeader = await archiveToWayback('https://acme.example/tos', {
      enabled: true,
      fetchImpl: async () => new Response('Saved', {
        status: 200,
        headers: { 'Content-Location': '/web/20261214001000/https://acme.example/tos' }
      })
    })
    assert.equal(fromHeader, 'https://web.archive.org/web/20261214001000/https://acme.example/tos')

    const fromFullLoc = await archiveToWayback('https://acme.example/tos', {
      enabled: true,
      fetchImpl: async () => new Response('Saved', {
        status: 200,
        headers: { Location: 'https://web.archive.org/web/20261214001000/https://acme.example/tos' }
      })
    })
    assert.equal(fromFullLoc, 'https://web.archive.org/web/20261214001000/https://acme.example/tos')

    const fallbackStamp = await archiveToWayback('https://acme.example/tos', {
      enabled: true,
      detectedAt: '2026-12-14T00:15:30Z',
      fetchImpl: async () => new Response('OK', { status: 200 })
    })
    assert.equal(fallbackStamp, 'https://web.archive.org/web/20261214001530/https://acme.example/tos')

    const rateLimited = await archiveToWayback('https://acme.example/tos', {
      enabled: true,
      fetchImpl: async () => new Response('Too Many Requests', { status: 429 })
    })
    assert.equal(rateLimited, null)

    const timedOut = await archiveToWayback('https://acme.example/tos', {
      enabled: true,
      fetchImpl: async () => { throw new Error('AbortError') }
    })
    assert.equal(timedOut, null)
  })
})
