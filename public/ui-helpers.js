/**
 * Pure deterministic UI routing, filtering, badge snippet, and split-diff alignment helpers.
 */

export const RISK_TAGS = Object.freeze([
  'AI_TRAINING',
  'PRICING_QUOTA',
  'RATE_LIMIT',
  'ARBITRATION_WAIVER',
  'DATA_RETENTION',
  'SUBPROCESSOR_ADDED',
  'INDEMNITY_LIABILITY'
])

/**
 * Parses URL location.hash into view state and deep-link target/event identifiers.
 * @param {string} rawHash
 * @returns {{ view: 'timeline' | 'directory' | null, eventId: string | null, targetId: string | null }}
 */
export function parseRouteHash (rawHash) {
  const cleaned = String(rawHash || '').replace(/^#/, '').trim()
  if (!cleaned) {
    return { view: null, eventId: null, targetId: null }
  }
  if (cleaned === 'directory') {
    return { view: 'directory', eventId: null, targetId: null }
  }
  if (cleaned === 'timeline') {
    return { view: 'timeline', eventId: null, targetId: null }
  }

  const params = new URLSearchParams(cleaned)
  const eventId = params.get('event')
  const targetId = params.get('target')

  if (eventId) {
    return { view: 'timeline', eventId, targetId: null }
  }
  if (targetId) {
    return { view: 'directory', eventId: null, targetId }
  }
  return { view: null, eventId: null, targetId: null }
}

/**
 * Generates an embeddable Markdown badge snippet for a monitored target.
 * @param {string} targetId
 * @param {string} [baseUrl='https://drift.codin.gg']
 * @returns {string}
 */
export function buildBadgeMarkdown (targetId, baseUrl = 'https://drift.codin.gg') {
  const cleanBase = String(baseUrl).replace(/\/+$/, '')
  const encoded = encodeURIComponent(targetId)
  return `[![drift](${cleanBase}/badge/${encoded}.svg)](${cleanBase}/#target=${encoded})`
}

/**
 * Resolves the most specific Atom feed URL and label for the active filter selection.
 * @param {{ category?: string, riskTag?: string | null }} filters
 * @returns {{ href: string, label: string }}
 */
export function resolveContextualFeed ({ category = 'all', riskTag = null } = {}) {
  if (riskTag) {
    return {
      href: `./feeds/risk/${encodeURIComponent(riskTag)}.xml`,
      label: `Risk Feed (${riskTag})`
    }
  }
  if (category && category !== 'all') {
    return {
      href: `./feeds/${encodeURIComponent(category)}.xml`,
      label: `Category Feed (${category})`
    }
  }
  return {
    href: './feed.xml',
    label: 'Atom /feed.xml'
  }
}

function matchesQuery (query, fields) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return true
  return fields.some((val) => String(val || '').toLowerCase().includes(q))
}

/**
 * Filters drift timeline events by group, category, severity, riskTag, and text search.
 * @param {object[]} events
 * @param {{ group?: string, category?: string, severity?: string, riskTag?: string | null, search?: string }} filters
 * @returns {object[]}
 */
export function filterTimelineEvents (events, filters = {}) {
  const list = Array.isArray(events) ? events : []
  const {
    group = 'all',
    category = 'all',
    severity = 'all',
    riskTag = null,
    search = ''
  } = filters

  return list.filter((evt) => {
    if (group !== 'all' && (evt.group || 'general') !== group) return false
    if (category !== 'all' && evt.category !== category) return false
    if (severity !== 'all' && (evt.severity || 'medium') !== severity) return false
    if (riskTag && !(evt.riskTags || []).includes(riskTag)) return false
    const deltaTexts = Array.isArray(evt.deltas) ? evt.deltas.map((d) => d.summary) : []
    return matchesQuery(search, [
      evt.vendor,
      evt.title,
      evt.targetId,
      evt.eventId,
      evt.category,
      evt.group,
      ...(evt.riskTags || []),
      ...deltaTexts
    ])
  })
}

/**
 * Filters monitored directory targets by group, category, and text search.
 * @param {object[]} targets
 * @param {{ group?: string, category?: string, search?: string }} filters
 * @returns {object[]}
 */
export function filterDirectoryTargets (targets, filters = {}) {
  const list = Array.isArray(targets) ? targets : []
  const { group = 'all', category = 'all', search = '' } = filters

  return list.filter((target) => {
    if (group !== 'all' && (target.group || 'general') !== group) return false
    if (category !== 'all' && target.category !== category) return false
    return matchesQuery(search, [
      target.vendor,
      target.title,
      target.id,
      target.group,
      target.category,
      target.format
    ])
  })
}

/**
 * Pairs hunk lines into aligned `{ left, right }` rows for Side-by-Side Split Diff rendering.
 * @param {Array<{ type: 'eq' | 'del' | 'add', value: string, oldLine?: number | null, newLine?: number | null, tokens?: object[] }>} lines
 * @returns {Array<{ left: object | null, right: object | null }>}
 */
export function pairHunkLinesForSplit (lines) {
  const safeLines = Array.isArray(lines) ? lines : []
  const rows = []
  let i = 0

  while (i < safeLines.length) {
    const current = safeLines[i]
    if (current.type === 'eq') {
      rows.push({ left: current, right: current })
      i += 1
      continue
    }

    const dels = []
    while (i < safeLines.length && safeLines[i].type === 'del') {
      dels.push(safeLines[i])
      i += 1
    }

    const adds = []
    while (i < safeLines.length && safeLines[i].type === 'add') {
      adds.push(safeLines[i])
      i += 1
    }

    const maxLen = Math.max(dels.length, adds.length)
    for (let k = 0; k < maxLen; k += 1) {
      rows.push({
        left: dels[k] ?? null,
        right: adds[k] ?? null
      })
    }
  }

  return rows
}
