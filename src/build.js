import { access, copyFile, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { VALID_CATEGORIES } from './schema.js'
import { RISK_PATTERNS } from './classify.js'
import {
  computeBadgeStatus,
  renderAtomFeed,
  renderBadgeSvg,
  renderJsonFeed,
  renderOpml,
  slugifyVendor
} from './feeds.js'

const DEFAULT_DIST_DIR = fileURLToPath(new URL('../dist', import.meta.url))
const DEFAULT_PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url))
const PUBLIC_ASSETS = ['index.html', 'style.css', 'app.js', 'ui-helpers.js', 'favicon.svg', 'favicon-32x32.png']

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
 *   archives?: { months: string[], shards: Record<string, object[]> },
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
  archives = { months: [], shards: {} },
  snapshotsById,
  updatedAt,
  nowInstant = Temporal.Now.instant(),
  baseUrl = 'https://drift.codin.gg',
  distDir = DEFAULT_DIST_DIR,
  publicDir = DEFAULT_PUBLIC_DIR
}) {
  await rm(distDir, { recursive: true, force: true })
  await mkdir(join(distDir, 'feeds', 'risk'), { recursive: true })
  await mkdir(join(distDir, 'feeds', 'vendors'), { recursive: true })
  await mkdir(join(distDir, 'api', 'v1', 'events'), { recursive: true })
  await mkdir(join(distDir, 'api', 'v1', 'archive'), { recursive: true })
  await mkdir(join(distDir, 'snapshots'), { recursive: true })
  await mkdir(join(distDir, 'badge'), { recursive: true })

  await writeFile(join(distDir, '.nojekyll'), '', 'utf8')
  await writeFile(join(distDir, 'CNAME'), 'drift.codin.gg\n', 'utf8')

  for (const asset of PUBLIC_ASSETS) {
    await copyIfExists(join(publicDir, asset), join(distDir, asset))
  }

  const enrichedEvents = changes.map((summary) => eventsById[summary.eventId] || summary)
  const riskTagNames = Object.keys(RISK_PATTERNS).sort()

  // Global Atom 1.0 feed + JSON Feed 1.1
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

  await writeFile(
    join(distDir, 'feed.json'),
    renderJsonFeed({
      title: 'drift.codin.gg — Silent Policy & Quota Changes',
      feedPath: '/feed.json',
      baseUrl,
      events: enrichedEvents
    }),
    'utf8'
  )

  // Category Atom feeds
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

  // Per-risk-tag Atom feeds
  for (const riskTag of riskTagNames) {
    const riskEvents = enrichedEvents.filter((evt) => Array.isArray(evt.riskTags) && evt.riskTags.includes(riskTag))
    await writeFile(
      join(distDir, 'feeds', 'risk', `${riskTag}.xml`),
      renderAtomFeed({
        title: `drift.codin.gg — Risk: ${riskTag}`,
        feedPath: `/feeds/risk/${riskTag}.xml`,
        baseUrl,
        events: riskEvents,
        updatedAt
      }),
      'utf8'
    )
  }

  // Per-vendor Atom feeds
  const vendorMap = new Map()
  for (const target of targets) {
    const slug = slugifyVendor(target.vendor)
    if (!vendorMap.has(slug)) {
      vendorMap.set(slug, target.vendor)
    }
  }
  const sortedVendors = Array.from(vendorMap.entries())
    .map(([slug, vendor]) => ({ slug, vendor }))
    .sort((a, b) => a.slug.localeCompare(b.slug))

  for (const { slug, vendor } of sortedVendors) {
    const vendorEvents = enrichedEvents.filter((evt) => slugifyVendor(evt.vendor) === slug)
    await writeFile(
      join(distDir, 'feeds', 'vendors', `${slug}.xml`),
      renderAtomFeed({
        title: `drift.codin.gg — ${vendor}`,
        feedPath: `/feeds/vendors/${slug}.xml`,
        baseUrl,
        events: vendorEvents,
        updatedAt
      }),
      'utf8'
    )
  }

  // OPML 2.0 subscription directory
  await writeFile(
    join(distDir, 'feeds', 'drift.opml'),
    renderOpml({
      baseUrl,
      categories: [...VALID_CATEGORIES],
      riskTags: riskTagNames,
      vendors: sortedVendors,
      updatedAt
    }),
    'utf8'
  )

  // Static JSON API v1
  await writeFile(
    join(distDir, 'api', 'v1', 'state.json'),
    `${JSON.stringify({
      schemaVersion: 2,
      updatedAt,
      targetCount: targets.length,
      targets: targetsState
    }, null, 2)}\n`,
    'utf8'
  )

  const catalog = targets.map((target) => {
    const state = targetsState[target.id] || {}
    const vendorSlug = slugifyVendor(target.vendor)
    return {
      ...target,
      vendorSlug,
      vendorFeedPath: `./feeds/vendors/${vendorSlug}.xml`,
      sha256: state.sha256 ?? null,
      firstSeenAt: state.firstSeenAt ?? null,
      lastCheckedAt: state.lastCheckedAt ?? null,
      lastChangedAt: state.lastChangedAt ?? null,
      health: state.health ?? 'pending',
      lastHttpStatus: state.lastHttpStatus ?? null,
      degradedReason: state.degradedReason ?? null,
      degradedSince: state.degradedSince ?? null,
      consecutiveFailures: state.consecutiveFailures ?? 0,
      resolvedUrl: state.resolvedUrl ?? target.url
    }
  })

  await writeFile(
    join(distDir, 'api', 'v1', 'targets.json'),
    `${JSON.stringify({
      schemaVersion: 2,
      updatedAt,
      count: catalog.length,
      targets: catalog
    }, null, 2)}\n`,
    'utf8'
  )

  const archiveMonths = Array.isArray(archives?.months) ? [...archives.months].sort().reverse() : []

  await writeFile(
    join(distDir, 'api', 'v1', 'changes.json'),
    `${JSON.stringify({
      schemaVersion: 2,
      updatedAt,
      count: changes.length,
      archiveMonths,
      changes
    }, null, 2)}\n`,
    'utf8'
  )

  // Monthly archive shards
  await writeFile(
    join(distDir, 'api', 'v1', 'archive', 'index.json'),
    `${JSON.stringify({
      schemaVersion: 2,
      updatedAt,
      months: archiveMonths
    }, null, 2)}\n`,
    'utf8'
  )

  for (const month of archiveMonths) {
    const monthEvents = archives.shards?.[month] || []
    await writeFile(
      join(distDir, 'api', 'v1', 'archive', `${month}.json`),
      `${JSON.stringify({
        schemaVersion: 2,
        month,
        count: monthEvents.length,
        events: monthEvents
      }, null, 2)}\n`,
      'utf8'
    )
  }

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
    archiveMonthCount: archiveMonths.length,
    vendorFeedCount: sortedVendors.length,
    snapshotCount: Object.keys(snapshotsById).length
  }
}
