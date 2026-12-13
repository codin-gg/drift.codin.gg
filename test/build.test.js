import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { buildDist } from '../src/build.js'
import { VALID_CATEGORIES } from '../src/schema.js'
import { RISK_PATTERNS } from '../src/classify.js'

describe('static dist/ artifact builder v2', () => {
  it('generates Atom, JSON Feed, OPML, category/risk/vendor feeds, monthly archives, snapshots, and badges', async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), 'drift-build-'))
    const publicDir = join(tempRoot, 'public')
    const distDir = join(tempRoot, 'dist')

    try {
      await mkdir(publicDir, { recursive: true })
      await writeFile(join(publicDir, 'index.html'), '<!doctype html><html></html>\n', 'utf8')
      await writeFile(join(publicDir, 'style.css'), 'body { margin: 0; }\n', 'utf8')
      await writeFile(join(publicDir, 'app.js'), 'console.log(1)\n', 'utf8')
      await writeFile(join(publicDir, 'ui-helpers.js'), 'export const x = 1\n', 'utf8')

      const targets = [
        {
          id: 'acme-pricing',
          vendor: 'Acme Cloud',
          group: 'cloud',
          title: 'Acme Pricing',
          category: 'pricing',
          url: 'https://acme.example/pricing',
          format: 'html',
          extractRootTag: 'main',
          minExpectedChars: 500,
          ignorePatterns: []
        },
        {
          id: 'beta-tos',
          vendor: 'Beta',
          group: 'saas',
          title: 'Beta ToS',
          category: 'tos',
          url: 'https://beta.example/tos',
          format: 'markdown',
          extractRootTag: 'main',
          minExpectedChars: 500,
          ignorePatterns: []
        }
      ]

      const eventId = '20261213-120000-acme-pricing-deadbeef'
      const event = {
        eventId,
        targetId: 'acme-pricing',
        vendor: 'Acme Cloud',
        group: 'cloud',
        title: 'Acme Pricing',
        category: 'pricing',
        sourceUrl: 'https://acme.example/pricing',
        detectedAt: '2026-12-13T12:00:00Z',
        previousSha256: '0000',
        currentSha256: 'deadbeef',
        stats: { additions: 1, deletions: 1 },
        riskTags: ['PRICING_QUOTA'],
        severity: 'critical',
        deltas: [{ summary: 'Quota/limit reduced: 10 GB -> 5 GB (-50%)' }],
        hunks: [
          {
            oldStart: 1,
            oldLines: 1,
            newStart: 1,
            newLines: 1,
            lines: [
              { type: 'del', value: 'Free tier: 10 GB.' },
              { type: 'add', value: 'Free tier: 5 GB.' }
            ]
          }
        ]
      }

      const result = await buildDist({
        targets,
        targetsState: {
          'acme-pricing': {
            sha256: 'deadbeef',
            firstSeenAt: '2026-12-01T00:00:00Z',
            lastCheckedAt: '2026-12-13T12:00:00Z',
            lastChangedAt: '2026-12-13T12:00:00Z',
            health: 'ok',
            lastHttpStatus: 200
          }
        },
        changes: [
          {
            eventId,
            targetId: 'acme-pricing',
            vendor: 'Acme Cloud',
            group: 'cloud',
            title: 'Acme Pricing',
            category: 'pricing',
            sourceUrl: 'https://acme.example/pricing',
            detectedAt: '2026-12-13T12:00:00Z',
            previousSha256: '0000',
            currentSha256: 'deadbeef',
            stats: { additions: 1, deletions: 1 },
            riskTags: ['PRICING_QUOTA'],
            severity: 'critical'
          }
        ],
        eventsById: { [eventId]: event },
        archives: {
          months: ['2026-11'],
          shards: { '2026-11': [{ eventId: 'archived-1', detectedAt: '2026-11-15T00:00:00Z' }] }
        },
        snapshotsById: { 'acme-pricing': '# Acme Pricing\n\nFree tier: 5 GB.\n' },
        updatedAt: '2026-12-13T12:00:00Z',
        nowInstant: Temporal.Instant.from('2026-12-13T12:00:00Z'),
        distDir,
        publicDir
      })

      assert.equal(result.targetCount, 2)
      assert.equal(result.changeCount, 1)
      assert.equal(result.archiveMonthCount, 1)
      assert.equal(result.vendorFeedCount, 2)
      assert.equal(result.snapshotCount, 1)

      assert.equal(await readFile(join(distDir, '.nojekyll'), 'utf8'), '')
      assert.equal(await readFile(join(distDir, 'CNAME'), 'utf8'), 'drift.codin.gg\n')
      assert.match(await readFile(join(distDir, 'ui-helpers.js'), 'utf8'), /export const x/)

      assert.match(await readFile(join(distDir, 'feed.xml'), 'utf8'), /Acme Pricing/)
      const feedJson = JSON.parse(await readFile(join(distDir, 'feed.json'), 'utf8'))
      assert.equal(feedJson.items.length, 1)

      assert.match(await readFile(join(distDir, 'feeds', 'drift.opml'), 'utf8'), /acme-cloud\.xml/)
      assert.match(await readFile(join(distDir, 'feeds', 'vendors', 'acme-cloud.xml'), 'utf8'), /Acme Pricing/)

      for (const category of VALID_CATEGORIES) {
        const catFeed = await readFile(join(distDir, 'feeds', `${category}.xml`), 'utf8')
        assert.match(catFeed, /<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom">/)
      }

      for (const riskTag of Object.keys(RISK_PATTERNS)) {
        const riskFeed = await readFile(join(distDir, 'feeds', 'risk', `${riskTag}.xml`), 'utf8')
        assert.match(riskFeed, /<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom">/)
      }

      const archiveIdx = JSON.parse(await readFile(join(distDir, 'api', 'v1', 'archive', 'index.json'), 'utf8'))
      assert.deepEqual(archiveIdx.months, ['2026-11'])
      const novShard = JSON.parse(await readFile(join(distDir, 'api', 'v1', 'archive', '2026-11.json'), 'utf8'))
      assert.equal(novShard.count, 1)

      const targetsJson = JSON.parse(await readFile(join(distDir, 'api', 'v1', 'targets.json'), 'utf8'))
      assert.equal(targetsJson.targets[0].vendorSlug, 'acme-cloud')
      assert.equal(targetsJson.targets[0].lastHttpStatus, 200)
    } finally {
      await rm(tempRoot, { recursive: true, force: true })
    }
  })
})
