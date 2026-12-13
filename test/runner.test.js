import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createEventId, runCli, runPipeline } from '../src/runner.js'
import { runVerifyCli, verifyTargets } from '../src/verify.js'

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
    extractRootTag: 'main',
    minExpectedChars: 200,
    ignorePatterns: [],
    ...overrides
  }
}

describe('pipeline runner and verify CLI', () => {
  it('handles cold start (Case B) silently with zero synthetic diff events and writes GITHUB_OUTPUT', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'drift-runner-cold-'))
    const ghOut = join(tempDir, 'github_output.txt')
    const distDir = join(tempDir, 'dist')

    try {
      await writeFile(ghOut, '', 'utf8')
      const targets = [makeTarget('t1'), makeTarget('t2')]
      const body1 = 'Free tier includes 100,000 requests per month. '.repeat(10)

      const res = await runPipeline({
        targets,
        nowInstant: Temporal.Instant.from('2026-12-13T10:00:00Z'),
        githubOutputPath: ghOut,
        distDir,
        publicDir: join(tempDir, 'missing-public'),
        hydratedState: {
          isColdStart: true,
          targetsState: {},
          changes: [],
          eventsById: {},
          previousSnapshots: {}
        },
        fetchResults: [
          { ok: true, targetId: 't1', status: 200, markdown: `${body1}\n`, sha256: sha256(`${body1}\n`) },
          { ok: false, targetId: 't2', reason: 'FETCH_DEGRADED', status: 503 }
        ]
      })

      assert.equal(res.shouldDeploy, true)
      assert.equal(res.baselineAdded, true)
      assert.equal(res.driftDetected, false)
      assert.equal(res.newEvents.length, 0)
      assert.equal(res.targetsState.t1.health, 'ok')
      assert.equal(res.targetsState.t1.lastChangedAt, null)
      assert.equal(res.targetsState.t2.health, 'degraded')
      assert.equal(res.targetsState.t2.sha256, null)

      const outText = await readFile(ghOut, 'utf8')
      assert.equal(outText, 'should_deploy=true\ndrift_count=0\n')
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('reconciles Case A (degraded carry-forward), Case C (unchanged), and Case D (genuine drift)', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'drift-runner-all-'))
    const distDir = join(tempDir, 'dist')

    try {
      const targets = [
        makeTarget('degraded-srv'),
        makeTarget('unchanged-srv'),
        makeTarget('drifted-srv'),
        makeTarget('missing-snap-srv')
      ]

      const mdDegraded = 'Previously known degraded baseline.\n'
      const mdUnchanged = 'Unchanged policy text.\n'
      const mdDriftedOld = 'Free tier includes 100 GB bandwidth.\nRate limit is 100 RPM.\n'
      const mdDriftedNew = 'Free tier includes 10 GB bandwidth.\nRate limit is 50 RPM.\n'
      const mdMissingNew = 'Re-anchored baseline text.\n'

      const hydratedState = {
        isColdStart: false,
        targetsState: {
          'degraded-srv': {
            sha256: sha256(mdDegraded),
            firstSeenAt: '2026-12-01T00:00:00Z',
            lastCheckedAt: '2026-12-13T00:00:00Z',
            lastChangedAt: null,
            health: 'ok'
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
        changes: [
          { eventId: 'old-event-1', targetId: 'unchanged-srv', detectedAt: '2026-12-02T00:00:00Z' }
        ],
        eventsById: {
          'old-event-1': { eventId: 'old-event-1', targetId: 'unchanged-srv', detectedAt: '2026-12-02T00:00:00Z', hunks: [] },
          'stale-event-pruned': { eventId: 'stale-event-pruned' }
        },
        previousSnapshots: {}
      }

      const res = await runPipeline({
        targets,
        nowInstant: Temporal.Instant.from('2026-12-13T12:00:00Z'),
        distDir,
        publicDir: join(tempDir, 'no-public'),
        hydratedState,
        fetchPreviousSnapshotFn: async (id) => {
          if (id === 'degraded-srv') return mdDegraded
          if (id === 'drifted-srv') return mdDriftedOld
          return null
        },
        fetchResults: [
          { ok: false, targetId: 'degraded-srv', reason: 'FETCH_DEGRADED', status: 503 },
          { ok: true, targetId: 'unchanged-srv', status: 200, markdown: mdUnchanged, sha256: sha256(mdUnchanged) },
          { ok: true, targetId: 'drifted-srv', status: 200, markdown: mdDriftedNew, sha256: sha256(mdDriftedNew) },
          { ok: true, targetId: 'missing-snap-srv', status: 200, markdown: mdMissingNew, sha256: sha256(mdMissingNew) }
        ]
      })

      assert.equal(res.shouldDeploy, true)
      assert.equal(res.driftDetected, true)
      assert.equal(res.newEvents.length, 1)

      const evt = res.newEvents[0]
      assert.equal(evt.eventId, createEventId('2026-12-13T12:00:00Z', 'drifted-srv', sha256(mdDriftedNew)))
      assert.deepEqual(evt.riskTags, ['PRICING_QUOTA', 'RATE_LIMIT'])
      assert.equal(res.targetsState['degraded-srv'].sha256, sha256(mdDegraded))
      assert.equal(res.targetsState['degraded-srv'].health, 'degraded')
      assert.equal(res.targetsState['drifted-srv'].lastChangedAt, '2026-12-13T12:00:00Z')

      // Carried-forward snapshot written for degraded-srv
      assert.equal(await readFile(join(distDir, 'snapshots', 'degraded-srv.md'), 'utf8'), mdDegraded)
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
        previousSnapshots: {}
      },
      fetchResults: [
        { ok: true, targetId: 'stable', status: 200, markdown: md, sha256: sha256(md) }
      ]
    })

    assert.equal(cliRes.shouldDeploy, false)
    assert.equal(cliRes.buildResult, null)
    assert.match(logs[0], /should_deploy=false/)
  })

  it('audits target determinism via verifyTargets and runVerifyCli', async () => {
    const longClause = 'Terms of service and pricing quotas remain stable across requests. '.repeat(6)
    const targets = [
      makeTarget('det-ok', { minExpectedChars: 100 }),
      makeTarget('det-flaky', { minExpectedChars: 100 }),
      makeTarget('det-err', { minExpectedChars: 100 })
    ]

    const calls = new Map()
    const mockFetch = async (url) => {
      const count = (calls.get(url) || 0) + 1
      calls.set(url, count)
      if (url.includes('det-ok')) {
        return new Response(`<main><p>${longClause}</p></main>`, { status: 200 })
      }
      if (url.includes('det-flaky')) {
        return new Response(`<main><p>${longClause} Nonce ${count}.</p></main>`, { status: 200 })
      }
      return new Response('Forbidden', { status: 403 })
    }

    const logs = []
    const errLogs = []
    const report = await runVerifyCli({
      targets,
      fetchImpl: mockFetch,
      sleepImpl: async () => {},
      hostSpacingMs: 0,
      intervalMs: 0,
      setExitCode: false,
      log: (m) => logs.push(m),
      errorLog: (m) => errLogs.push(m)
    })

    assert.equal(report.ok, false)
    assert.equal(report.passed, 1)
    assert.equal(report.failed, 2)
    assert.ok(logs.some((l) => l.startsWith('PASS det-ok')))
    assert.ok(logs.some((l) => l.startsWith('FAIL det-flaky')))
    assert.ok(errLogs.some((l) => l.includes('Nonce 1.') || l.includes('Nonce 2.')))

    const okOnly = await verifyTargets({
      targets: [makeTarget('det-only', { minExpectedChars: 100 })],
      fetchImpl: async () => new Response(`<main><p>${longClause}</p></main>`, { status: 200 }),
      sleepImpl: async () => {},
      hostSpacingMs: 0,
      intervalMs: 0
    })
    assert.equal(okOnly.ok, true)
    assert.equal(okOnly.passed, 1)
  })
})
