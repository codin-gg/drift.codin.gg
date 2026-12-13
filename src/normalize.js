import { createHash } from 'node:crypto'

const NAMED_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  copy: '©',
  sect: '§',
  reg: '®',
  trade: '™',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  bull: '•',
  middot: '·'
})

const VOLATILE_PARAM_EXACT = new Set([
  'ref',
  '_gl',
  '_ga',
  'fbclid',
  'gclid',
  'msclkid',
  'nonce',
  'ts',
  'timestamp',
  'v',
  'cb',
  'cachebust'
])

const VOLATILE_PARAM_PREFIXES = ['utm_', 'mc_', '_gac_']

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr'
])

const ALWAYS_STRIP_TAGS = new Set([
  'nav', 'header', 'footer', 'aside', 'form', 'button', 'select', 'dialog'
])

const RAW_STRIP_TAGS = new Set([
  'script', 'style', 'svg', 'noscript', 'iframe', 'template', 'canvas'
])

const NOISY_ROLES = new Set([
  'navigation', 'banner', 'contentinfo', 'dialog', 'alertdialog'
])

const COOKIE_SIGNATURE_RE = /(?:cookie[-_]?(?:banner|consent|notice|modal|popup|bar)|onetrust|cybotcookiebot|gdpr[-_]?(?:banner|consent)|consent[-_]?banner)/i

// Quote-aware HTML attribute body so '>' inside Tailwind classes like class="[&>strong]:..." never closes a tag prematurely.
const QUOTED_ATTRS_SRC = '(?:\\s(?:"[^"]*"|\'[^\']*\'|[^\'">])*)'
const TAG_TOKEN_RE = /<\/?([a-zA-Z][a-zA-Z0-9:-]*)(?:\s(?:"[^"]*"|'[^']*'|[^'">])*)?>/g
const ANY_HTML_TAG_RE = /<\/?[a-zA-Z!/?](?:"[^"]*"|'[^']*'|[^'">])*>/g

const ABBREVIATIONS = [
  'U.S.C.', 'L.L.C.', 'e.g.', 'i.e.', 'etc.', 'vs.', 'v.',
  'U.S.', 'U.K.', 'E.U.', 'Sec.', 'Art.', 'Nos.', 'No.',
  'Figs.', 'Fig.', 'Inc.', 'Corp.', 'Ltd.', 'LLC.', 'Co.',
  'Dr.', 'Mrs.', 'Mr.', 'Ms.', 'St.',
  'Jan.', 'Feb.', 'Mar.', 'Apr.', 'Jun.', 'Jul.', 'Aug.',
  'Sept.', 'Sep.', 'Oct.', 'Nov.', 'Dec.'
]

function escapeRegex (literal) {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const ABBREVIATION_RE = new RegExp(
  `(?<![A-Za-z0-9])(?:${ABBREVIATIONS.map(escapeRegex).join('|')})`,
  'g'
)

const SENTENCE_SPLIT_RE = /(?<=[.!?])\s+(?=[A-Z0-9"([])/

/**
 * Decodes named, decimal, and hex HTML entities in a single pass.
 * @param {string} text
 * @returns {string}
 */
export function decodeEntities (text) {
  if (!text) return ''
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16)
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        return code === 0xa0 ? ' ' : String.fromCodePoint(code)
      }
      return full
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10)
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        return code === 0xa0 ? ' ' : String.fromCodePoint(code)
      }
      return full
    }
    const key = entity.toLowerCase()
    return Object.hasOwn(NAMED_ENTITIES, key) ? NAMED_ENTITIES[key] : full
  })
}

/**
 * Resolves a link href against baseUrl and strips volatile tracking parameters.
 * Returns null for fragment-only or non-HTTP(S) schemes.
 * @param {string | null | undefined} href
 * @param {string} [baseUrl]
 * @returns {string | null}
 */
