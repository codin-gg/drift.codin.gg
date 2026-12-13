const SCALE_MULTIPLIERS = Object.freeze({
  k: 1_000,
  thousand: 1_000,
  m: 1_000_000,
  million: 1_000_000,
  b: 1_000_000_000,
  billion: 1_000_000_000
})

const NUMERIC_TOKEN_RE = /(\$)?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(?:\s*(thousand|million|billion|[kmb]\b))?(?:\s*(%|gb|mb|tb|kb|requests?|rpm|tpm|rps|itpm|otpm|minutes?|mins?|hours?|hrs?|days?|months?|years?|seats?|users?|builds?|credits?|invocations?))?/gi

const MONTH_DATE_CONTEXT_RE = /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4}\b/gi

const PRICE_CONTEXT_RE = /\b(?:fee|fees|commission|overage|charge|cost|price|pricing|billed|billing|rate)\b/i
const RETENTION_CONTEXT_RE = /\b(?:retain(?:ed|s)?|retention|delet(?:e|ed|ion)|stored?|backup)\b/i

function parseExtractedNumbers (line) {
  const scrubbed = line.replace(MONTH_DATE_CONTEXT_RE, '')
  const out = []

  for (const match of scrubbed.matchAll(NUMERIC_TOKEN_RE)) {
    const rawDisplay = match[0].trim()
    const hasDollar = Boolean(match[1])
    const baseVal = Number.parseFloat(match[2].replace(/,/g, ''))
    if (!Number.isFinite(baseVal)) continue

    // Ignore standalone 4-digit calendar years when no unit or '$' is attached.
    const scaleKey = match[3] ? match[3].toLowerCase() : null
    const unit = match[4] ? match[4].toLowerCase() : null
    if (!hasDollar && !scaleKey && !unit && baseVal >= 1990 && baseVal <= 2100 && Number.isInteger(baseVal)) {
      continue
    }

    const mult = scaleKey ? (SCALE_MULTIPLIERS[scaleKey] ?? 1) : 1
    out.push({
      raw: rawDisplay,
      value: baseVal * mult,
      hasDollar,
      unit
    })
  }

  return out
}

function computePctChange (beforeVal, afterVal) {
  if (beforeVal === 0) return null
  return Math.round(((afterVal - beforeVal) / beforeVal) * 1000) / 10
}

function formatPct (pct) {
  if (pct === null) return ''
  return pct > 0 ? ` (+${pct}%)` : ` (${pct}%)`
}

function classifyNumericPair (delLine, addLine, beforeItem, afterItem) {
  const combinedContext = `${delLine} ${addLine}`
  const pctChange = computePctChange(beforeItem.value, afterItem.value)
  const isPrice = beforeItem.hasDollar || afterItem.hasDollar ||
    ((beforeItem.unit === '%' || afterItem.unit === '%') && PRICE_CONTEXT_RE.test(combinedContext))

  if (isPrice) {
    const direction = afterItem.value > beforeItem.value ? 'tightened' : 'relaxed'
    const verb = direction === 'tightened' ? 'Price/fee increased' : 'Price/fee reduced'
    return {
      kind: 'price',
      before: beforeItem.raw,
      after: afterItem.raw,
      pctChange,
      direction,
      summary: `${verb}: ${beforeItem.raw} -> ${afterItem.raw}${formatPct(pctChange)}`
    }
  }

  const isRetention = RETENTION_CONTEXT_RE.test(combinedContext) &&
    /^(?:days?|hours?|hrs?|months?|years?)$/.test(beforeItem.unit || afterItem.unit || '')

  if (isRetention) {
    const direction = afterItem.value > beforeItem.value ? 'tightened' : 'relaxed'
    const verb = direction === 'tightened' ? 'Retention window extended' : 'Retention window shortened'
    return {
      kind: 'retention',
      before: beforeItem.raw,
      after: afterItem.raw,
      pctChange,
      direction,
      summary: `${verb}: ${beforeItem.raw} -> ${afterItem.raw}${formatPct(pctChange)}`
    }
  }

  const direction = afterItem.value < beforeItem.value ? 'tightened' : 'relaxed'
  const verb = direction === 'tightened' ? 'Quota/limit reduced' : 'Quota/limit increased'
  return {
    kind: 'quota',
    before: beforeItem.raw,
    after: afterItem.raw,
    pctChange,
    direction,
    summary: `${verb}: ${beforeItem.raw} -> ${afterItem.raw}${formatPct(pctChange)}`
  }
}

