import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

export const VALID_CATEGORIES = Object.freeze([
  'tos',
  'privacy',
  'ai-policy',
  'pricing',
  'subprocessors',
  'acceptable-use'
])

export const VALID_ROOT_TAGS = Object.freeze(['main', 'article', 'body'])

export const VALID_FORMATS = Object.freeze(['html', 'markdown', 'json', 'openapi'])

export const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const FALLBACK_MANIFEST = {
  vendor: 'drift.codin.gg',
  group: 'devtools',
  targets: [
    {
      id: 'github-terms-of-service',
      vendor: 'GitHub',
      group: 'devtools',
      title: 'GitHub Terms of Service',
      category: 'tos',
      url: 'https://docs.github.com/en/site-policy/github-terms/github-terms-of-service',
      format: 'html',
      extractRootTag: 'article',
      minExpectedChars: 1500,
      ignorePatterns: []
    }
  ]
}

function isPlainObject (value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function assertNonEmptyString (value, field, label) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${label}: "${field}" must be a non-empty string`)
  }
  return value.trim()
}

function validateHttpsUrl (rawValue, field, label) {
  const rawUrl = assertNonEmptyString(rawValue, field, label)
  let parsedUrl
  try {
    parsedUrl = new URL(rawUrl)
  } catch {
    throw new Error(`${label}: invalid ${field} "${rawUrl}"`)
  }
  if (parsedUrl.protocol !== 'https:') {
    throw new Error(`${label}: ${field} must use https:// (${rawUrl})`)
  }
  return parsedUrl.toString()
}

function resolveDirPath (targetsDir) {
  if (targetsDir instanceof URL) {
    return fileURLToPath(targetsDir)
  }
  return targetsDir
}

/**
 * Infers content format from a URL extension if not explicitly configured.
 * @param {string} urlString
 * @param {string} [defaultFormat='html']
 * @returns {'html' | 'markdown' | 'json' | 'openapi'}
 */
export function inferFormatFromUrl (urlString, defaultFormat = 'html') {
  try {
    const pathname = new URL(urlString).pathname.toLowerCase()
    if (pathname.endsWith('.md') || pathname.endsWith('.mdx') || pathname.endsWith('.txt')) {
      return 'markdown'
    }
    if (pathname.endsWith('.json')) {
      return 'json'
    }
  } catch {
    // Fall back to defaultFormat below.
  }
  return VALID_FORMATS.includes(defaultFormat) ? defaultFormat : 'html'
}

/**
 * Validates and normalizes a single target manifest entry.
 * @param {unknown} raw
 * @param {{ vendor?: string, group?: string, sourceFile?: string }} [context]
 */
