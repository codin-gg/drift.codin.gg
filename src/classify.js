export const RISK_PATTERNS = Object.freeze({
  AI_TRAINING: /\b(train(?:ing)?|fine-tun(?:e|ing)|machine learning model|foundation model|improve our models|opt[- ]?out of training)\b/i,
  PRICING_QUOTA: /\b(free tier|free plan|pricing|overage|per\s+(?:million|1,000|gb|vcpu|seat|month)|billing|quota|included\s+(?:requests|minutes|storage|bandwidth))\b|\$\d+/i,
  RATE_LIMIT: /\b(rate limit|throttl(?:e|ing)|requests?\s+per\s+(?:second|minute|hour|day)|rpm|tpm|rps|http\s*429|concurrent\s+(?:requests|connections|builds))\b/i,
  ARBITRATION_WAIVER: /\b(arbitration|class[- ]action|jury trial|dispute resolution|waiver of class|governing law|venue)\b/i,
  DATA_RETENTION: /\b(data retention|retain(?:ed)?\s+for|zero data retention|zdr|deletion\s+period|backup\s+retention|days?\s+after\s+termination)\b/i,
  SUBPROCESSOR_ADDED: /\b(sub-?processor|third[- ]party\s+(?:processor|vendor|service provider)|cross[- ]border transfer|standard contractual clauses)\b/i,
  INDEMNITY_LIABILITY: /\b(indemnif(?:y|ication)|limitation of liability|aggregate liability|consequential damages|as[- ]is|warranty disclaimer)\b/i
})

/**
 * Classifies mutated diff lines across hunks into deduplicated sorted risk tags.
 * Context ('eq') lines are ignored so surrounding clauses never trigger false tags.
 * @param {Array<{ lines?: Array<{ type: string, value: string }> }>} hunks
 * @returns {string[]}
 */
export function classifyDiff (hunks) {
  if (!Array.isArray(hunks) || hunks.length === 0) {
    return []
  }

  const matched = new Set()
  const entries = Object.entries(RISK_PATTERNS)

  for (const hunk of hunks) {
    const lines = Array.isArray(hunk?.lines) ? hunk.lines : []
    for (const line of lines) {
      if (line.type !== 'add' && line.type !== 'del') continue
      for (const [tag, regex] of entries) {
        if (regex.test(line.value)) {
          matched.add(tag)
        }
      }
    }
  }

  return Array.from(matched).sort()
}
