import { appendFile } from 'node:fs/promises'

import { loadTargets } from './schema.js'
import { MAX_EVENTS, fetchPreviousSnapshot, hydrateState } from './state.js'
import { fetchAllTargets } from './fetcher.js'
import { computeDiff } from './diff.js'
import { classifyDiff } from './classify.js'
import { buildDist } from './build.js'

/**
 * Generates an immutable deterministic event ID for a detected drift event.
 * @param {string} detectedAt
 * @param {string} targetId
 * @param {string} currentSha256
 * @returns {string}
 */
export function createEventId (detectedAt, targetId, currentSha256) {
  const stamp = detectedAt
    .replace(/[-:]/g, '')
    .replace('T', '-')
    .replace(/\.\d+Z$|Z$/, '')
  return `${stamp}-${targetId}-${currentSha256.slice(0, 8)}`
}

function toSummary (event) {
  return {
    eventId: event.eventId,
    targetId: event.targetId,
    vendor: event.vendor,
    title: event.title,
    category: event.category,
    sourceUrl: event.sourceUrl,
    detectedAt: event.detectedAt,
    previousSha256: event.previousSha256,
    currentSha256: event.currentSha256,
    stats: event.stats,
    riskTags: event.riskTags
  }
}

/**
 * Executes the stateless monitor, diff, risk-classification, and build pipeline.
 * @param {object} [options]
 */