export function cleanLinkUrl (href, baseUrl = 'https://drift.codin.gg') {
  if (typeof href !== 'string') return null
  const trimmed = decodeEntities(href).trim()
  if (!trimmed || trimmed.startsWith('#')) return null
  if (/^(?:javascript|mailto|tel|data):/i.test(trimmed)) return null

  let parsed
  try {
    parsed = new URL(trimmed, baseUrl)
  } catch {
    return null
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null
  }

  // Strip Cloudflare Email Address Obfuscation links whose #hex XOR key mutates on every HTTP response.
  if (parsed.pathname.includes('/cdn-cgi/l/email-protection')) {
    return null
  }

  const keysToDelete = []
  for (const key of parsed.searchParams.keys()) {
    const lower = key.toLowerCase()
    const isVolatile = VOLATILE_PARAM_EXACT.has(lower) ||
      VOLATILE_PARAM_PREFIXES.some((prefix) => lower.startsWith(prefix))
    if (isVolatile) {
      keysToDelete.push(key)
    }
  }
  for (const key of keysToDelete) {
    parsed.searchParams.delete(key)
  }

  return parsed.toString()
}

/**
 * Strips raw non-content blocks (script, style, svg, noscript, iframe, etc.) using quote-safe tag scanning.
 * @param {string} html
 * @returns {string}
 */
function stripRawBlocks (html) {
  const out = html
    .replace(/<!DOCTYPE(?:"[^"]*"|'[^']*'|[^'">])*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')

  let result = ''
  let lastIndex = 0
  let activeTag = null
  let depth = 0

  for (const match of out.matchAll(TAG_TOKEN_RE)) {
    const full = match[0]
    const tagName = match[1].toLowerCase()
    const isClosing = full.startsWith('</')
    const isSelfClosing = full.endsWith('/>') || VOID_TAGS.has(tagName)

    if (activeTag) {
      if (tagName === activeTag) {
        if (isClosing) {
          depth -= 1
          if (depth <= 0) {
            activeTag = null
            depth = 0
            lastIndex = match.index + full.length
          }
        } else if (!isSelfClosing) {
          depth += 1
        }
      }
      continue
    }

    if (!isClosing && RAW_STRIP_TAGS.has(tagName)) {
      result += out.slice(lastIndex, match.index)
      if (isSelfClosing) {
        lastIndex = match.index + full.length
      } else {
        activeTag = tagName
        depth = 1
      }
    }
  }

  if (!activeTag) {
    result += out.slice(lastIndex)
  }
  return result
}

/**
 * Case-insensitively extracts the inner HTML of the largest matching balanced top-level root tag.
 * Picking the longest top-level match avoids tiny sidebar/product-card <article> elements preceding the main body.
 * @param {string} html
 * @param {string} preferredTag
 * @returns {string}
 */
function extractRootHtml (html, preferredTag) {
  const candidates = []
  for (const candidate of [preferredTag, 'main', 'article', 'body']) {
    if (candidate && !candidates.includes(candidate)) {
      candidates.push(candidate.toLowerCase())
    }
  }

  for (const targetTag of candidates) {
    const tagScanRe = new RegExp(`<(/?)${targetTag}${QUOTED_ATTRS_SRC}?>`, 'gi')
    let bestInner = null
    let openStart = -1
    let depth = 0
    let scanMatch

    while ((scanMatch = tagScanRe.exec(html)) !== null) {
      const isClosing = scanMatch[1] === '/'
      const isSelfClosing = scanMatch[0].endsWith('/>')

      if (!isClosing && !isSelfClosing) {
        if (depth === 0) {
          openStart = scanMatch.index + scanMatch[0].length
        }
        depth += 1
      } else if (isClosing && depth > 0) {
        depth -= 1
        if (depth === 0 && openStart !== -1) {
          const inner = html.slice(openStart, scanMatch.index)
          if (bestInner === null || inner.length > bestInner.length) {
            bestInner = inner
          }
          openStart = -1
        }
      }
    }

    if (depth > 0 && openStart !== -1) {
      const unclosedInner = html.slice(openStart)
      if (bestInner === null || unclosedInner.length > bestInner.length) {
        bestInner = unclosedInner
      }
    }

    if (bestInner !== null) {
      return bestInner
    }
  }

  return html
}

