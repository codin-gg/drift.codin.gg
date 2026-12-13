import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createEventId, runCli, runPipeline } from '../src/runner.js'
import { verifyEventChain } from '../src/archiver.js'
import {
  parseVerifyArgs,
  renderVerifyMarkdownSummary,
  runVerifyCli,
  verifyTargets
} from '../src/verify.js'

function sha256 (text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function makeTarget (id, overrides = {}) {
  return {
    id,
    vendor: `Vendor-${id}`,
    group: 'cloud',
    title: `Title-${id}`,
    category: 'pricing',
    url: `https://${id}.example/pricing`,
    format: 'html',
    fallbackUrl: null,
    fallbackFormat: null,
    extractRootTag: 'main',
    minExpectedChars: 200,
    ignorePatterns: [],
    ...overrides
  }
}

describe('pipeline runner v2 and verify CLI', () => {
  it('handles cold start silently, integrates default state/fetcher wiring, and writes GITHUB_OUTPUT', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'drift-runner-cold-'))
    const targetsDir = join(tempDir, 'targets')
    const ghOut = join(tempDir, 'github_output.txt')
    const distDir = join(tempDir, 'dist')

    try {
      await import('node:fs/promises').then((fs) => fs.mkdir(targetsDir, { recursive: true }))
      const t1 = makeTarget('t1')
      const t2 = makeTarget('t2')
      await writeFile(join(targetsDir, 'test.json'), JSON.stringify({ targets: [t1, t2] }), 'utf8')
      await writeFile(ghOut, '', 'utf8')

      const body1 = 'Free tier includes 100,000 requests per month. '.repeat(10)

      // Exercise real hydrateState + fetchAllTargets wiring via injected mock fetchImpl.
      const res = await runPipeline({
        targetsDir,
        baseUrl: 'https://drift.example',
        nowInstant: Temporal.Instant.from('2026-12-13T10:00:00Z'),
        githubOutputPath: ghOut,
        distDir,
        publicDir: join(tempDir, 'missing-public'),
        sleepImpl: async () => {},
        hostSpacingMs: 0,
        retryBackoffMs: 1,
        fetchImpl: async (url) => {
          if (url.startsWith('https://drift.example/api/v1/state.json')) {
            return new Response('Not Found', { status: 404 })
          }
          if (url.includes('t1.example')) {
            return new Response(`<main><p>${body1}</p></main>`, {
              status: 200,
              headers: { ETag: '"t1-v1"' }
            })
          }
          return new Response('Unavailable', { status: 503 })
        }
      })

      assert.equal(res.shouldDeploy, true)
      assert.equal(res.baselineAdded, true)
      assert.equal(res.driftDetected, false)
      assert.equal(res.newEvents.length, 0)
      assert.equal(res.targetsState.t1.health, 'ok')
      assert.equal(res.targetsState.t1.etag, '"t1-v1"')
      assert.equal(res.targetsState.t2.health, 'degraded')
      assert.equal(res.targetsState.t2.lastHttpStatus, 503)
      assert.equal(res.targetsState.t2.consecutiveFailures, 1)

      const outText = await readFile(ghOut, 'utf8')
      assert.equal(outText, 'should_deploy=true\ndrift_count=0\n')
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('reconciles degraded telemetry, HTTP 304 Not Modified, genuine drift with Merkle chain + Wayback, and monthly archive overflow', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'drift-runner-all-'))
    const distDir = join(tempDir, 'dist')

    try {
      const targets = [
        makeTarget('degraded-srv'),
        makeTarget('cached-304-srv'),
        makeTarget('unchanged-srv'),
        makeTarget('drifted-srv'),
        makeTarget('missing-snap-srv')
      ]

      const mdDegraded = 'Previously known degraded baseline.\n'
      const mdCached = 'Cached via ETag 304 baseline.\n'
      const mdUnchanged = 'Unchanged policy text.\n'
      const mdDriftedOld = 'Free tier includes 100 GB bandwidth.\nRate limit is 100 RPM.\n'
      const mdDriftedNew = 'Free tier includes 10 GB bandwidth.\nRate limit is 50 RPM.\n'
      const mdMissingNew = 'Re-anchored baseline text.\n'

      // Populate 250 existing events so 2 overflow items roll into the 2026-11 monthly archive shard.
      const existingChanges = Array.from({ length: 251 }, (_, idx) => ({
        eventId: `20261115-000000-hist-${idx}`,
        targetId: 'unchanged-srv',
        vendor: 'Vendor',
        title: 'Historical',
        category: 'pricing',
        sourceUrl: 'https://unchanged-srv.example/pricing',
        detectedAt: idx >= 249 ? `2026-11-1${idx - 248}T00:00:00Z` : '2026-12-01T00:00:00Z',
        previousSha256: 'a',
        currentSha256: 'b',
        stats: { additions: 1, deletions: 1 },
        riskTags: []
      }))

      const res = await runPipeline({
        targets,
        baseUrl: 'https://drift.example',
        nowInstant: Temporal.Instant.from('2026-12-13T12:00:00Z'),
        distDir,
        publicDir: join(tempDir, 'no-public'),
        enableWayback: true,
        fetchImpl: async (url) => {
          if (url.startsWith('https://drift.example/snapshots/degraded-srv.md')) {
            return new Response(mdDegraded, { status: 200 })
          }
          if (url.startsWith('https://drift.example/snapshots/cached-304-srv.md')) {
            return new Response(mdCached, { status: 200 })
          }
          if (url.startsWith('https://drift.example/snapshots/drifted-srv.md')) {
            return new Response(mdDriftedOld, { status: 200 })
          }
          if (url.startsWith('https://drift.example/snapshots/')) {
            return new Response('Missing', { status: 404 })
          }
          if (url.startsWith('https://web.archive.org/save/')) {
            return new Response('Saved', {
              status: 200,
              headers: { 'Content-Location': '/web/20261213120000/https://drifted-srv.example/pricing' }
            })
          }
          throw new Error(`Unexpected fetch ${url}`)
        },
        hydratedState: {
          isColdStart: false,
          targetsState: {
            'degraded-srv': {
              sha256: sha256(mdDegraded),
              firstSeenAt: '2026-12-01T00:00:00Z',
              lastCheckedAt: '2026-12-13T00:00:00Z',
              lastChangedAt: null,
              health: 'degraded',
              degradedSince: '2026-12-13T06:00:00Z',
              consecutiveFailures: 2
            },
            'cached-304-srv': {
              sha256: sha256(mdCached),
              firstSeenAt: '2026-12-01T00:00:00Z',
              lastCheckedAt: '2026-12-13T06:00:00Z',
              lastChangedAt: null,
              health: 'ok',
              etag: '"cached-v1"'
            },
            'unchanged-srv': {
              sha256: sha256(mdUnchanged),
              firstSeenAt: '2026-12-01T00:00:00Z',
              lastCheckedAt: '2026-12-13T00:00:00Z',
              lastChangedAt: null,
              health: 'ok'
            },
            'drifted-srv': {
              sha256: sha256(mdDriftedOld),
              firstSeenAt: '2026-12-01T00:00:00Z',
              lastCheckedAt: '2026-12-13T00:00:00Z',
              lastChangedAt: null,
              health: 'ok'
            },
            'missing-snap-srv': {
              sha256: sha256('something-else\n'),
              firstSeenAt: '2026-12-01T00:00:00Z',
              lastCheckedAt: '2026-12-13T00:00:00Z',
              lastChangedAt: null,
              health: 'ok'
            }
          },
          changes: existingChanges,
          eventsById: {},
          archives: { months: [], shards: {} },
          previousSnapshots: {}
        },
        fetchResults: [
          { ok: false, targetId: 'degraded-srv', reason: 'FETCH_DEGRADED', status: 403, detail: 'HTTP 403' },
          { ok: true, notModified: true, targetId: 'cached-304-srv', status: 304, etag: '"cached-v1"' },
          { ok: true, targetId: 'unchanged-srv', status: 200, markdown: mdUnchanged, sha256: sha256(mdUnchanged) },
          { ok: true, targetId: 'drifted-srv', status: 200, markdown: mdDriftedNew, sha256: sha256(mdDriftedNew) },
          { ok: true, targetId: 'missing-snap-srv', status: 200, markdown: mdMissingNew, sha256: sha256(mdMissingNew) }
        ]
      })

      assert.equal(res.shouldDeploy, true)
      assert.equal(res.driftDetected, true)
      assert.equal(res.newEvents.length, 1)
      assert.equal(res.changes.length, 250)
      assert.deepEqual(res.archives.months, ['2026-11'])
      assert.equal(res.archives.shards['2026-11'].length, 2)

      const evt = res.newEvents[0]
      assert.equal(evt.eventId, createEventId('2026-12-13T12:00:00Z', 'drifted-srv', sha256(mdDriftedNew)))
      assert.equal(evt.severity, 'critical')
      assert.equal(evt.deltas.length, 2)
      assert.equal(evt.waybackUrl, 'https://web.archive.org/web/20261213120000/https://drifted-srv.example/pricing')
      assert.equal(verifyEventChain([evt]).valid, true)

      assert.equal(res.targetsState['degraded-srv'].consecutiveFailures, 3)
      assert.equal(res.targetsState['degraded-srv'].degradedReason, 'HTTP 403')
      assert.equal(res.targetsState['cached-304-srv'].lastHttpStatus, 304)
      assert.equal(await readFile(join(distDir, 'snapshots', 'cached-304-srv.md'), 'utf8'), mdCached)
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('short-circuits idle cron runs with shouldDeploy=false and runs CLI wrapper cleanly', async () => {
    const md = 'Stable document.\n'
    const targets = [makeTarget('stable')]
    const logs = []

    const cliRes = await runCli(['--other'], { FORCE_DEPLOY: '0' }, {
      targets,
      nowInstant: Temporal.Instant.from('2026-12-13T15:00:00Z'),
      log: (msg) => logs.push(msg),
      hydratedState: {
        isColdStart: false,
        targetsState: {
          stable: {
            sha256: sha256(md),
            firstSeenAt: '2026-12-01T00:00:00Z',
            lastCheckedAt: '2026-12-13T09:00:00Z',
            lastChangedAt: null,
            health: 'ok'
          }
        },
        changes: [],
        eventsById: {},
        archives: { months: [], shards: {} },
        previousSnapshots: {}
      },
      fetchResults: [
        { ok: true, targetId: 'stable', status: 200, markdown: md, sha256: sha256(md) }
      ]
    })

    assert.equal(cliRes.shouldDeploy, false)
    assert.equal(cliRes.buildResult, null)
    assert.match(logs[0], /should_deploy=false/)

    // Verify v1 -> v2 schemaVersion upgrade re-anchors baselines silently while preserving firstSeenAt.
    const migRes = await runPipeline({
      targets,
      nowInstant: Temporal.Instant.from('2026-12-13T16:00:00Z'),
      forceDeploy: false,
      hydratedState: {
        isColdStart: false,
        schemaVersion: 1,
        targetsState: {
          stable: {
            sha256: 'v1-old-table-format-hash',
            firstSeenAt: '2026-12-01T00:00:00Z',
            lastCheckedAt: '2026-12-13T09:00:00Z',
            lastChangedAt: null,
            health: 'ok'
          }
        },
        changes: [],
        eventsById: {},
        archives: { months: [], shards: {} },
        previousSnapshots: {}
      },
      fetchResults: [
        { ok: true, targetId: 'stable', status: 200, markdown: md, sha256: sha256(md) }
      ],
      distDir: join(tmpdir(), `drift-mig-${Date.now()}`)
    })
    await rm(migRes.buildResult.distDir, { recursive: true, force: true })
    assert.equal(migRes.newEvents.length, 0)
    assert.equal(migRes.baselineAdded, true)
    assert.equal(migRes.targetsState.stable.firstSeenAt, '2026-12-01T00:00:00Z')
    assert.equal(migRes.targetsState.stable.sha256, sha256(md))
  })

  it('audits target determinism via verifyTargets, CLI flags (--only, --files, --summary-file), and default sleep', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'drift-verify-'))
    const manifestFile = join(tempDir, 'sample.json')
    const summaryFile = join(tempDir, 'summary.md')

    try {
      const longClause = 'Terms of service and pricing quotas remain stable across requests. '.repeat(6)
      await writeFile(manifestFile, JSON.stringify({
        vendor: 'Sample',
        group: 'ai',
        targets: [
          makeTarget('det-ok', { minExpectedChars: 200 }),
          makeTarget('det-flaky', { minExpectedChars: 200 }),
          makeTarget('det-skip', { minExpectedChars: 200 })
        ]
      }), 'utf8')

      assert.deepEqual(
        parseVerifyArgs(['--only=det-ok,det-flaky', `--files=${manifestFile}`, `--summary-file=${summaryFile}`]),
        {
          onlyIds: ['det-ok', 'det-flaky'],
          onlyFiles: [manifestFile],
          summaryFile
        }
      )

      const calls = new Map()
      const mockFetch = async (url) => {
        const count = (calls.get(url) || 0) + 1
        calls.set(url, count)
        if (url.includes('det-ok')) {
          return new Response(`<main><p>${longClause}</p></main>`, { status: 200 })
        }
        return new Response(`<main><p>${longClause} Nonce ${count}.</p></main>`, { status: 200 })
      }

      const logs = []
      const errLogs = []
      const report = await runVerifyCli({
        argv: ['--only=det-ok,det-flaky', `--files=${manifestFile}`, `--summary-file=${summaryFile}`],
        fetchImpl: mockFetch,
        hostSpacingMs: 0,
        intervalMs: 1,
        setExitCode: false,
        log: (m) => logs.push(m),
        errorLog: (m) => errLogs.push(m)
      })

      assert.equal(report.ok, false)
      assert.equal(report.total, 2)
      assert.equal(report.passed, 1)
      assert.equal(report.failed, 1)
      assert.ok(logs.some((l) => l.startsWith('PASS det-ok')))
      assert.ok(errLogs.some((l) => l.includes('Nonce 1.') || l.includes('Nonce 2.')))

      const mdSummary = await readFile(summaryFile, 'utf8')
      assert.match(mdSummary, /Target Readiness & Determinism Audit \(1\/2 passed\)/)
      assert.equal(mdSummary, renderVerifyMarkdownSummary(report))

      const okOnly = await verifyTargets({
        targets: [makeTarget('det-only', { minExpectedChars: 200 })],
        fetchImpl: async () => new Response(`<main><p>${longClause}</p></main>`, { status: 200 }),
        sleepImpl: async () => {},
        hostSpacingMs: 0,
        intervalMs: 0
      })
      assert.equal(okOnly.ok, true)
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })
})
