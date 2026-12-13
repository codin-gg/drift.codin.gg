import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
  computeBadgeStatus,
  escapeXml,
  renderAtomFeed,
  renderBadgeSvg,
  renderJsonFeed,
  renderOpml,
  slugifyVendor
} from '../src/feeds.js'

describe('Atom 1.0, JSON Feed 1.1, OPML 2.0, and Temporal SVG badges', () => {
  it('escapes XML special characters and slugifies vendor names deterministically', () => {
    assert.equal(
      escapeXml('AT&T <Terms> "2026" \'v1\''),
      'AT&amp;T &lt;Terms&gt; &quot;2026&quot; &apos;v1&apos;'
    )
    assert.equal(escapeXml(null), '')
    assert.equal(slugifyVendor('Google Cloud'), 'google-cloud')
    assert.equal(slugifyVendor('Crypto.com'), 'crypto-com')
    assert.equal(slugifyVendor(''), 'vendor')
  })

  it('renders valid RFC 4287 Atom XML, JSON Feed 1.1, and OPML 2.0 subscription directory', () => {
    const sampleEvent = {
      eventId: '20261213-120000-acme-pricing-11223344',
      targetId: 'acme-pricing',
      vendor: 'Acme & Co',
      group: 'cloud',
      title: 'Pricing <Quotas>',
      category: 'pricing',
      sourceUrl: 'https://acme.example/pricing?a=1&b=2',
      detectedAt: '2026-12-13T12:00:00Z',
      stats: { additions: 1, deletions: 1 },
      riskTags: ['PRICING_QUOTA'],
      severity: 'critical',
      deltas: [{ summary: 'Quota/limit reduced: 10 GB -> 5 GB (-50%)' }],
      waybackUrl: 'https://web.archive.org/web/20261213120000/https://acme.example/pricing',
      prevEventSha256: '0000',
      eventSha256: 'ffff',
      hunks: [
        {
          oldStart: 4,
          oldLines: 3,
          newStart: 4,
          newLines: 3,
          lines: [
            { type: 'eq', value: '# Quotas' },
            { type: 'del', value: 'Free tier includes 10 GB.' },
            { type: 'add', value: 'Free tier includes 5 GB.' }
          ]
        }
      ]
    }

    const xml = renderAtomFeed({
      title: 'drift.codin.gg — Silent Policy & Quota Changes',
      feedPath: '/feed.xml',
      updatedAt: '2026-12-13T12:00:00Z',
      events: [sampleEvent]
    })

    assert.ok(xml.startsWith('<?xml version="1.0" encoding="utf-8"?>'))
    assert.ok(xml.includes('<id>https://drift.codin.gg/feed.xml</id>'))
    assert.ok(xml.includes('[CRITICAL] Acme &amp; Co'))
    assert.ok(xml.includes('Quota/limit reduced: 10 GB -&amp;gt; 5 GB (-50%)'))
    assert.ok(xml.includes('web.archive.org'))

    const jsonFeed = JSON.parse(renderJsonFeed({
      title: 'drift.codin.gg — JSON Feed',
      events: [sampleEvent]
    }))
    assert.equal(jsonFeed.version, 'https://jsonfeed.org/version/1.1')
    assert.equal(jsonFeed.items.length, 1)
    assert.equal(jsonFeed.items[0]._drift.severity, 'critical')
    assert.equal(jsonFeed.items[0]._drift.eventSha256, 'ffff')

    const opml = renderOpml({
      categories: ['pricing', 'tos'],
      riskTags: ['AI_TRAINING', 'PRICING_QUOTA'],
      vendors: [{ vendor: 'Acme & Co', slug: 'acme-co' }],
      updatedAt: '2026-12-13T12:00:00Z'
    })
    assert.ok(opml.includes('<opml version="2.0">'))
    assert.ok(opml.includes('https://drift.codin.gg/feeds/pricing.xml'))
    assert.ok(opml.includes('https://drift.codin.gg/feeds/risk/AI_TRAINING.xml'))
    assert.ok(opml.includes('https://drift.codin.gg/feeds/vendors/acme-co.xml'))
  })

  it('renders empty Atom feeds cleanly when zero events exist', () => {
    const xml = renderAtomFeed({
      title: 'Empty Feed',
      feedPath: 'feeds/tos.xml',
      events: [],
      updatedAt: '2026-12-13T00:00:00Z'
    })
    assert.ok(xml.includes('<id>https://drift.codin.gg/feeds/tos.xml</id>'))
    assert.ok(!xml.includes('<entry>'))
  })

  it('computes exact 24-hour elapsed-day badges via Temporal and distinguishes burn-in and degraded states', () => {
    // 10 minutes across UTC midnight must still report "changed today" (0 full 24h days), not "1d ago".
    const justAfterMidnight = Temporal.Instant.from('2026-12-14T00:05:00Z')
    assert.deepEqual(
      computeBadgeStatus({ health: 'ok', lastChangedAt: '2026-12-13T23:55:00Z' }, justAfterMidnight),
      { label: 'drift', statusText: 'changed today', colorHex: '#dc2626' }
    )

    const now = Temporal.Instant.from('2026-12-13T18:00:00Z')

    assert.deepEqual(
      computeBadgeStatus({ health: 'ok', lastChangedAt: '2026-12-11T10:00:00Z' }, now),
      { label: 'drift', statusText: 'changed 2d ago', colorHex: '#dc2626' }
    )
    assert.deepEqual(
      computeBadgeStatus({ health: 'ok', lastChangedAt: '2026-12-08T10:00:00Z' }, now),
      { label: 'drift', statusText: 'changed 5d ago', colorHex: '#d97706' }
    )
    assert.deepEqual(
      computeBadgeStatus({ health: 'ok', lastChangedAt: '2026-11-09T10:00:00Z' }, now),
      { label: 'drift', statusText: 'stable 34d', colorHex: '#16a34a' }
    )
    assert.deepEqual(
      computeBadgeStatus({ health: 'ok', firstSeenAt: '2026-12-10T10:00:00Z', lastChangedAt: null }, now),
      { label: 'drift', statusText: 'stable 3d', colorHex: '#475569' }
    )
    assert.deepEqual(
      computeBadgeStatus({ health: 'ok', firstSeenAt: '2026-12-01T10:00:00Z', lastChangedAt: null }, now),
      { label: 'drift', statusText: 'stable 12d', colorHex: '#16a34a' }
    )
    assert.deepEqual(
      computeBadgeStatus({ health: 'degraded', firstSeenAt: '2026-12-01T10:00:00Z' }, now),
      { label: 'drift', statusText: 'degraded', colorHex: '#b45309' }
    )
    assert.deepEqual(
      computeBadgeStatus({}, now),
      { label: 'drift', statusText: 'pending', colorHex: '#64748b' }
    )
    assert.deepEqual(
      computeBadgeStatus(undefined, now),
      { label: 'drift', statusText: 'pending', colorHex: '#64748b' }
    )

    const svg = renderBadgeSvg({ label: 'drift', statusText: 'changed 2d ago', colorHex: '#dc2626' })
    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'))
    assert.ok(svg.includes('aria-label="drift: changed 2d ago"'))
  })
})
