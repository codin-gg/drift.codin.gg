const XML_ENTITIES = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;'
})

/**
 * Escapes XML special characters strictly.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeXml (value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => XML_ENTITIES[ch])
}

/**
 * Converts a vendor display name into a deterministic URL-safe kebab-case slug.
 * @param {string} vendor
 * @returns {string}
 */
export function slugifyVendor (vendor) {
  const slug = String(vendor ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'vendor'
}

function renderUnifiedDiffText (hunks) {
  if (!Array.isArray(hunks) || hunks.length === 0) {
    return '(no line hunks)'
  }

  const parts = []
  for (const hunk of hunks) {
    parts.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`)
    for (const line of hunk.lines || []) {
      const prefix = line.type === 'del' ? '- ' : line.type === 'add' ? '+ ' : '  '
      parts.push(`${prefix}${line.value}`)
    }
  }
  return parts.join('\n')
}

function renderEntryHtml (event) {
  const tags = Array.isArray(event.riskTags) && event.riskTags.length > 0
    ? event.riskTags.join(', ')
    : 'NONE'
  const severity = (event.severity || 'medium').toUpperCase()
  const diffText = renderUnifiedDiffText(event.hunks)

  const deltaItems = Array.isArray(event.deltas) && event.deltas.length > 0
    ? `<ul>${event.deltas.map((d) => `<li>${escapeXml(d.summary)}</li>`).join('')}</ul>`
    : ''
  const waybackPart = event.waybackUrl
    ? ` | Archive: <a href="${escapeXml(event.waybackUrl)}">Wayback</a>`
    : ''

  return [
    `<p><strong>[${escapeXml(severity)}] ${escapeXml(event.vendor)}</strong> — ${escapeXml(event.title)} (${escapeXml(event.category)})</p>`,
    `<p>Stats: +${event.stats?.additions ?? 0} / -${event.stats?.deletions ?? 0} | Risk Tags: ${escapeXml(tags)} | Source: <a href="${escapeXml(event.sourceUrl)}">${escapeXml(event.sourceUrl)}</a>${waybackPart}</p>`,
    deltaItems,
    `<pre>${escapeXml(diffText)}</pre>`
  ].filter(Boolean).join('\n')
}

/**
 * Renders an RFC 4287 Atom 1.0 XML feed for global, category, risk-tag, or vendor drift events.
 * @param {{ title: string, feedPath: string, baseUrl?: string, events: object[], updatedAt: string }} options
 * @returns {string}
 */
export function renderAtomFeed ({
  title,
  feedPath,
  baseUrl = 'https://drift.codin.gg',
  events = [],
  updatedAt
}) {
  const cleanBase = String(baseUrl).replace(/\/+$/, '')
  const cleanPath = feedPath.startsWith('/') ? feedPath : `/${feedPath}`
  const feedId = `${cleanBase}${cleanPath}`
  const feedUpdated = updatedAt || events[0]?.detectedAt || Temporal.Now.instant().toString()

  const entriesXml = events.map((event) => {
    const sevPrefix = event.severity ? `[${event.severity.toUpperCase()}] ` : ''
    const entryTitle = `${sevPrefix}${event.vendor}: ${event.title} (+${event.stats?.additions ?? 0}/-${event.stats?.deletions ?? 0})`
    const entryUrl = `${cleanBase}/#event=${encodeURIComponent(event.eventId)}`
    const riskCategories = (event.riskTags || [])
      .map((tag) => `    <category term="${escapeXml(tag)}"/>`)
      .join('\n')

    return [
      '  <entry>',
      `    <id>urn:drift.codin.gg:event:${escapeXml(event.eventId)}</id>`,
      `    <title>${escapeXml(entryTitle)}</title>`,
      `    <link href="${escapeXml(entryUrl)}" rel="alternate" type="text/html"/>`,
      `    <updated>${escapeXml(event.detectedAt)}</updated>`,
      `    <category term="${escapeXml(event.category)}"/>`,
      riskCategories,
      `    <content type="html">${escapeXml(renderEntryHtml(event))}</content>`,
      '  </entry>'
    ].filter(Boolean).join('\n')
  }).join('\n')

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `  <id>${escapeXml(feedId)}</id>`,
    `  <title>${escapeXml(title)}</title>`,
    `  <link href="${escapeXml(feedId)}" rel="self" type="application/atom+xml"/>`,
    `  <link href="${escapeXml(`${cleanBase}/`)}" rel="alternate" type="text/html"/>`,
    `  <updated>${escapeXml(feedUpdated)}</updated>`,
    '  <author><name>drift.codin.gg</name></author>',
    entriesXml,
    '</feed>',
    ''
  ].filter((line, idx, arr) => !(line === '' && idx === arr.length - 2)).join('\n')
}