export function validateTarget (raw, context = {}) {
  const sourceLabel = context.sourceFile || 'target'
  if (!isPlainObject(raw)) {
    throw new Error(`${sourceLabel}: target entry must be a plain object`)
  }

  const id = assertNonEmptyString(raw.id, 'id', sourceLabel)
  if (!ID_PATTERN.test(id)) {
    throw new Error(`${sourceLabel}: invalid kebab-case id "${id}"`)
  }

  const label = `${sourceLabel}#${id}`
  const vendor = assertNonEmptyString(raw.vendor ?? context.vendor, 'vendor', label)
  const group = assertNonEmptyString(raw.group ?? context.group ?? 'general', 'group', label)
  const title = assertNonEmptyString(raw.title, 'title', label)
  const category = assertNonEmptyString(raw.category, 'category', label)

  if (!VALID_CATEGORIES.includes(category)) {
    throw new Error(`${label}: invalid category "${category}"`)
  }

  const url = validateHttpsUrl(raw.url, 'url', label)

  const format = raw.format === undefined
    ? 'html'
    : assertNonEmptyString(raw.format, 'format', label)

  if (!VALID_FORMATS.includes(format)) {
    throw new Error(`${label}: invalid format "${format}"`)
  }

  let fallbackUrl = null
  let fallbackFormat = null
  if (raw.fallbackUrl !== undefined && raw.fallbackUrl !== null) {
    fallbackUrl = validateHttpsUrl(raw.fallbackUrl, 'fallbackUrl', label)
    if (raw.fallbackFormat !== undefined && raw.fallbackFormat !== null) {
      fallbackFormat = assertNonEmptyString(raw.fallbackFormat, 'fallbackFormat', label)
      if (!VALID_FORMATS.includes(fallbackFormat)) {
        throw new Error(`${label}: invalid fallbackFormat "${fallbackFormat}"`)
      }
    } else {
      fallbackFormat = inferFormatFromUrl(fallbackUrl, format)
    }
  } else if (raw.fallbackFormat !== undefined && raw.fallbackFormat !== null) {
    throw new Error(`${label}: "fallbackFormat" requires "fallbackUrl"`)
  }

  const extractRootTag = raw.extractRootTag === undefined
    ? 'main'
    : assertNonEmptyString(raw.extractRootTag, 'extractRootTag', label)

  if (!VALID_ROOT_TAGS.includes(extractRootTag)) {
    throw new Error(`${label}: invalid extractRootTag "${extractRootTag}"`)
  }

  const minExpectedChars = raw.minExpectedChars === undefined ? 1000 : raw.minExpectedChars
  if (!Number.isInteger(minExpectedChars) || minExpectedChars < 200) {
    throw new Error(`${label}: "minExpectedChars" must be an integer >= 200`)
  }

  const rawPatterns = raw.ignorePatterns === undefined ? [] : raw.ignorePatterns
  if (!Array.isArray(rawPatterns)) {
    throw new Error(`${label}: "ignorePatterns" must be an array of RegExp strings`)
  }

  const ignorePatterns = rawPatterns.map((pattern, index) => {
    if (typeof pattern !== 'string') {
      throw new Error(`${label}: ignorePatterns[${index}] must be a string`)
    }
    try {
      RegExp(pattern, 'gmi')
    } catch (err) {
      throw new Error(`${label}: invalid ignorePatterns[${index}] "${pattern}": ${err.message}`)
    }
    return pattern
  })

  return {
    id,
    vendor,
    group,
    title,
    category,
    url,
    format,
    fallbackUrl,
    fallbackFormat,
    extractRootTag,
    minExpectedChars,
    ignorePatterns
  }
}

/**
 * Seeds a fallback target manifest if a targets directory has no JSON files.
 * @param {string | URL} targetsDir
 */
export async function seedFallbackTargets (targetsDir) {
  const dirPath = resolveDirPath(targetsDir)
  await mkdir(dirPath, { recursive: true })
  const fallbackPath = join(dirPath, 'fallback.json')
  await writeFile(fallbackPath, `${JSON.stringify(FALLBACK_MANIFEST, null, 2)}\n`, 'utf8')
  return fallbackPath
}

/**
 * Loads and validates all target manifests in `targets/*.json`.
 * @param {string | URL} [targetsDir]
 */
export async function loadTargets (targetsDir = new URL('../targets', import.meta.url)) {
  const dirPath = resolveDirPath(targetsDir)
  await mkdir(dirPath, { recursive: true })

  let entries = await readdir(dirPath, { withFileTypes: true })
  let jsonFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .sort()

  if (jsonFiles.length === 0) {
    await seedFallbackTargets(dirPath)
    entries = await readdir(dirPath, { withFileTypes: true })
    jsonFiles = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => entry.name)
      .sort()
  }

  const targets = []
  const seenIds = new Set()

  for (const fileName of jsonFiles) {
    const filePath = join(dirPath, fileName)
    const rawText = await readFile(filePath, 'utf8')
    let parsed
    try {
      parsed = JSON.parse(rawText)
    } catch (err) {
      throw new Error(`${fileName}: invalid JSON (${err.message})`)
    }

    let list
    let context = { sourceFile: fileName }
    if (Array.isArray(parsed)) {
      list = parsed
    } else if (isPlainObject(parsed) && Array.isArray(parsed.targets)) {
      list = parsed.targets
      context = {
        sourceFile: fileName,
        vendor: typeof parsed.vendor === 'string' ? parsed.vendor : undefined,
        group: typeof parsed.group === 'string' ? parsed.group : undefined
      }
    } else {
      throw new Error(`${fileName}: manifest must be an array or an object with a "targets" array`)
    }

    for (const item of list) {
      const validated = validateTarget(item, context)
      if (seenIds.has(validated.id)) {
        throw new Error(`${fileName}: duplicate target id "${validated.id}"`)
      }
      seenIds.add(validated.id)
      targets.push(validated)
    }
  }

  return targets
}
