import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  ID_PATTERN,
  VALID_CATEGORIES,
  VALID_FORMATS,
  VALID_ROOT_TAGS,
  inferFormatFromUrl,
  loadTargets,
  seedFallbackTargets,
  validateTarget
} from '../src/schema.js'

describe('schema validator and manifest loader', () => {
  it('loads and validates all 50 user-supplied targets in targets/', async () => {
    const targets = await loadTargets()
    assert.equal(targets.length, 50)

    const ids = new Set(targets.map((t) => t.id))
    assert.equal(ids.size, 50)

    for (const target of targets) {
      assert.match(target.id, ID_PATTERN)
      assert.ok(VALID_CATEGORIES.includes(target.category))
      assert.ok(VALID_FORMATS.includes(target.format))
      assert.ok(VALID_ROOT_TAGS.includes(target.extractRootTag))
      assert.ok(target.url.startsWith('https://'))
      assert.ok(target.minExpectedChars >= 200)
      assert.ok(Array.isArray(target.ignorePatterns))
    }
  })

  it('applies default format, fallbackUrl, extractRootTag, minExpectedChars, and context fields', () => {
    const validated = validateTarget(
      {
        id: 'acme-terms',
        title: 'Acme Terms of Service',
        category: 'tos',
        url: 'https://acme.example/terms'
      },
      { vendor: 'Acme Corp', group: 'saas' }
    )

    assert.deepEqual(validated, {
      id: 'acme-terms',
      vendor: 'Acme Corp',
      group: 'saas',
      title: 'Acme Terms of Service',
      category: 'tos',
      url: 'https://acme.example/terms',
      format: 'html',
      fallbackUrl: null,
      fallbackFormat: null,
      extractRootTag: 'main',
      minExpectedChars: 1000,
      ignorePatterns: []
    })
  })

  it('supports markdown/json/openapi formats and infers fallbackFormat from fallbackUrl', () => {
    const mdFallback = validateTarget({
      id: 'acme-limits',
      vendor: 'Acme',
      title: 'Acme Limits',
      category: 'pricing',
      url: 'https://acme.example/docs/limits',
      fallbackUrl: 'https://acme.example/docs/limits.md'
    })
    assert.equal(mdFallback.fallbackUrl, 'https://acme.example/docs/limits.md')
    assert.equal(mdFallback.fallbackFormat, 'markdown')

    const explicitJson = validateTarget({
      id: 'acme-openapi',
      vendor: 'Acme',
      title: 'Acme OpenAPI',
      category: 'pricing',
      format: 'openapi',
      url: 'https://acme.example/openapi.json',
      fallbackUrl: 'https://acme.example/v2/spec',
      fallbackFormat: 'json'
    })
    assert.equal(explicitJson.format, 'openapi')
    assert.equal(explicitJson.fallbackFormat, 'json')

    assert.equal(inferFormatFromUrl('https://acme.example/llms.txt'), 'markdown')
    assert.equal(inferFormatFromUrl('https://acme.example/pricing.json'), 'json')
    assert.equal(inferFormatFromUrl('https://acme.example/page', 'html'), 'html')
    assert.equal(inferFormatFromUrl('not a url', 'unknown'), 'html')
  })

  it('defaults group to "general" when omitted in both target and context', () => {
    const validated = validateTarget({
      id: 'beta-privacy',
      vendor: 'Beta',
      title: 'Beta Privacy Policy',
      category: 'privacy',
      url: 'https://beta.example/privacy'
    })
    assert.equal(validated.group, 'general')
  })

  it('rejects malformed target entries across all schema constraints', () => {
    const base = {
      id: 'valid-id',
      vendor: 'Vendor',
      title: 'Valid Title',
      category: 'pricing',
      url: 'https://example.com/pricing',
      extractRootTag: 'main',
      minExpectedChars: 500,
      ignorePatterns: ['Updated:\\s+\\d+']
    }

    assert.throws(() => validateTarget(null), /plain object/)
    assert.throws(() => validateTarget([]), /plain object/)
    assert.throws(() => validateTarget({ ...base, id: 'Bad_ID' }), /kebab-case/)
    assert.throws(() => validateTarget({ ...base, id: '' }), /non-empty string/)
    assert.throws(() => validateTarget({ ...base, vendor: '   ' }), /"vendor"/)
    assert.throws(() => validateTarget({ ...base, title: '' }), /"title"/)
    assert.throws(() => validateTarget({ ...base, category: 'unknown' }), /invalid category/)
    assert.throws(() => validateTarget({ ...base, format: 'pdf' }), /invalid format/)
    assert.throws(() => validateTarget({ ...base, url: 'not-a-url' }), /invalid url/)
    assert.throws(() => validateTarget({ ...base, url: 'http://example.com' }), /https:\/\//)
    assert.throws(() => validateTarget({ ...base, fallbackUrl: 'http://example.com' }), /https:\/\//)
    assert.throws(() => validateTarget({ ...base, fallbackFormat: 'markdown' }), /requires "fallbackUrl"/)
    assert.throws(() => validateTarget({ ...base, fallbackUrl: 'https://example.com/a', fallbackFormat: 'xml' }), /invalid fallbackFormat/)
    assert.throws(() => validateTarget({ ...base, extractRootTag: 'div' }), /invalid extractRootTag/)
    assert.throws(() => validateTarget({ ...base, minExpectedChars: 199 }), /minExpectedChars/)
    assert.throws(() => validateTarget({ ...base, minExpectedChars: 250.5 }), /minExpectedChars/)
    assert.throws(() => validateTarget({ ...base, ignorePatterns: 'abc' }), /must be an array/)
    assert.throws(() => validateTarget({ ...base, ignorePatterns: [123] }), /must be a string/)
    assert.throws(() => validateTarget({ ...base, ignorePatterns: ['[unclosed'] }), /invalid ignorePatterns/)
  })

  it('seeds fallback manifest when targets directory is empty and supports array manifests', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'drift-schema-'))
    try {
      const seeded = await loadTargets(tempDir)
      assert.equal(seeded.length, 1)
      assert.equal(seeded[0].id, 'github-terms-of-service')

      await writeFile(
        join(tempDir, 'array.json'),
        JSON.stringify([
          {
            id: 'array-entry',
            vendor: 'ArrayCo',
            title: 'Array Terms',
            category: 'subprocessors',
            url: 'https://array.example/subprocessors'
          }
        ]),
        'utf8'
      )
      const combined = await loadTargets(tempDir)
      assert.equal(combined.length, 2)
      assert.ok(combined.some((t) => t.id === 'array-entry'))
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('rejects invalid JSON, invalid manifest shape, and duplicate target ids', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'drift-schema-err-'))
    try {
      await seedFallbackTargets(tempDir)
      await writeFile(join(tempDir, 'dup.json'), JSON.stringify({
        targets: [
          {
            id: 'github-terms-of-service',
            vendor: 'GitHub',
            title: 'Duplicate',
            category: 'tos',
            url: 'https://docs.github.com/en/terms'
          }
        ]
      }), 'utf8')
      await assert.rejects(() => loadTargets(tempDir), /duplicate target id/)

      await rm(join(tempDir, 'dup.json'))
      await writeFile(join(tempDir, 'bad-shape.json'), JSON.stringify({ hello: 'world' }), 'utf8')
      await assert.rejects(() => loadTargets(tempDir), /"targets" array/)

      await rm(join(tempDir, 'bad-shape.json'))
      await writeFile(join(tempDir, 'bad.json'), '{not json', 'utf8')
      await assert.rejects(() => loadTargets(tempDir), /invalid JSON/)
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })
})