/**
 * Renders a JSON Feed 1.1 document (`/feed.json`) for webhook and automation consumers.
 * @param {{ title: string, feedPath?: string, baseUrl?: string, events: object[] }} options
 * @returns {string}
 */
export function renderJsonFeed ({
  title,
  feedPath = '/feed.json',
  baseUrl = 'https://drift.codin.gg',
  events = []
}) {
  const cleanBase = String(baseUrl).replace(/\/+$/, '')
  const cleanPath = feedPath.startsWith('/') ? feedPath : `/${feedPath}`

  const payload = {
    version: 'https://jsonfeed.org/version/1.1',
    title,
    home_page_url: `${cleanBase}/`,
    feed_url: `${cleanBase}${cleanPath}`,
    authors: [{ name: 'drift.codin.gg', url: `${cleanBase}/` }],
    items: events.map((event) => ({
      id: `urn:drift.codin.gg:event:${event.eventId}`,
      url: `${cleanBase}/#event=${encodeURIComponent(event.eventId)}`,
      external_url: event.sourceUrl,
      title: `${event.vendor}: ${event.title} (+${event.stats?.additions ?? 0}/-${event.stats?.deletions ?? 0})`,
      content_html: renderEntryHtml(event),
      date_published: event.detectedAt,
      tags: [event.category, ...(event.riskTags || [])].filter(Boolean),
      _drift: {
        targetId: event.targetId,
        vendor: event.vendor,
        group: event.group ?? null,
        severity: event.severity ?? 'medium',
        stats: event.stats ?? { additions: 0, deletions: 0 },
        deltas: event.deltas ?? [],
        previousSha256: event.previousSha256 ?? null,
        currentSha256: event.currentSha256 ?? null,
        prevEventSha256: event.prevEventSha256 ?? null,
        eventSha256: event.eventSha256 ?? null,
        waybackUrl: event.waybackUrl ?? null
      }
    }))
  }

  return `${JSON.stringify(payload, null, 2)}\n`
}

/**
 * Renders an OPML 2.0 subscription directory covering global, category, risk-tag, and vendor feeds.
 * @param {{ baseUrl?: string, categories: string[], riskTags: string[], vendors: Array<{ vendor: string, slug: string }>, updatedAt: string }} options
 * @returns {string}
 */
export function renderOpml ({
  baseUrl = 'https://drift.codin.gg',
  categories = [],
  riskTags = [],
  vendors = [],
  updatedAt
}) {
  const cleanBase = String(baseUrl).replace(/\/+$/, '')

  const outline = (text, xmlPath) =>
    `      <outline type="rss" text="${escapeXml(text)}" title="${escapeXml(text)}" xmlUrl="${escapeXml(`${cleanBase}${xmlPath}`)}" htmlUrl="${escapeXml(`${cleanBase}/`)}"/>`

  const categoryOutlines = categories.map((c) => outline(`Category: ${c}`, `/feeds/${c}.xml`)).join('\n')
  const riskOutlines = riskTags.map((tag) => outline(`Risk: ${tag}`, `/feeds/risk/${tag}.xml`)).join('\n')
  const vendorOutlines = vendors.map((v) => outline(v.vendor, `/feeds/vendors/${v.slug}.xml`)).join('\n')

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<opml version="2.0">',
    '  <head>',
    '    <title>drift.codin.gg — All Policy &amp; Quota Feeds</title>',
    `    <dateModified>${escapeXml(updatedAt)}</dateModified>`,
    '  </head>',
    '  <body>',
    `    <outline type="rss" text="drift.codin.gg — Global Feed" title="drift.codin.gg — Global Feed" xmlUrl="${escapeXml(`${cleanBase}/feed.xml`)}" htmlUrl="${escapeXml(`${cleanBase}/`)}"/>`,
    '    <outline text="By Document Category">',
    categoryOutlines,
    '    </outline>',
    '    <outline text="By Risk Classification">',
    riskOutlines,
    '    </outline>',
    '    <outline text="By Vendor">',
    vendorOutlines,
    '    </outline>',
    '  </body>',
    '</opml>',
    ''
  ].filter(Boolean).join('\n')
}

