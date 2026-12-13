import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { computeDiff, computeWordTokens } from '../src/diff.js'

describe('Myers O(ND) line and word diff engine', () => {
  it('returns zero changes and empty hunks for identical or empty inputs', () => {
    assert.deepEqual(computeDiff('a\nb\n', 'a\nb\n'), {
      stats: { additions: 0, deletions: 0 },
      hunks: []
    })
    assert.deepEqual(computeDiff('', ''), {
      stats: { additions: 0, deletions: 0 },
      hunks: []
    })
  })

  it('computes pure additions and pure deletions with accurate line coordinates', () => {
    const added = computeDiff('', 'Line one.\nLine two.\n')
    assert.deepEqual(added.stats, { additions: 2, deletions: 0 })
    assert.equal(added.hunks.length, 1)
    assert.equal(added.hunks[0].oldStart, 1)
    assert.equal(added.hunks[0].oldLines, 0)
    assert.equal(added.hunks[0].newStart, 1)
    assert.equal(added.hunks[0].newLines, 2)

    const deleted = computeDiff('Only line.\n', '')
    assert.deepEqual(deleted.stats, { additions: 0, deletions: 1 })
    assert.equal(deleted.hunks[0].oldStart, 1)
    assert.equal(deleted.hunks[0].oldLines, 1)
    assert.equal(deleted.hunks[0].newStart, 1)
    assert.equal(deleted.hunks[0].newLines, 0)
  })

  it('attaches word-level tokens for adjacent del/add line pairs', () => {
    const oldDoc = [
      '# Limits',
      'Free tier includes 100,000 requests per day.',
      'Billing occurs monthly.',
      ''
    ].join('\n')

    const newDoc = [
      '# Limits',
      'Free tier includes 25,000 requests per day.',
      'Billing occurs monthly.',
      ''
    ].join('\n')

    const diff = computeDiff(oldDoc, newDoc, 1)
    assert.deepEqual(diff.stats, { additions: 1, deletions: 1 })
    assert.equal(diff.hunks.length, 1)

    const delLine = diff.hunks[0].lines.find((l) => l.type === 'del')
    const addLine = diff.hunks[0].lines.find((l) => l.type === 'add')
    assert.ok(Array.isArray(delLine.tokens))
    assert.deepEqual(delLine.tokens, addLine.tokens)
    assert.ok(delLine.tokens.some((t) => t.type === 'del' && t.value === '100'))
    assert.ok(addLine.tokens.some((t) => t.type === 'add' && t.value === '25'))
  })

  it('merges overlapping context windows and separates distant hunks', () => {
    const base = Array.from({ length: 14 }, (_, i) => `Line ${i + 1}.`)
    const updated = [...base]
    updated[2] = 'Line 3 changed.'
    updated[11] = 'Line 12 changed.'

    const diff = computeDiff(base.join('\n'), updated.join('\n'), 2)
    assert.equal(diff.hunks.length, 2)
    assert.deepEqual(diff.stats, { additions: 2, deletions: 2 })

    const merged = computeDiff(base.join('\n'), (() => {
      const arr = [...base]
      arr[2] = 'Line 3 changed.'
      arr[5] = 'Line 6 changed.'
      return arr.join('\n')
    })(), 2)
    assert.equal(merged.hunks.length, 1)
  })

  it('falls back cleanly on oversized documents exceeding line and edit-distance guards', () => {
    const oldLines = []
    const newLines = []
    for (let i = 0; i < 60; i += 1) {
      oldLines.push(`Shared anchor ${i}`)
      newLines.push(`Shared anchor ${i}`)
      if (i === 10) {
        for (let k = 0; k < 25; k += 1) oldLines.push(`Old unique clause ${k}`)
        for (let k = 0; k < 25; k += 1) newLines.push(`New unique clause ${k}`)
      }
      if (i === 40) {
        for (let k = 0; k < 420; k += 1) oldLines.push(`Large old block ${k}`)
        for (let k = 0; k < 420; k += 1) newLines.push(`Large new block ${k}`)
      }
    }

    const diff = computeDiff(oldLines.join('\n'), newLines.join('\n'), 1, {
      maxLinesGuard: 100,
      maxEditDistance: 10
    })

    assert.equal(diff.stats.deletions, 445)
    assert.equal(diff.stats.additions, 445)
    assert.equal(diff.hunks.length, 2)
  })

  it('handles oversized token lines via word-token edit guard fallback', () => {
    const a = Array.from({ length: 450 }, (_, i) => `old${i}`).join(' ')
    const b = Array.from({ length: 450 }, (_, i) => `new${i}`).join(' ')
    const tokens = computeWordTokens(a, b)
    assert.ok(tokens.some((t) => t.type === 'del'))
    assert.ok(tokens.some((t) => t.type === 'add'))
  })
})