function hasNoisyAttributes (tagText) {
  if (/aria-hidden\s*=\s*(?:"true"|'true'|true\b)/i.test(tagText)) {
    return true
  }
  const roleMatch = /\brole\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tagText)
  if (roleMatch) {
    const roleValue = (roleMatch[1] ?? roleMatch[2] ?? roleMatch[3] ?? '').trim().toLowerCase()
    if (NOISY_ROLES.has(roleValue)) {
      return true
    }
  }
  const attrRe = /\b(?:id|class|aria-label|data-testid)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi
  for (const m of tagText.matchAll(attrRe)) {
    const attrVal = m[1] ?? m[2] ?? m[3] ?? ''
    if (COOKIE_SIGNATURE_RE.test(attrVal)) {
      return true
    }
  }
  return false
}

/**
 * Removes navigation, header, footer, aside, form, button, aria-hidden, and cookie containers.
 * @param {string} html
 * @returns {string}
 */
function stripBoilerplate (html) {
  let result = ''
  let lastIndex = 0
  let skipTag = null
  let skipDepth = 0

  for (const match of html.matchAll(TAG_TOKEN_RE)) {
    const full = match[0]
    const tagName = match[1].toLowerCase()
    const isClosing = full.startsWith('</')
    const isSelfClosing = full.endsWith('/>') || VOID_TAGS.has(tagName)

    if (skipTag) {
      if (tagName === skipTag) {
        if (isClosing) {
          skipDepth -= 1
          if (skipDepth <= 0) {
            skipTag = null
            skipDepth = 0
            lastIndex = match.index + full.length
          }
        } else if (!isSelfClosing) {
          skipDepth += 1
        }
      }
      continue
    }

    if (!isClosing && (ALWAYS_STRIP_TAGS.has(tagName) || hasNoisyAttributes(full))) {
      result += html.slice(lastIndex, match.index)
      if (isSelfClosing) {
        lastIndex = match.index + full.length
      } else {
        skipTag = tagName
        skipDepth = 1
      }
    }
  }

  if (!skipTag) {
    result += html.slice(lastIndex)
  }
  return result
}

function extractAttr (attrs, name) {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')
  const m = re.exec(attrs)
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : null
}

function stripTagsWithBoundaryGlue (fragment) {
  // Block/container spans introduce a space boundary so adjacent <span>Foo</span><span>Bar</span> never fuse into FooBar.
  const spaced = fragment.replace(
    /<\/?(?:div|p|br|span|li|section|article|h[1-6]|td|th)(?:\s(?:"[^"]*"|'[^']*'|[^'">])*)?>/gi,
    ' '
  )
  return decodeEntities(spaced.replace(ANY_HTML_TAG_RE, ''))
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t\r\n]+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim()
}

/**
 * Splits a normalized prose line into sentence-per-line strings without breaking abbreviations.
 * @param {string} line
 * @returns {string[]}
 */
export function splitSentences (line) {
  if (!line) return []
  const trimmed = line.trim()
  if (!trimmed) return []
  if (
    /^#{1,6}\s/.test(trimmed) ||
    /^\|.*\|$/.test(trimmed) ||
    trimmed === '---' ||
    /^\uE000PRE_\d+\uE000$/.test(trimmed)
  ) {
    return [trimmed]
  }

  let protectedLine = trimmed.replace(ABBREVIATION_RE, (abbr) => abbr.replace(/\./g, '\uE001'))
  protectedLine = protectedLine.replace(/\[[^\]]+\]\([^)]+\)/g, (link) => link.replace(/\./g, '\uE001'))

  return protectedLine
    .split(SENTENCE_SPLIT_RE)
    .map((part) => part.replace(/\uE001/g, '.').trim())
    .filter(Boolean)
}

function finalizeMarkdownAndHash (rawMarkdown, ignorePatterns) {
  let markdown = rawMarkdown

  // Strip empty markdown links `[](...)` and separate adjacent fused links `)[` -> `) [`.
  markdown = markdown
    .replace(/\[\s*\]\([^)]*\)/g, '')
    .replace(/\)\[(?=[^\]]+\]\()/g, ') [')

  const patterns = Array.isArray(ignorePatterns) ? ignorePatterns : []
  for (const pattern of patterns) {
    const re = new RegExp(pattern, 'gmi')
    markdown = markdown.replace(re, '')
  }

  const finalLines = markdown
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').replace(/\s+([,.;:!?])/g, '$1').trimEnd())

  const joined = finalLines.join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/(\n?- [^\n]+)\n{2,}(?=- )/g, '$1\n')
    .replace(/(\n?\|[^\n]+\|)\n{2,}(?=\|)/g, '$1\n')
    .trim()

  const finalMarkdown = joined ? `${joined}\n` : ''
  const sha256 = createHash('sha256').update(finalMarkdown, 'utf8').digest('hex')
  return { markdown: finalMarkdown, sha256 }
}