function elapsedFullDays (isoTimestamp, nowInstant) {
  const refInstant = Temporal.Instant.from(isoTimestamp)
  // Validate UTC PlainDate conversion while computing exact 24-hour elapsed intervals.
  Temporal.PlainDate.from(refInstant.toZonedDateTimeISO('UTC'))
  const hours = nowInstant.since(refInstant, { largestUnit: 'hours' }).hours
  return Math.max(0, Math.floor(hours / 24))
}

/**
 * Computes badge status text and color using Node.js v26 Temporal.Instant 24-hour duration math.
 * @param {{ sha256?: string | null, health?: string, firstSeenAt?: string | null, lastChangedAt?: string | null } | undefined} targetState
 * @param {Temporal.Instant} [nowInstant]
 * @returns {{ label: string, statusText: string, colorHex: string }}
 */
export function computeBadgeStatus (targetState, nowInstant = Temporal.Now.instant()) {
  if (!targetState) {
    return {
      label: 'drift',
      statusText: 'pending',
      colorHex: '#64748b'
    }
  }

  if (targetState.health === 'degraded') {
    return {
      label: 'drift',
      statusText: 'degraded',
      colorHex: '#b45309'
    }
  }

  if (targetState.lastChangedAt) {
    const days = elapsedFullDays(targetState.lastChangedAt, nowInstant)
    if (days <= 7) {
      return {
        label: 'drift',
        statusText: days === 0 ? 'changed today' : `changed ${days}d ago`,
        colorHex: days <= 2 ? '#dc2626' : '#d97706'
      }
    }

    return {
      label: 'drift',
      statusText: `stable ${days}d`,
      colorHex: '#16a34a'
    }
  }

  if (targetState.firstSeenAt) {
    const days = elapsedFullDays(targetState.firstSeenAt, nowInstant)
    return {
      label: 'drift',
      statusText: `stable ${days}d`,
      colorHex: days > 7 ? '#16a34a' : '#475569'
    }
  }

  return {
    label: 'drift',
    statusText: 'pending',
    colorHex: '#64748b'
  }
}

/**
 * Renders a crisp flat shields-style SVG status badge.
 * @param {{ label?: string, statusText: string, colorHex: string }} options
 * @returns {string}
 */
export function renderBadgeSvg ({ label = 'drift', statusText, colorHex }) {
  const labelWidth = Math.max(36, label.length * 7 + 12)
  const statusWidth = Math.max(54, statusText.length * 6.5 + 14)
  const totalWidth = Math.round(labelWidth + statusWidth)
  const labelX = Math.round(labelWidth / 2)
  const statusX = Math.round(labelWidth + statusWidth / 2)

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="20" role="img" aria-label="${escapeXml(label)}: ${escapeXml(statusText)}">`,
    `  <title>${escapeXml(label)}: ${escapeXml(statusText)}</title>`,
    `  <clipPath id="r"><rect width="${totalWidth}" height="20" rx="3" fill="#fff"/></clipPath>`,
    '  <g clip-path="url(#r)">',
    `    <rect width="${labelWidth}" height="20" fill="#18181b"/>`,
    `    <rect x="${labelWidth}" width="${statusWidth}" height="20" fill="${escapeXml(colorHex)}"/>`,
    '  </g>',
    '  <g fill="#fff" text-anchor="middle" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="11">',
    `    <text x="${labelX}" y="14">${escapeXml(label)}</text>`,
    `    <text x="${statusX}" y="14">${escapeXml(statusText)}</text>`,
    '  </g>',
    '</svg>',
    ''
  ].join('\n')
}
