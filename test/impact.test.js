import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { computeDiff } from '../src/diff.js'
import { classifyDiff } from '../src/classify.js'
import { analyzeImpact } from '../src/impact.js'

describe('semantic quota delta extractor and drift severity analyzer', () => {
  it('detects severe quota cuts and price increases as critical severity', () => {
    const oldMd = [
      'Free tier includes 100,000 requests per day.',
      'Overage usage is billed at $0.10 per GB.',
      ''
    ].join('\n')
    const newMd = [
      'Free tier includes 25,000 requests per day.',
      'Overage usage is billed at $0.25 per GB.',
      ''
    ].join('\n')

    const diff = computeDiff(oldMd, newMd)
    const tags = classifyDiff(diff.hunks)
    const impact = analyzeImpact(diff.hunks, tags)

    assert.equal(impact.severity, 'critical')
    assert.equal(impact.deltas.length, 2)
    assert.deepEqual(impact.deltas[0], {
      kind: 'quota',
      before: '100,000 requests',
      after: '25,000 requests',
      pctChange: -75,
      direction: 'tightened',
      summary: 'Quota/limit reduced: 100,000 requests -> 25,000 requests (-75%)'
    })
    assert.deepEqual(impact.deltas[1], {
      kind: 'price',
      before: '$0.10',
      after: '$0.25',
      pctChange: 150,
      direction: 'tightened',
      summary: 'Price/fee increased: $0.10 -> $0.25 (+150%)'
    })
  })

  it('detects quota expansions, price cuts, retention window shifts, and magnitude suffixes', () => {
    const oldMd = [
      'Pro plan includes 1 million credits.',
      'Platform commission fee is 5%.',
      'Audit logs are retained for 30 days.',
      'Free plan starts at $0.',
      ''
    ].join('\n')
    const newMd = [
      'Pro plan includes 2 million credits.',
      'Platform commission fee is 3%.',
      'Audit logs are retained for 90 days.',
      'Free plan starts at $5.',
      ''
    ].join('\n')

    const diff = computeDiff(oldMd, newMd)
    const impact = analyzeImpact(diff.hunks, ['PRICING_QUOTA', 'DATA_RETENTION'])

    assert.equal(impact.severity, 'high')
    assert.ok(impact.deltas.some((d) => d.kind === 'quota' && d.direction === 'relaxed' && d.pctChange === 100))
    assert.ok(impact.deltas.some((d) => d.kind === 'price' && d.direction === 'relaxed' && d.pctChange === -40))
    assert.ok(impact.deltas.some((d) => d.kind === 'retention' && d.direction === 'tightened' && d.pctChange === 200))
    assert.ok(impact.deltas.some((d) => d.kind === 'price' && d.pctChange === null && d.direction === 'tightened'))
  })

  it('detects AI training, opt-in/opt-out, and arbitration policy flips in both directions', () => {
    const tightenDiff = computeDiff(
      'We will not use Customer Content to train models.\nData sharing is opt-in.\nDisputes go to court.\n',
      'We may use Customer Content to train models unless you opt-out of training.\nData sharing is opt-out.\nDisputes require binding arbitration.\n'
    )
    const tighten = analyzeImpact(tightenDiff.hunks, ['AI_TRAINING', 'ARBITRATION_WAIVER'])
    assert.equal(tighten.severity, 'critical')
    assert.equal(tighten.deltas.filter((d) => d.kind === 'policy' && d.direction === 'tightened').length, 3)

    const relaxDiff = computeDiff(
      'We may train models on inputs.\nTelemetry is opt-out.\nLogs are retained for 90 days.\n',
      'We will not train models on inputs.\nTelemetry is opt-in.\nLogs are retained for 14 days.\n'
    )
    const relax = analyzeImpact(relaxDiff.hunks, [])
    assert.equal(relax.severity, 'medium')
    assert.ok(relax.deltas.every((d) => d.direction === 'relaxed'))
  })

  it('ignores calendar years/dates and marks pure copyedits as editorial severity', () => {
    const copyDiff = computeDiff(
      'Effective Jan 15, 2025.\nFixed a minor spelling issue in documentation.\n',
      'Effective Dec 14, 2026.\nCorrected a minor spelling issue in documentation.\n'
    )
    const impact = analyzeImpact(copyDiff.hunks, [])
    assert.equal(impact.severity, 'editorial')
    assert.deepEqual(impact.deltas, [])

    assert.deepEqual(analyzeImpact(null, null), { severity: 'editorial', deltas: [] })
  })
})