/**
 * Deterministically normalizes raw HTML into canonical sentence-per-line Markdown + SHA-256 hex.
 * @param {string} rawHtml
 * @param {{ url?: string, extractRootTag?: string, ignorePatterns?: string[] }} [target]
 * @returns {{ markdown: string, sha256: string }}
 */
export function normalizeHtml (rawHtml, target = {}) {
  const input = typeof rawHtml === 'string' ? rawHtml.replace(/\r\n?/g, '\n') : ''
  const rawStripped = stripRawBlocks(input)
  const scoped = extractRootHtml(rawStripped, target.extractRootTag || 'main')
  const cleanedHtml = stripBoilerplate(scoped)

  const preBlocks = []
  const codeSpans = []

  // Protect existing fenced markdown blocks first so normalizeHtml is idempotent on Markdown input.
  let work = cleanedHtml.replace(/^```[^\n]*\n[\s\S]*?^```$/gm, (block) => {
    const token = `\uE000PRE_${preBlocks.length}\uE000`
    preBlocks.push(block)
    return `\n\n${token}\n\n`
  })

  // Convert <pre> blocks into fenced Markdown blocks.
  const preRe = new RegExp(`<pre${QUOTED_ATTRS_SRC}?>([\\s\\S]*?)<\\/pre>`, 'gi')
  work = work.replace(preRe, (_full, inner) => {
    const codeText = decodeEntities(inner.replace(/<br\s*\/?>/gi, '\n').replace(ANY_HTML_TAG_RE, ''))
      .replace(/\u00a0/g, ' ')
      .replace(/^\n+|\n+$/g, '')
    const token = `\uE000PRE_${preBlocks.length}\uE000`
    preBlocks.push(codeText ? `\`\`\`\n${codeText}\n\`\`\`` : '```\n```')
    return `\n\n${token}\n\n`
  })

  // Protect existing inline backtick spans for idempotence.
  work = work.replace(/`([^`\n]+)`/g, (_full, inner) => {
    const token = `\uE000CODE_${codeSpans.length}\uE000`
    codeSpans.push(`\`${inner}\``)
    return token
  })

  // Convert inline <code>...</code> to backtick spans.
  const codeRe = new RegExp(`<code${QUOTED_ATTRS_SRC}?>([\\s\\S]*?)<\\/code>`, 'gi')
  work = work.replace(codeRe, (_full, inner) => {
    const text = stripTagsWithBoundaryGlue(inner)
    if (!text) return ''
    const token = `\uE000CODE_${codeSpans.length}\uE000`
    codeSpans.push(`\`${text}\``)
    return token
  })

  // Convert <a href="...">...</a> (preserving wrapped headings like <a><h3>Title</h3></a>).
  const baseUrl = target.url || 'https://drift.codin.gg'
  const anchorRe = new RegExp(`<a(${QUOTED_ATTRS_SRC}?)>([\\s\\S]*?)<\\/a>`, 'gi')
  work = work.replace(anchorRe, (_full, attrs, inner) => {
    const wrappedHeading = new RegExp(`^\\s*<h([1-6])${QUOTED_ATTRS_SRC}?>([\\s\\S]*?)<\\/h\\1>\\s*$`, 'i').exec(inner)
    const label = stripTagsWithBoundaryGlue(wrappedHeading ? wrappedHeading[2] : inner)
    if (!label) return ''
    const href = extractAttr(attrs || '', 'href')
    const cleanUrl = cleanLinkUrl(href, baseUrl)
    const formatted = cleanUrl ? `[${label}](${cleanUrl})` : label
    if (wrappedHeading) {
      return `\n\n${'#'.repeat(Number(wrappedHeading[1]))} ${formatted}\n\n`
    }
    return formatted
  })

  // Convert tables and table rows to pipe-delimited GFM Markdown rows with header separator.
  const tableRe = new RegExp(`<table${QUOTED_ATTRS_SRC}?>([\\s\\S]*?)<\\/table>`, 'gi')
  const trRe = new RegExp(`<tr${QUOTED_ATTRS_SRC}?>([\\s\\S]*?)<\\/tr>`, 'gi')
  const cellRe = new RegExp(`<(t[hd])${QUOTED_ATTRS_SRC}?>([\\s\\S]*?)<\\/t[hd]>`, 'gi')

  const renderRows = (fragment) => {
    let emittedHeaderSep = false
    return fragment.replace(trRe, (_full, rowInner) => {
      const cells = []
      let hasTh = false
      for (const cellMatch of rowInner.matchAll(cellRe)) {
        if (cellMatch[1].toLowerCase() === 'th') hasTh = true
        const cellText = stripTagsWithBoundaryGlue(cellMatch[2]).replace(/\|/g, '\\|')
        cells.push(cellText)
      }
      if (cells.length === 0) return ''
      const rowLine = `| ${cells.join(' | ')} |`
      if (hasTh && !emittedHeaderSep) {
        emittedHeaderSep = true
        const sepLine = `| ${cells.map(() => '---').join(' | ')} |`
        return `\n${rowLine}\n${sepLine}\n`
      }
      return `\n${rowLine}\n`
    })
  }

  work = work.replace(tableRe, (_full, tableInner) => `\n\n${renderRows(tableInner)}\n\n`)
  work = renderRows(work)

  // Convert headings <h1>..<h6> to Markdown headings.
  const headingRe = new RegExp(`<h([1-6])${QUOTED_ATTRS_SRC}?>([\\s\\S]*?)<\\/h\\1>`, 'gi')
  work = work.replace(headingRe, (_full, levelStr, inner) => {
    const headingText = stripTagsWithBoundaryGlue(inner)
    if (!headingText) return '\n\n'
    return `\n\n${'#'.repeat(Number(levelStr))} ${headingText}\n\n`
  })

  // Convert list items, breaks, horizontal rules, block boundaries, and inline tags with spacing glue.
  work = work
    .replace(new RegExp(`<li${QUOTED_ATTRS_SRC}?>`, 'gi'), '\n- ')
    .replace(/<\/li>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(new RegExp(`<hr${QUOTED_ATTRS_SRC}?\\/?>`, 'gi'), '\n\n---\n\n')
    .replace(
      new RegExp(`<\\/?(?:p|div|section|article|blockquote|ul|ol|dl|dt|dd|table|thead|tbody|tfoot|figure|figcaption|address|details|summary)${QUOTED_ATTRS_SRC}?>`, 'gi'),
      '\n\n'
    )
    .replace(new RegExp(`<\\/?span${QUOTED_ATTRS_SRC}?>`, 'gi'), ' ')
    .replace(ANY_HTML_TAG_RE, '')

  work = decodeEntities(work)
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')

  const expandedLines = []
  for (const rawLine of work.split('\n')) {
    const trimmed = rawLine.trim()
    if (!trimmed) {
      expandedLines.push('')
      continue
    }
    for (const sentence of splitSentences(trimmed)) {
      expandedLines.push(sentence)
    }
  }

  let markdown = expandedLines.join('\n')
  markdown = markdown.replace(/\uE000CODE_(\d+)\uE000/g, (_full, idx) => codeSpans[Number(idx)] ?? '')
  markdown = markdown.replace(/\uE000PRE_(\d+)\uE000/g, (_full, idx) => preBlocks[Number(idx)] ?? '')

  return finalizeMarkdownAndHash(markdown, target.ignorePatterns)
}

