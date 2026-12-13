import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { buildDist } from '../src/build.js'
import { VALID_CATEGORIES } from '../src/schema.js'

describe('static dist/ artifact builder', () => {
  it('generates complete dist/ static endpoints, feeds, snapshots, badges, and public assets', async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), 'drift-build-'))
    const publicDir = join(tempRoot, 'public')
    const distDir = join(tempRoot, 'dist')

    try {
      await import('node:fs/promises').then((fs) => fs.mkdir(publicDir, { recursive: true }))
      await writeFile(join(publicDir, 'index.html'), '<!doctype html><html></html>\n', 'utf8')
      await writeFile(join(publicDir, 'style.css'), 'body { margin: 0; }\n', 'utf8')
      await writeFile(join(publicDir, 'app.js'), 'console.log(1)\n', 'utf8')

      const targets = [
        {
          id: 'acme-pricing',
          vendor: 'Acme',
          group: 'cloud',
          title: 'Acme Pricing',
          category: 'pricing',
          url: 'https://acme.example/pricing',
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
          extractRootTag: 'main',
          minExpectedChars: 500,
          ignorePatterns: []
        }
      ]

      const eventId = '20261213-120000-acme-pricing-deadbeef'
      const event = {
        eventId,
        targetId: 'acme-pricing',
        vendor: 'Acme',
        title: 'Acme Pricing',
        category: 'pricing',
        sourceUrl: 'https://acme.example/pricing',
        detectedAt: '2026-12-13T12:00:00Z',
        previousSha256: '0000',
        currentSha256: 'deadbeef',
        stats: { additions: 1, deletions: 1 },
        riskTags: ['PRICING_QUOTA'],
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
            health: 'ok'
          }
        },
        changes: [
          {
            eventId,
            targetId: 'acme-pricing',
            vendor: 'Acme',
            title: 'Acme Pricing',
            category: 'pricing',
            sourceUrl: 'https://acme.example/pricing',
            detectedAt: '2026-12-13T12:00:00Z',
            previousSha256: '0000',
            currentSha256: 'deadbeef',
            stats: { additions: 1, deletions: 1 },
            riskTags: ['PRICING_QUOTA']
          }
        ],
        eventsById: { [eventId]: event },
        snapshotsById: { 'acme-pricing': '# Acme Pricing\n\nFree tier: 5 GB.\n' },
        updatedAt: '2026-12-13T12:00:00Z',
        nowInstant: Temporal.Instant.from('2026-12-13T12:00:00Z'),
        distDir,
        publicDir
      })

      assert.equal(result.targetCount, 2)
      assert.equal(result.changeCount, 1)
      assert.equal(result.snapshotCount, 1)

      assert.equal(await readFile(join(distDir, '.nojekyll'), 'utf8'), '')
      assert.equal(await readFile(join(distDir, 'CNAME'), 'utf8'), 'drift.codin.gg\n')
      assert.match(await readFile(join(distDir, 'index.html'), 'utf8'), /<!doctype html>/)

      const feedXml = await readFile(join(distDir, 'feed.xml'), 'utf8')
      assert.match(feedXml, /Acme Pricing/)

      for (const category of VALID_CATEGORIES) {
        const catFeed = await readFile(join(distDir, 'feeds', `${category}.xml`), 'utf8')
        assert.match(catFeed, /<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom">/)
      }

      const stateJson = JSON.parse(await readFile(join(distDir, 'api', 'v1', 'state.json'), 'utf8'))
      assert.equal(stateJson.targetCount, 2)
      assert.equal(stateJson.targets['acme-pricing'].sha256, 'deadbeef')

      const targetsJson = JSON.parse(await readFile(join(distDir, 'api', 'v1', 'targets.json'), 'utf8'))
      assert.equal(targetsJson.count, 2)
      assert.equal(targetsJson.targets[1].health, 'pending')

      const changesJson = JSON.parse(await readFile(join(distDir, 'api', 'v1', 'changes.json'), 'utf8'))
      assert.equal(changesJson.count, 1)

      const eventJson = JSON.parse(await readFile(join(distDir, 'api', 'v1', 'events', `${eventId}.json`), 'utf8'))
      assert.equal(eventJson.hunks.length, 1)

      assert.equal(
        await readFile(join(distDir, 'snapshots', 'acme-pricing.md'), 'utf8'),
        '# Acme Pricing\n\nFree tier: 5 GB.\n'
      )

      const badgeSvg = await readFile(join(distDir, 'badge', 'acme-pricing.svg'), 'utf8')
      assert.match(badgeSvg, /changed today/)
      const betaSvg = await readFile(join(distDir, 'badge', 'beta-tos.svg'), 'utf8')
      assert.match(betaSvg, /pending/)
    } finally {
      await rm(tempRoot, { recursive: true, force: true })
    }
  })
})