export async function runPipeline (options = {}) {
  const nowInstant = options.nowInstant || Temporal.Now.instant()
  const now = nowInstant.round({ smallestUnit: 'second', roundingMode: 'trunc' }).toString()

  const targets = options.targets || await loadTargets(options.targetsDir)
  const hydrated = options.hydratedState || await hydrateState({
    baseUrl: options.baseUrl,
    fetchImpl: options.stateFetchImpl || options.fetchImpl,
    allowColdStart: options.allowColdStart
  })

  const fetchResults = options.fetchResults || await fetchAllTargets(targets, {
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    concurrency: options.concurrency,
    hostSpacingMs: options.hostSpacingMs,
    timeoutMs: options.timeoutMs,
    retryBackoffMs: options.retryBackoffMs
  })

  const fetchSnapshotFn = options.fetchPreviousSnapshotFn || ((id) => fetchPreviousSnapshot(id, {
    baseUrl: options.baseUrl,
    fetchImpl: options.stateFetchImpl || options.fetchImpl
  }))

  const nextTargetsState = {}
  const snapshotsById = { ...(hydrated.previousSnapshots || {}) }
  const eventsById = { ...(hydrated.eventsById || {}) }
  const existingChanges = Array.isArray(hydrated.changes) ? [...hydrated.changes] : []
  const newEvents = []

  let baselineAdded = false
  let driftDetected = false

  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i]
    const fetchResult = fetchResults[i]
    const prevState = hydrated.targetsState?.[target.id]

    // Case A — Upstream Degraded: preserve live snapshot & SHA-256 unchanged, zero false diff.
    if (!fetchResult || !fetchResult.ok) {
      if (prevState && prevState.sha256) {
        if (typeof snapshotsById[target.id] !== 'string') {
          const prevMd = await fetchSnapshotFn(target.id)
          if (typeof prevMd === 'string') {
            snapshotsById[target.id] = prevMd
          }
        }
        nextTargetsState[target.id] = {
          sha256: prevState.sha256,
          firstSeenAt: prevState.firstSeenAt ?? now,
          lastCheckedAt: now,
          lastChangedAt: prevState.lastChangedAt ?? null,
          health: 'degraded'
        }
      } else {
        nextTargetsState[target.id] = {
          sha256: null,
          firstSeenAt: null,
          lastCheckedAt: now,
          lastChangedAt: null,
          health: 'degraded'
        }
      }
      continue
    }

    // Case B — Brand-New Target or Cold Start: anchor baseline silently with zero synthetic diffs.
    if (!prevState || !prevState.sha256) {
      snapshotsById[target.id] = fetchResult.markdown
      nextTargetsState[target.id] = {
        sha256: fetchResult.sha256,
        firstSeenAt: now,
        lastCheckedAt: now,
        lastChangedAt: null,
        health: 'ok'
      }
      baselineAdded = true
      continue
    }

    // Case C — Unchanged SHA-256.
    if (prevState.sha256 === fetchResult.sha256) {
      snapshotsById[target.id] = fetchResult.markdown
      nextTargetsState[target.id] = {
        sha256: prevState.sha256,
        firstSeenAt: prevState.firstSeenAt ?? now,
        lastCheckedAt: now,
        lastChangedAt: prevState.lastChangedAt ?? null,
        health: 'ok'
      }
      continue
    }

    // Case D — Genuine Drift: hydrate previous Markdown, compute Myers diff & risk tags.
    const prevMarkdown = typeof snapshotsById[target.id] === 'string'
      ? snapshotsById[target.id]
      : await fetchSnapshotFn(target.id)

    snapshotsById[target.id] = fetchResult.markdown

    if (typeof prevMarkdown !== 'string') {
      nextTargetsState[target.id] = {
        sha256: fetchResult.sha256,
        firstSeenAt: prevState.firstSeenAt ?? now,
        lastCheckedAt: now,
        lastChangedAt: prevState.lastChangedAt ?? null,
        health: 'ok'
      }
      baselineAdded = true
      continue
    }

    const diff = computeDiff(prevMarkdown, fetchResult.markdown)
    const riskTags = classifyDiff(diff.hunks)
    const eventId = createEventId(now, target.id, fetchResult.sha256)
    const event = {
      eventId,
      targetId: target.id,
      vendor: target.vendor,
      title: target.title,
      category: target.category,
      sourceUrl: target.url,
      detectedAt: now,
      previousSha256: prevState.sha256,
      currentSha256: fetchResult.sha256,
      stats: diff.stats,
      riskTags,
      hunks: diff.hunks
    }

    newEvents.push(event)
    eventsById[eventId] = event
    nextTargetsState[target.id] = {
      sha256: fetchResult.sha256,
      firstSeenAt: prevState.firstSeenAt ?? now,
      lastCheckedAt: now,
      lastChangedAt: now,
      health: 'ok'
    }
    driftDetected = true
  }

  const mergedChanges = [
    ...newEvents.map(toSummary),
    ...existingChanges
  ].slice(0, MAX_EVENTS)

  const activeEventIds = new Set(mergedChanges.map((item) => item.eventId))
  for (const id of Object.keys(eventsById)) {
    if (!activeEventIds.has(id)) {
      delete eventsById[id]
    }
  }

  const forceDeploy = Boolean(options.forceDeploy ?? process.env.FORCE_DEPLOY === '1')
  const shouldDeploy = Boolean(hydrated.isColdStart || driftDetected || baselineAdded || forceDeploy)

  const githubOutputPath = options.githubOutputPath ?? process.env.GITHUB_OUTPUT
  if (githubOutputPath) {
    await appendFile(
      githubOutputPath,
      `should_deploy=${shouldDeploy}\ndrift_count=${newEvents.length}\n`,
      'utf8'
    )
  }

  let buildResult = null
  if (shouldDeploy || options.forceBuild) {
    buildResult = await buildDist({
      targets,
      targetsState: nextTargetsState,
      changes: mergedChanges,
      eventsById,
      snapshotsById,
      updatedAt: now,
      nowInstant,
      baseUrl: options.baseUrl,
      distDir: options.distDir,
      publicDir: options.publicDir
    })
  }

  return {
    updatedAt: now,
    isColdStart: hydrated.isColdStart,
    shouldDeploy,
    baselineAdded,
    driftDetected,
    newEvents,
    changes: mergedChanges,
    targetsState: nextTargetsState,
    buildResult
  }
}

/**
 * CLI entrypoint for `node src/runner.js [--build]`.
 * @param {string[]} [argv]
 * @param {NodeJS.ProcessEnv} [env]
 * @param {object} [deps]
 */
export async function runCli (argv = process.argv.slice(2), env = process.env, deps = {}) {
  const forceBuild = argv.includes('--build')
  const forceDeploy = env.FORCE_DEPLOY === '1'
  const log = deps.log || console.log

  const result = await runPipeline({
    ...deps,
    forceBuild,
    forceDeploy,
    githubOutputPath: deps.githubOutputPath ?? env.GITHUB_OUTPUT
  })

  log(
    `[drift.codin.gg] checked=${Object.keys(result.targetsState).length} ` +
    `drifts=${result.newEvents.length} should_deploy=${result.shouldDeploy}`
  )
  return result
}

/* c8 ignore next */
if (import.meta.main) await runCli()