/**
 * Normalizes native Markdown / MDX / llms.txt sources into canonical sentence-per-line Markdown.
 * @param {string} rawMarkdown
 * @param {{ url?: string, ignorePatterns?: string[] }} [target]
 * @returns {{ markdown: string, sha256: string }}
 */
export function normalizeMarkdownSource (rawMarkdown, target = {}) {
  let work = typeof rawMarkdown === 'string'
    ? rawMarkdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
    : ''

  // Strip YAML frontmatter at start of file.
  work = work.replace(/^---\n[\s\S]*?\n---\n+/, '')

  const preBlocks = []
  const codeSpans = []

  work = work.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1$/gm, (block) => {
    const token = `\uE000PRE_${preBlocks.length}\uE000`
    preBlocks.push(block)
    return `\n\n${token}\n\n`
  })

  work = work.replace(/`([^`\n]+)`/g, (_full, inner) => {
    const token = `\uE000CODE_${codeSpans.length}\uE000`
    codeSpans.push(`\`${inner}\``)
    return token
  })

  // Strip HTML/MDX comments and top-level MDX import/export declarations outside code fences.
  work = work
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^\s*(?:import|export)\s+[^\n]+$/gm, '')
    .replace(ANY_HTML_TAG_RE, ' ')

  // Clean relative and tracking URLs inside Markdown links `[label](href)`.
  const baseUrl = target.url || 'https://drift.codin.gg'
  work = work.replace(/!?\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (full, rawLabel, rawHref) => {
    if (full.startsWith('![')) return ''
    const label = rawLabel.trim()
    if (!label) return ''
    const cleanUrl = cleanLinkUrl(rawHref, baseUrl)
    return cleanUrl ? `[${label}](${cleanUrl})` : label
  })

  work = decodeEntities(work)
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')

  const expandedLines = []
  for (const rawLine of work.split('\n')) {
    const trimmed = rawLine.trim()
    if (!trimmed) {
      expandedLines.push('')
      continue
    }
    for (const sentence of splitSentences(trimmed)) {
      expandedLines.push(sentence)
    }
  }

  let markdown = expandedLines.join('\n')
  markdown = markdown.replace(/\uE000CODE_(\d+)\uE000/g, (_full, idx) => codeSpans[Number(idx)] ?? '')
  markdown = markdown.replace(/\uE000PRE_(\d+)\uE000/g, (_full, idx) => preBlocks[Number(idx)] ?? '')

  return finalizeMarkdownAndHash(markdown, target.ignorePatterns)
}