function detectPolicyFlip (delText, addText) {
  const flips = []

  const delNoTrain = /\b(?:will not|do not|does not|never)\s+(?:use[^\n]{0,60}?\s+)?(?:train|fine-tun)/i.test(delText)
  const addNoTrain = /\b(?:will not|do not|does not|never)\s+(?:use[^\n]{0,60}?\s+)?(?:train|fine-tun)/i.test(addText)
  const addTrains = /\b(?:may|will)\s+(?:use[^\n]{0,60}?\s+)?(?:train|fine-tun)|opt[- ]?out of training/i.test(addText)
  const delTrains = /\b(?:may|will)\s+(?:use[^\n]{0,60}?\s+)?(?:train|fine-tun)|opt[- ]?out of training/i.test(delText)

  if (delNoTrain && !addNoTrain && addTrains) {
    flips.push({
      kind: 'policy',
      before: 'non-training commitment',
      after: 'model training / opt-out',
      pctChange: null,
      direction: 'tightened',
      summary: 'AI training commitment weakened to allow training or require opt-out'
    })
  } else if (delTrains && addNoTrain) {
    flips.push({
      kind: 'policy',
      before: 'model training allowed',
      after: 'non-training commitment',
      pctChange: null,
      direction: 'relaxed',
      summary: 'AI training commitment strengthened to non-training'
    })
  }

  const delOptIn = /\bopt[- ]in\b/i.test(delText)
  const addOptOut = /\bopt[- ]out\b/i.test(addText)
  const delOptOut = /\bopt[- ]out\b/i.test(delText)
  const addOptIn = /\bopt[- ]in\b/i.test(addText)

  if (delOptIn && addOptOut && !delOptOut) {
    flips.push({
      kind: 'policy',
      before: 'opt-in',
      after: 'opt-out',
      pctChange: null,
      direction: 'tightened',
      summary: 'Consent default flipped from opt-in to opt-out'
    })
  } else if (delOptOut && addOptIn && !delOptIn) {
    flips.push({
      kind: 'policy',
      before: 'opt-out',
      after: 'opt-in',
      pctChange: null,
      direction: 'relaxed',
      summary: 'Consent default flipped from opt-out to opt-in'
    })
  }

  const arbRe = /\b(?:binding arbitration|class[- ]action waiver|waiver of class)\b/i
  if (!arbRe.test(delText) && arbRe.test(addText)) {
    flips.push({
      kind: 'policy',
      before: 'no binding arbitration',
      after: 'binding arbitration / class waiver',
      pctChange: null,
      direction: 'tightened',
      summary: 'Added binding arbitration or class-action waiver clause'
    })
  }

  return flips
}

/**
 * Extracts structured numeric/quota/pricing/policy deltas from Myers hunks and computes drift severity.
 * @param {Array<{ lines?: Array<{ type: string, value: string }> }>} hunks
 * @param {string[]} [riskTags=[]]
 * @returns {{
 *   severity: 'critical' | 'high' | 'medium' | 'editorial',
 *   deltas: Array<{ kind: 'price' | 'quota' | 'retention' | 'policy', before: string, after: string, pctChange: number | null, direction: 'tightened' | 'relaxed' | 'changed', summary: string }>
 * }}
 */
export function analyzeImpact (hunks, riskTags = []) {
  const deltas = []
  const seenSummaries = new Set()
  const safeHunks = Array.isArray(hunks) ? hunks : []
  const tags = new Set(Array.isArray(riskTags) ? riskTags : [])

  const pushDelta = (delta) => {
    if (!seenSummaries.has(delta.summary) && deltas.length < 12) {
      seenSummaries.add(delta.summary)
      deltas.push(delta)
    }
  }

  for (const hunk of safeHunks) {
    const lines = Array.isArray(hunk?.lines) ? hunk.lines : []
    let i = 0

    while (i < lines.length) {
      if (lines[i].type === 'eq') {
        i += 1
        continue
      }

      const delBlock = []
      while (i < lines.length && lines[i].type === 'del') {
        delBlock.push(lines[i].value)
        i += 1
      }

      const addBlock = []
      while (i < lines.length && lines[i].type === 'add') {
        addBlock.push(lines[i].value)
        i += 1
      }

      for (const flip of detectPolicyFlip(delBlock.join('\n'), addBlock.join('\n'))) {
        pushDelta(flip)
      }

      const pairCount = Math.min(delBlock.length, addBlock.length)
      for (let k = 0; k < pairCount; k += 1) {
        const beforeNums = parseExtractedNumbers(delBlock[k])
        const afterNums = parseExtractedNumbers(addBlock[k])
        const numPairs = Math.min(beforeNums.length, afterNums.length)
        for (let n = 0; n < numPairs; n += 1) {
          if (beforeNums[n].value === afterNums[n].value) continue
          pushDelta(classifyNumericPair(delBlock[k], addBlock[k], beforeNums[n], afterNums[n]))
        }
      }
    }
  }

  const hasCriticalPolicy = deltas.some((d) => d.kind === 'policy' && d.direction === 'tightened')
  const hasSevereNumeric = deltas.some((d) =>
    d.direction === 'tightened' &&
    d.pctChange !== null &&
    ((d.kind === 'price' && d.pctChange >= 25) || (d.kind === 'quota' && d.pctChange <= -25))
  )
  const hasAnyTightened = deltas.some((d) => d.direction === 'tightened')
  const hasHighRiskTag = tags.has('AI_TRAINING') || tags.has('ARBITRATION_WAIVER') || tags.has('INDEMNITY_LIABILITY')

  let severity = 'editorial'
  if (hasCriticalPolicy || hasSevereNumeric) {
    severity = 'critical'
  } else if (hasAnyTightened || hasHighRiskTag) {
    severity = 'high'
  } else if (tags.size > 0 || deltas.length > 0) {
    severity = 'medium'
  }

  return { severity, deltas }
}
