import { appendFile } from 'node:fs/promises'

import { loadTargets } from './schema.js'
import { MAX_EVENTS, fetchPreviousSnapshot, hydrateState } from './state.js'
import { fetchAllTargets } from './fetcher.js'
import { computeDiff } from './diff.js'
import { classifyDiff } from './classify.js'
import { analyzeImpact } from './impact.js'
import { GENESIS_EVENT_HASH, archiveToWayback, computeEventHash } from './archiver.js'
import { buildDist } from './build.js'

export const CURRENT_SCHEMA_VERSION = 2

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
    group: event.group ?? 'general',
    title: event.title,
    category: event.category,
    sourceUrl: event.sourceUrl,
    detectedAt: event.detectedAt,
    previousSha256: event.previousSha256,
    currentSha256: event.currentSha256,
    stats: event.stats,
    riskTags: event.riskTags,
    severity: event.severity ?? 'medium',
    deltas: event.deltas ?? [],
    prevEventSha256: event.prevEventSha256 ?? GENESIS_EVENT_HASH,
    eventSha256: event.eventSha256 ?? null,
    waybackUrl: event.waybackUrl ?? null
  }
}

function compactMonthlyArchives (overflowEvents, existingArchives) {
  const shards = {}
  for (const [month, list] of Object.entries(existingArchives?.shards || {})) {
    shards[month] = Array.isArray(list) ? [...list] : []
  }

  for (const item of overflowEvents) {
    const month = typeof item.detectedAt === 'string' && /^\d{4}-\d{2}/.test(item.detectedAt)
      ? item.detectedAt.slice(0, 7)
      : 'unknown'
    if (!/^\d{4}-\d{2}$/.test(month)) continue
    if (!shards[month]) shards[month] = []
    if (!shards[month].some((existing) => existing.eventId === item.eventId)) {
      shards[month].push(item)
    }
  }

  for (const month of Object.keys(shards)) {
    shards[month].sort((a, b) => String(b.detectedAt).localeCompare(String(a.detectedAt)))
  }

  const months = Object.keys(shards).sort().reverse()
  return { months, shards }
}

