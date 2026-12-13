import { access, copyFile, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { VALID_CATEGORIES } from './schema.js'
import { computeBadgeStatus, renderAtomFeed, renderBadgeSvg } from './feeds.js'

const DEFAULT_DIST_DIR = fileURLToPath(new URL('../dist', import.meta.url))
const DEFAULT_PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url))

async function copyIfExists (srcPath, destPath) {
  try {
    await access(srcPath)
    await copyFile(srcPath, destPath)
    return true
  } catch {
    return false
  }
}

/**
 * Compiles the complete static GitHub Pages output directory (`dist/`).
 * @param {{
 *   targets: object[],
 *   targetsState: Record<string, object>,
 *   changes: object[],
 *   eventsById: Record<string, object>,
 *   snapshotsById: Record<string, string>,
 *   updatedAt: string,
 *   nowInstant?: Temporal.Instant,
 *   baseUrl?: string,
 *   distDir?: string,
 *   publicDir?: string
 * }} options
 */
export async function buildDist ({
  targets,
  targetsState,
  changes,
  eventsById,
  snapshotsById,
  updatedAt,
  nowInstant = Temporal.Now.instant(),
  baseUrl = 'https://drift.codin.gg',
  distDir = DEFAULT_DIST_DIR,
  publicDir = DEFAULT_PUBLIC_DIR
}) {
  await rm(distDir, { recursive: true, force: true })
  await mkdir(join(distDir, 'feeds'), { recursive: true })
  await mkdir(join(distDir, 'api', 'v1', 'events'), { recursive: true })
  await mkdir(join(distDir, 'snapshots'), { recursive: true })
  await mkdir(join(distDir, 'badge'), { recursive: true })

  await writeFile(join(distDir, '.nojekyll'), '', 'utf8')
  await writeFile(join(distDir, 'CNAME'), 'drift.codin.gg\n', 'utf8')

  for (const asset of ['index.html', 'style.css', 'app.js']) {
    await copyIfExists(join(publicDir, asset), join(distDir, asset))
  }

  const enrichedEvents = changes.map((summary) => eventsById[summary.eventId] || summary)

  await writeFile(
    join(distDir, 'feed.xml'),
    renderAtomFeed({
      title: 'drift.codin.gg — Silent Policy & Quota Changes',
      feedPath: '/feed.xml',
      baseUrl,
      events: enrichedEvents,
      updatedAt
    }),
    'utf8'
  )

  for (const category of VALID_CATEGORIES) {
    const categoryEvents = enrichedEvents.filter((evt) => evt.category === category)
    await writeFile(
      join(distDir, 'feeds', `${category}.xml`),
      renderAtomFeed({
        title: `drift.codin.gg — ${category}`,
        feedPath: `/feeds/${category}.xml`,
        baseUrl,
        events: categoryEvents,
        updatedAt
      }),
      'utf8'
    )
  }

  await writeFile(
    join(distDir, 'api', 'v1', 'state.json'),
    `${JSON.stringify({
      schemaVersion: 1,
      updatedAt,
      targetCount: targets.length,
      targets: targetsState
    }, null, 2)}\n`,
    'utf8'
  )

  const catalog = targets.map((target) => {
    const state = targetsState[target.id] || {}
    return {
      ...target,
      sha256: state.sha256 ?? null,
      firstSeenAt: state.firstSeenAt ?? null,
      lastCheckedAt: state.lastCheckedAt ?? null,
      lastChangedAt: state.lastChangedAt ?? null,
      health: state.health ?? 'pending'
    }
  })

  await writeFile(
    join(distDir, 'api', 'v1', 'targets.json'),
    `${JSON.stringify({
      schemaVersion: 1,
      updatedAt,
      count: catalog.length,
      targets: catalog
    }, null, 2)}\n`,
    'utf8'
  )

  await writeFile(
    join(distDir, 'api', 'v1', 'changes.json'),
    `${JSON.stringify({
      schemaVersion: 1,
      updatedAt,
      count: changes.length,
      changes
    }, null, 2)}\n`,
    'utf8'
  )

  for (const [eventId, eventPayload] of Object.entries(eventsById)) {
    await writeFile(
      join(distDir, 'api', 'v1', 'events', `${eventId}.json`),
      `${JSON.stringify(eventPayload, null, 2)}\n`,
      'utf8'
    )
  }

  for (const target of targets) {
    if (typeof snapshotsById[target.id] === 'string') {
      await writeFile(
        join(distDir, 'snapshots', `${target.id}.md`),
        snapshotsById[target.id],
        'utf8'
      )
    }

    const badgeStatus = computeBadgeStatus(targetsState[target.id], nowInstant)
    await writeFile(
      join(distDir, 'badge', `${target.id}.svg`),
      renderBadgeSvg(badgeStatus),
      'utf8'
    )
  }

  return {
    distDir,
    targetCount: targets.length,
    changeCount: changes.length,
    snapshotCount: Object.keys(snapshotsById).length
  }
}
