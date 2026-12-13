import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
  computeBadgeStatus,
  escapeXml,
  renderAtomFeed,
  renderBadgeSvg
} from '../src/feeds.js'

describe('Atom 1.0 feed generator and Temporal SVG badges', () => {
  it('escapes XML special characters strictly', () => {
    assert.equal(
      escapeXml('AT&T <Terms> "2026" \'v1\''),
      'AT&amp;T &lt;Terms&gt; &quot;2026&quot; &apos;v1&apos;'
    )
    assert.equal(escapeXml(null), '')
  })

  it('renders valid RFC 4287 Atom XML with category tags and inline unified diff', () => {
    const xml = renderAtomFeed({
      title: 'drift.codin.gg — Silent Policy & Quota Changes',
      feedPath: '/feed.xml',
      updatedAt: '2026-12-13T12:00:00Z',
      events: [
        {
          eventId: '20261213-120000-acme-pricing-11223344',
          targetId: 'acme-pricing',
          vendor: 'Acme & Co',
          title: 'Pricing <Quotas>',
          category: 'pricing',
          sourceUrl: 'https://acme.example/pricing?a=1&b=2',
          detectedAt: '2026-12-13T12:00:00Z',
          stats: { additions: 1, deletions: 1 },
          riskTags: ['PRICING_QUOTA'],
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
      ]
    })

    assert.ok(xml.startsWith('<?xml version="1.0" encoding="utf-8"?>'))
    assert.ok(xml.includes('<feed xmlns="http://www.w3.org/2005/Atom">'))
    assert.ok(xml.includes('<id>https://drift.codin.gg/feed.xml</id>'))
    assert.ok(xml.includes('<id>urn:drift.codin.gg:event:20261213-120000-acme-pricing-11223344</id>'))
    assert.ok(xml.includes('<link href="https://drift.codin.gg/#event=20261213-120000-acme-pricing-11223344" rel="alternate" type="text/html"/>'))
    assert.ok(xml.includes('<category term="pricing"/>'))
    assert.ok(xml.includes('<category term="PRICING_QUOTA"/>'))
    assert.ok(xml.includes('Acme &amp; Co'))
    assert.ok(xml.includes('- Free tier includes 10 GB.'))
    assert.ok(xml.includes('+ Free tier includes 5 GB.'))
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

  it('computes elapsed-day badge status via Temporal and renders valid SVG', () => {
    const now = Temporal.Instant.from('2026-12-13T18:00:00Z')

    assert.deepEqual(
      computeBadgeStatus({ lastChangedAt: '2026-12-13T02:00:00Z' }, now),
      { label: 'drift', statusText: 'changed today', colorHex: '#dc2626' }
    )
    assert.deepEqual(
      computeBadgeStatus({ lastChangedAt: '2026-12-11T00:00:00Z' }, now),
      { label: 'drift', statusText: 'changed 2d ago', colorHex: '#dc2626' }
    )
    assert.deepEqual(
      computeBadgeStatus({ lastChangedAt: '2026-12-08T00:00:00Z' }, now),
      { label: 'drift', statusText: 'changed 5d ago', colorHex: '#d97706' }
    )
    assert.deepEqual(
      computeBadgeStatus({ lastChangedAt: '2026-11-09T00:00:00Z' }, now),
      { label: 'drift', statusText: 'stable 34d', colorHex: '#16a34a' }
    )
    assert.deepEqual(
      computeBadgeStatus({ firstSeenAt: '2026-12-01T00:00:00Z', lastChangedAt: null }, now),
      { label: 'drift', statusText: 'stable 12d', colorHex: '#16a34a' }
    )
    assert.deepEqual(
      computeBadgeStatus(undefined, now),
      { label: 'drift', statusText: 'pending', colorHex: '#64748b' }
    )

    const svg = renderBadgeSvg({ label: 'drift', statusText: 'changed 2d ago', colorHex: '#dc2626' })
    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'))
    assert.ok(svg.includes('aria-label="drift: changed 2d ago"'))
    assert.ok(svg.includes('#dc2626'))
  })
})
