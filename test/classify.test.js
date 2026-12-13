import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { RISK_PATTERNS, classifyDiff } from '../src/classify.js'

describe('clause risk classifier', () => {
  it('defines all 7 required risk patterns', () => {
    assert.deepEqual(Object.keys(RISK_PATTERNS).sort(), [
      'AI_TRAINING',
      'ARBITRATION_WAIVER',
      'DATA_RETENTION',
      'INDEMNITY_LIABILITY',
      'PRICING_QUOTA',
      'RATE_LIMIT',
      'SUBPROCESSOR_ADDED'
    ])
  })

  it('detects every risk category from added and deleted lines and returns sorted unique tags', () => {
    const hunks = [
      {
        lines: [
          { type: 'eq', value: 'We may use customer data for training and arbitration.' },
          { type: 'add', value: 'We may use inputs for machine learning model fine-tuning unless you opt-out of training.' },
          { type: 'del', value: 'Free tier includes $20 monthly credit and 100 GB bandwidth.' },
          { type: 'add', value: 'Requests per minute (RPM) may trigger HTTP 429 throttling.' },
          { type: 'add', value: 'Disputes are subject to binding arbitration and class-action waiver.' },
          { type: 'del', value: 'Zero data retention applies with 30 days after termination deletion period.' },
          { type: 'add', value: 'Added Acme Inc. as a third-party sub-processor under Standard Contractual Clauses.' },
          { type: 'add', value: 'Aggregate liability is capped and consequential damages are excluded.' }
        ]
      }
    ]

    assert.deepEqual(classifyDiff(hunks), [
      'AI_TRAINING',
      'ARBITRATION_WAIVER',
      'DATA_RETENTION',
      'INDEMNITY_LIABILITY',
      'PRICING_QUOTA',
      'RATE_LIMIT',
      'SUBPROCESSOR_ADDED'
    ])
  })

  it('ignores context (eq) lines and handles empty inputs', () => {
    assert.deepEqual(classifyDiff([]), [])
    assert.deepEqual(classifyDiff(null), [])
    assert.deepEqual(
      classifyDiff([
        {
          lines: [
            { type: 'eq', value: 'Free tier pricing, rate limit, arbitration, AI training, subprocessor, data retention, indemnity.' },
            { type: 'add', value: 'Fixed a typo in the section heading.' }
          ]
        }
      ]),
      []
    )
  })
})