/**
 * Executes the stateless monitor, diff, risk/impact classification, provenance, and build pipeline.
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
    retryBackoffMs: options.retryBackoffMs,
    targetsState: hydrated.targetsState
  })

  const fetchSnapshotFn = options.fetchPreviousSnapshotFn || ((id) => fetchPreviousSnapshot(id, {
    baseUrl: options.baseUrl,
    fetchImpl: options.stateFetchImpl || options.fetchImpl
  }))

  const waybackFn = options.waybackFn || ((url, wbOpts) => archiveToWayback(url, {
    fetchImpl: options.fetchImpl,
    enabled: options.enableWayback ?? false,
    ...wbOpts
  }))

  const nextTargetsState = {}
  const snapshotsById = { ...(hydrated.previousSnapshots || {}) }
  const eventsById = { ...(hydrated.eventsById || {}) }
  const existingChanges = Array.isArray(hydrated.changes) ? [...hydrated.changes] : []
  const newEvents = []

  const isSchemaUpgrade = Number.isInteger(hydrated.schemaVersion) &&
    hydrated.schemaVersion < CURRENT_SCHEMA_VERSION
  let chainHeadHash = existingChanges[0]?.eventSha256 || GENESIS_EVENT_HASH
  let baselineAdded = false
  let driftDetected = false

  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i]
    const fetchResult = fetchResults[i]
    const prevState = hydrated.targetsState?.[target.id]

    // Case A — Upstream Degraded: preserve live snapshot & SHA-256 unchanged, record diagnostic telemetry.
    if (!fetchResult || !fetchResult.ok) {
      const status = fetchResult?.status ?? 0
      const detail = fetchResult?.detail || fetchResult?.reason || 'FETCH_DEGRADED'
      const consecutiveFailures = (prevState?.consecutiveFailures ?? 0) + 1
      const degradedSince = prevState?.degradedSince || now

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
          health: 'degraded',
          lastHttpStatus: status,
          degradedReason: detail,
          degradedSince,
          consecutiveFailures,
          etag: prevState.etag ?? null,
          lastModified: prevState.lastModified ?? null,
          resolvedUrl: prevState.resolvedUrl ?? target.url
        }
      } else {
        nextTargetsState[target.id] = {
          sha256: null,
          firstSeenAt: null,
          lastCheckedAt: now,
          lastChangedAt: null,
          health: 'degraded',
          lastHttpStatus: status,
          degradedReason: detail,
          degradedSince,
          consecutiveFailures,
          etag: null,
          lastModified: null,
          resolvedUrl: fetchResult?.resolvedUrl ?? target.url
        }
      }
      continue
    }

    // Case C.1 — Conditional HTTP 304 Not Modified: carry forward verified baseline snapshot & hash.
    if (fetchResult.notModified && prevState?.sha256) {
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
        health: 'ok',
        lastHttpStatus: 304,
        degradedReason: null,
        degradedSince: null,
        consecutiveFailures: 0,
        etag: fetchResult.etag ?? prevState.etag ?? null,
        lastModified: fetchResult.lastModified ?? prevState.lastModified ?? null,
        resolvedUrl: fetchResult.resolvedUrl ?? prevState.resolvedUrl ?? target.url
      }
      continue
    }

    // Case B — Brand-New Target, Cold Start, or Normalizer Schema Migration (v1 -> v2):
    // anchor canonical v2 baseline silently without emitting synthetic formatting diffs.
    if (!prevState || !prevState.sha256 || isSchemaUpgrade) {
      snapshotsById[target.id] = fetchResult.markdown
      nextTargetsState[target.id] = {
        sha256: fetchResult.sha256,
        firstSeenAt: prevState?.firstSeenAt ?? now,
        lastCheckedAt: now,
        lastChangedAt: prevState?.lastChangedAt ?? null,
        health: 'ok',
        lastHttpStatus: fetchResult.status ?? 200,
        degradedReason: null,
        degradedSince: null,
        consecutiveFailures: 0,
        etag: fetchResult.etag ?? null,
        lastModified: fetchResult.lastModified ?? null,
        resolvedUrl: fetchResult.resolvedUrl ?? target.url
      }
      if (!prevState || prevState.sha256 !== fetchResult.sha256 || isSchemaUpgrade) {
        baselineAdded = true
      }
      continue
    }

    // Case C.2 — Unchanged SHA-256 on HTTP 200.
    if (prevState.sha256 === fetchResult.sha256) {
      snapshotsById[target.id] = fetchResult.markdown
      nextTargetsState[target.id] = {
        sha256: prevState.sha256,
        firstSeenAt: prevState.firstSeenAt ?? now,
        lastCheckedAt: now,
        lastChangedAt: prevState.lastChangedAt ?? null,
        health: 'ok',
        lastHttpStatus: fetchResult.status ?? 200,
        degradedReason: null,
        degradedSince: null,
        consecutiveFailures: 0,
        etag: fetchResult.etag ?? prevState.etag ?? null,
        lastModified: fetchResult.lastModified ?? prevState.lastModified ?? null,
        resolvedUrl: fetchResult.resolvedUrl ?? target.url
      }
      continue
    }

    // Case D — Genuine Drift: hydrate previous Markdown, compute Myers diff, impact deltas & provenance.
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
        health: 'ok',
        lastHttpStatus: fetchResult.status ?? 200,
        degradedReason: null,
        degradedSince: null,
        consecutiveFailures: 0,
        etag: fetchResult.etag ?? null,
        lastModified: fetchResult.lastModified ?? null,
        resolvedUrl: fetchResult.resolvedUrl ?? target.url
      }
      baselineAdded = true
      continue
    }

    const diff = computeDiff(prevMarkdown, fetchResult.markdown)
    const riskTags = classifyDiff(diff.hunks)
    const impact = analyzeImpact(diff.hunks, riskTags)
    const eventId = createEventId(now, target.id, fetchResult.sha256)
    const sourceUrl = fetchResult.resolvedUrl ?? target.url
    const waybackUrl = await waybackFn(sourceUrl, { detectedAt: now })

    const prevEventSha256 = chainHeadHash
    const baseEvent = {
      eventId,
      targetId: target.id,
      vendor: target.vendor,
      group: target.group,
      title: target.title,
      category: target.category,
      sourceUrl,
      detectedAt: now,
      previousSha256: prevState.sha256,
      currentSha256: fetchResult.sha256,
      stats: diff.stats,
      riskTags,
      severity: impact.severity,
      deltas: impact.deltas,
      prevEventSha256,
      waybackUrl,
      hunks: diff.hunks
    }
    const eventSha256 = computeEventHash(baseEvent, prevEventSha256)
    const event = { ...baseEvent, eventSha256 }
    chainHeadHash = eventSha256

    newEvents.push(event)
    eventsById[eventId] = event
    nextTargetsState[target.id] = {
      sha256: fetchResult.sha256,
      firstSeenAt: prevState.firstSeenAt ?? now,
      lastCheckedAt: now,
      lastChangedAt: now,
      health: 'ok',
      lastHttpStatus: fetchResult.status ?? 200,
      degradedReason: null,
      degradedSince: null,
      consecutiveFailures: 0,
      etag: fetchResult.etag ?? null,
      lastModified: fetchResult.lastModified ?? null,
      resolvedUrl: sourceUrl
    }
    driftDetected = true
  }

  const allSummaries = [
    ...newEvents.map(toSummary),
    ...existingChanges
  ]
  const mergedChanges = allSummaries.slice(0, MAX_EVENTS)
  const overflowChanges = allSummaries.slice(MAX_EVENTS)
  const archives = compactMonthlyArchives(overflowChanges, hydrated.archives)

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
      archives,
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
    archives,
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
  const enableWayback = env.DRIFT_WAYBACK === '1'
  const log = deps.log || console.log

  const result = await runPipeline({
    ...deps,
    forceBuild,
    forceDeploy,
    enableWayback: deps.enableWayback ?? enableWayback,
    githubOutputPath: deps.githubOutputPath ?? env.GITHUB_OUTPUT
  })

  log(
    `[drift.codin.gg] checked=${Object.keys(result.targetsState).length} ` +
    `drifts=${result.newEvents.length} should_deploy=${result.shouldDeploy}`
  )
  return result
}

/* node:coverage ignore next */
if (import.meta.main) await runCli()
