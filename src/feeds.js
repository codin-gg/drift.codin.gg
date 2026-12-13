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
  const diffText = renderUnifiedDiffText(event.hunks)

  return [
    `<p><strong>${escapeXml(event.vendor)}</strong> — ${escapeXml(event.title)} (${escapeXml(event.category)})</p>`,
    `<p>Stats: +${event.stats?.additions ?? 0} / -${event.stats?.deletions ?? 0} | Risk Tags: ${escapeXml(tags)} | Source: <a href="${escapeXml(event.sourceUrl)}">${escapeXml(event.sourceUrl)}</a></p>`,
    `<pre>${escapeXml(diffText)}</pre>`
  ].join('\n')
}

/**
 * Renders an RFC 4287 Atom 1.0 XML feed for global or category drift events.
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
    const entryTitle = `${event.vendor}: ${event.title} (+${event.stats?.additions ?? 0}/-${event.stats?.deletions ?? 0})`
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
 * Computes badge status text and color using Node.js v26 Temporal math.
 * @param {{ firstSeenAt?: string | null, lastChangedAt?: string | null } | undefined} targetState
 * @param {Temporal.Instant} [nowInstant]
 * @returns {{ label: string, statusText: string, colorHex: string }}
 */
export function computeBadgeStatus (targetState, nowInstant = Temporal.Now.instant()) {
  const nowDate = nowInstant.toZonedDateTimeISO('UTC').toPlainDate()

  if (targetState?.lastChangedAt) {
    const changedDate = Temporal.Instant.from(targetState.lastChangedAt)
      .toZonedDateTimeISO('UTC')
      .toPlainDate()
    const days = Math.max(0, nowDate.since(changedDate, { largestUnit: 'days' }).days)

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

  if (targetState?.firstSeenAt) {
    const seenDate = Temporal.Instant.from(targetState.firstSeenAt)
      .toZonedDateTimeISO('UTC')
      .toPlainDate()
    const days = Math.max(0, nowDate.since(seenDate, { largestUnit: 'days' }).days)
    return {
      label: 'drift',
      statusText: `stable ${days}d`,
      colorHex: '#16a34a'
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