function flattenJsonValue (value, pathPrefix, lines) {
  if (value === null || typeof value !== 'object') {
    lines.push(`${pathPrefix} = ${JSON.stringify(value)}`)
    return
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      lines.push(`${pathPrefix} = []`)
      return
    }
    for (let i = 0; i < value.length; i += 1) {
      flattenJsonValue(value[i], `${pathPrefix}[${i}]`, lines)
    }
    return
  }

  const keys = Object.keys(value).sort()
  if (keys.length === 0) {
    lines.push(`${pathPrefix} = {}`)
    return
  }

  for (const key of keys) {
    const segment = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(key)
      ? `.${key}`
      : `[${JSON.stringify(key)}]`
    flattenJsonValue(value[key], `${pathPrefix}${segment}`, lines)
  }
}

/**
 * Normalizes JSON or OpenAPI documents into deterministic sorted path-per-line records.
 * @param {string} rawJson
 * @param {{ ignorePatterns?: string[] }} [target]
 * @returns {{ markdown: string, sha256: string }}
 */
export function normalizeJsonSource (rawJson, target = {}) {
  const text = typeof rawJson === 'string' ? rawJson.trim() : ''
  if (!text) {
    return finalizeMarkdownAndHash('', target.ignorePatterns)
  }

  const parsed = JSON.parse(text)
  const lines = []
  flattenJsonValue(parsed, '$', lines)
  return finalizeMarkdownAndHash(lines.join('\n'), target.ignorePatterns)
}

/**
 * Dispatches content normalization by target format ('html' | 'markdown' | 'json' | 'openapi').
 * @param {string} rawBody
 * @param {{ format?: string, url?: string, extractRootTag?: string, ignorePatterns?: string[] }} [target]
 * @returns {{ markdown: string, sha256: string }}
 */
export function normalizeContent (rawBody, target = {}) {
  const format = target.format || 'html'
  if (format === 'markdown') {
    return normalizeMarkdownSource(rawBody, target)
  }
  if (format === 'json' || format === 'openapi') {
    return normalizeJsonSource(rawBody, target)
  }
  return normalizeHtml(rawBody, target)
}
