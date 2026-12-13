import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import {
  RISK_TAGS,
  buildBadgeMarkdown,
  filterDirectoryTargets,
  filterTimelineEvents,
  pairHunkLinesForSplit,
  parseRouteHash,
  resolveContextualFeed
} from '../public/ui-helpers.js'

describe('editorial frontend UI helpers and CSP invariants', () => {
  it('parses deep-link hashes (#event, #target, #directory) accurately', () => {
    assert.deepEqual(parseRouteHash(''), { view: null, eventId: null, targetId: null })
    assert.deepEqual(parseRouteHash('#directory'), { view: 'directory', eventId: null, targetId: null })
    assert.deepEqual(parseRouteHash('#timeline'), { view: 'timeline', eventId: null, targetId: null })
    assert.deepEqual(parseRouteHash('#event=evt-42'), { view: 'timeline', eventId: 'evt-42', targetId: null })
    assert.deepEqual(parseRouteHash('#target=cloudflare-kv'), { view: 'directory', eventId: null, targetId: 'cloudflare-kv' })
    assert.deepEqual(parseRouteHash('#unknown=1'), { view: null, eventId: null, targetId: null })
  })

  it('builds Markdown badge snippets and resolves contextual Atom feeds', () => {
    assert.equal(
      buildBadgeMarkdown('openai-enterprise-privacy', 'https://drift.codin.gg/'),
      '[![drift](https://drift.codin.gg/badge/openai-enterprise-privacy.svg)](https://drift.codin.gg/#target=openai-enterprise-privacy)'
    )
    assert.equal(RISK_TAGS.length, 7)

    assert.deepEqual(resolveContextualFeed({}), {
      href: './feed.xml',
      label: 'Atom /feed.xml'
    })
    assert.deepEqual(resolveContextualFeed({ category: 'pricing' }), {
      href: './feeds/pricing.xml',
      label: 'Category Feed (pricing)'
    })
    assert.deepEqual(resolveContextualFeed({ category: 'pricing', riskTag: 'AI_TRAINING' }), {
      href: './feeds/risk/AI_TRAINING.xml',
      label: 'Risk Feed (AI_TRAINING)'
    })
  })

  it('filters timeline events and directory targets across all dimensions', () => {
    const events = [
      {
        eventId: 'e1',
        targetId: 'cf-kv',
        vendor: 'Cloudflare',
        group: 'cloud',
        category: 'pricing',
        severity: 'critical',
        title: 'KV Quotas',
        riskTags: ['PRICING_QUOTA'],
        deltas: [{ summary: 'Quota reduced -50%' }]
      },
      {
        eventId: 'e2',
        targetId: 'xai-zdr',
        vendor: 'xAI',
        group: 'ai',
        category: 'ai-policy',
        severity: 'high',
        title: 'Grok ZDR',
        riskTags: ['AI_TRAINING', 'DATA_RETENTION'],
        deltas: []
      }
    ]

    assert.equal(filterTimelineEvents(events, { group: 'cloud' }).length, 1)
    assert.equal(filterTimelineEvents(events, { category: 'ai-policy' }).length, 1)
    assert.equal(filterTimelineEvents(events, { severity: 'critical' }).length, 1)
    assert.equal(filterTimelineEvents(events, { riskTag: 'DATA_RETENTION' }).length, 1)
    assert.equal(filterTimelineEvents(events, { search: '-50%' }).length, 1)

    const targets = [
      { id: 'cf-kv', vendor: 'Cloudflare', group: 'cloud', category: 'pricing', title: 'KV Limits', format: 'html' },
      { id: 'cohere-limits', vendor: 'Cohere', group: 'ai', category: 'pricing', title: 'Going Live', format: 'markdown' }
    ]
    assert.equal(filterDirectoryTargets(targets, { group: 'ai' }).length, 1)
    assert.equal(filterDirectoryTargets(targets, { search: 'markdown' }).length, 1)
    assert.equal(filterDirectoryTargets(targets, { category: 'tos' }).length, 0)
  })

  it('aligns del/add blocks row-by-row for side-by-side split diff view', () => {
    const rows = pairHunkLinesForSplit([
      { type: 'eq', value: 'Header', oldLine: 1, newLine: 1 },
      { type: 'del', value: 'Old A', oldLine: 2, newLine: null },
      { type: 'del', value: 'Old B', oldLine: 3, newLine: null },
      { type: 'add', value: 'New A', oldLine: null, newLine: 2 }
    ])

    assert.equal(rows.length, 3)
    assert.equal(rows[0].left.value, 'Header')
    assert.equal(rows[0].right.value, 'Header')
    assert.equal(rows[1].left.value, 'Old A')
    assert.equal(rows[1].right.value, 'New A')
    assert.equal(rows[2].left.value, 'Old B')
    assert.equal(rows[2].right, null)
  })

  it('enforces strict CSP, autodiscovery links, and zero inline styles/innerHTML across public/', async () => {
    const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8')
    const appJs = await readFile(new URL('../public/app.js', import.meta.url), 'utf8')

    assert.match(html, /Content-Security-Policy/)
    assert.ok(!html.includes('unsafe-inline'))
    assert.ok(!/\sstyle\s*=/.test(html))
    assert.ok(!/\son[a-z]+\s*=/.test(html))
    assert.match(html, /rel="icon" type="image\/svg\+xml" href="\/favicon\.svg"/)
    assert.match(html, /rel="alternate icon" type="image\/png" sizes="32x32" href="\/favicon-32x32\.png"/)
    assert.match(html, /application\/atom\+xml.*https:\/\/drift\.codin\.gg\/feed\.xml/)
    assert.match(html, /application\/feed\+json.*https:\/\/drift\.codin\.gg\/feed\.json/)

    assert.ok(!appJs.includes('.innerHTML'))
    assert.ok(!appJs.includes('.style.'))
  })
})
