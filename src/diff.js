function splitLines (markdown) {
  if (!markdown) return []
  const normalized = markdown.endsWith('\n') ? markdown.slice(0, -1) : markdown
  if (!normalized) return []
  return normalized.split('\n')
}

function tokenizeLine (line) {
  return line.split(/(\s+|[.,;:$%()[\]/-])/g).filter(Boolean)
}

/**
 * Runs Myers O(ND) shortest edit script over two arrays.
 * Returns null if `maxEditDistance` is exceeded when `abortOnLimit` is true.
 * @template T
 * @param {T[]} a
 * @param {T[]} b
 * @param {{ maxEditDistance?: number, abortOnLimit?: boolean }} [opts]
 * @returns {Array<{ type: 'eq' | 'del' | 'add', value: T }> | null}
 */
function myersEditScript (a, b, opts = {}) {
  const n = a.length
  const m = b.length
  const maxD = n + m
  if (maxD === 0) return []

  const maxEditDistance = opts.maxEditDistance ?? maxD
  const abortOnLimit = Boolean(opts.abortOnLimit)
  const limit = abortOnLimit ? Math.min(maxD, maxEditDistance) : maxD

  const trace = []
  let v = new Int32Array(1)
  v[0] = 0

  let foundD = -1

  for (let d = 0; d <= limit; d += 1) {
    const nextV = new Int32Array(2 * d + 1)
    const prevOffset = d - 1
    for (let k = -d; k <= d; k += 2) {
      let x
      if (d === 0) {
        x = 0
      } else if (k === -d || (k !== d && v[k - 1 + prevOffset] < v[k + 1 + prevOffset])) {
        x = v[k + 1 + prevOffset]
      } else {
        x = v[k - 1 + prevOffset] + 1
      }

      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x += 1
        y += 1
      }

      nextV[k + d] = x

      if (x >= n && y >= m) {
        trace.push(nextV)
        foundD = d
        break
      }
    }

    if (foundD !== -1) break
    trace.push(nextV)
    v = nextV
  }

  if (foundD === -1) {
    return null
  }

  const ops = []
  let x = n
  let y = m

  for (let d = foundD; d > 0; d -= 1) {
    const prevV = trace[d - 1]
    const prevOffset = d - 1
    const k = x - y

    let prevK
    if (k === -d || (k !== d && prevV[k - 1 + prevOffset] < prevV[k + 1 + prevOffset])) {
      prevK = k + 1
    } else {
      prevK = k - 1
    }

    const prevX = prevV[prevK + prevOffset]
    const prevY = prevX - prevK

    while (x > prevX && y > prevY) {
      x -= 1
      y -= 1
      ops.push({ type: 'eq', value: a[x] })
    }

    if (x === prevX) {
      y -= 1
      ops.push({ type: 'add', value: b[y] })
    } else {
      x -= 1
      ops.push({ type: 'del', value: a[x] })
    }
  }

  while (x > 0 && y > 0) {
    x -= 1
    y -= 1
    ops.push({ type: 'eq', value: a[x] })
  }

  ops.reverse()
  return ops
}

/**
 * Longest increasing subsequence of unique-anchor pairs for oversized diff fallback.
 * @param {Array<{ aIdx: number, bIdx: number }>} pairs
 * @returns {Array<{ aIdx: number, bIdx: number }>}
 */
function longestIncreasingAnchors (pairs) {
  if (pairs.length === 0) return []
  const tails = []
  const prev = new Int32Array(pairs.length).fill(-1)

  for (let i = 0; i < pairs.length; i += 1) {
    const val = pairs[i].bIdx
    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (pairs[tails[mid]].bIdx < val) lo = mid + 1
      else hi = mid
    }
    if (lo > 0) prev[i] = tails[lo - 1]
    tails[lo] = i
  }

  const out = []
  let curr = tails[tails.length - 1]
  while (curr !== -1) {
    out.push(pairs[curr])
    curr = prev[curr]
  }
  out.reverse()
  return out
}

/**
 * Fallback line-hash anchor LCS diff for oversized documents (>12k lines and D > 2500).
 * @param {string[]} a
 * @param {string[]} b
 * @returns {Array<{ type: 'eq' | 'del' | 'add', value: string }>}
 */
function fallbackAnchorDiff (a, b) {
  const countA = new Map()
  const idxA = new Map()
  for (let i = 0; i < a.length; i += 1) {
    const line = a[i]
    countA.set(line, (countA.get(line) || 0) + 1)
    idxA.set(line, i)
  }

  const countB = new Map()
  const idxB = new Map()
  for (let j = 0; j < b.length; j += 1) {
    const line = b[j]
    countB.set(line, (countB.get(line) || 0) + 1)
    idxB.set(line, j)
  }

  const pairs = []
  for (let i = 0; i < a.length; i += 1) {
    const line = a[i]
    if (countA.get(line) === 1 && countB.get(line) === 1) {
      pairs.push({ aIdx: i, bIdx: idxB.get(line) })
    }
  }

  const anchors = longestIncreasingAnchors(pairs)
  const ops = []
  let prevA = 0
  let prevB = 0

  const emitGap = (aStart, aEnd, bStart, bEnd) => {
    const subA = a.slice(aStart, aEnd)
    const subB = b.slice(bStart, bEnd)
    if (subA.length + subB.length <= 400) {
      const subOps = myersEditScript(subA, subB)
      for (const op of subOps) ops.push(op)
      return
    }
    for (const line of subA) ops.push({ type: 'del', value: line })
    for (const line of subB) ops.push({ type: 'add', value: line })
  }

  for (const anchor of anchors) {
    emitGap(prevA, anchor.aIdx, prevB, anchor.bIdx)
    ops.push({ type: 'eq', value: a[anchor.aIdx] })
    prevA = anchor.aIdx + 1
    prevB = anchor.bIdx + 1
  }

  emitGap(prevA, a.length, prevB, b.length)
  return ops
}

/**
 * Computes coalesced token-level diff between a removed and added line.
 * @param {string} oldLine
 * @param {string} newLine
 * @returns {Array<{ type: 'eq' | 'del' | 'add', value: string }>}
 */
export function computeWordTokens (oldLine, newLine) {
  const oldTokens = tokenizeLine(oldLine)
  const newTokens = tokenizeLine(newLine)

  let rawOps = myersEditScript(oldTokens, newTokens, {
    maxEditDistance: 800,
    abortOnLimit: true
  })

  if (!rawOps) {
    rawOps = [
      ...oldTokens.map((value) => ({ type: 'del', value })),
      ...newTokens.map((value) => ({ type: 'add', value }))
    ]
  }

  const coalesced = []
  for (const op of rawOps) {
    const last = coalesced[coalesced.length - 1]
    if (last && last.type === op.type) {
      last.value += op.value
    } else {
      coalesced.push({ type: op.type, value: op.value })
    }
  }
  return coalesced
}

function attachInlineWordTokens (hunkLines) {
  let i = 0
  while (i < hunkLines.length) {
    if (hunkLines[i].type !== 'del') {
      i += 1
      continue
    }

    const delStart = i
    while (i < hunkLines.length && hunkLines[i].type === 'del') i += 1
    const addStart = i
    while (i < hunkLines.length && hunkLines[i].type === 'add') i += 1

    const delCount = addStart - delStart
    const addCount = i - addStart
    const pairCount = Math.min(delCount, addCount)

    for (let k = 0; k < pairCount; k += 1) {
      const delEntry = hunkLines[delStart + k]
      const addEntry = hunkLines[addStart + k]
      const tokens = computeWordTokens(delEntry.value, addEntry.value)
      delEntry.tokens = tokens
      addEntry.tokens = tokens
    }
  }
}

/**
 * Computes Myers O(ND) unified line + word-token diff between two Markdown strings.
 * @param {string} oldMarkdown
 * @param {string} newMarkdown
 * @param {number} [contextLines=2]
 * @param {{ maxLinesGuard?: number, maxEditDistance?: number }} [options]
 */
export function computeDiff (oldMarkdown, newMarkdown, contextLines = 2, options = {}) {
  const oldStr = oldMarkdown || ''
  const newStr = newMarkdown || ''
  if (oldStr === newStr) {
    return { stats: { additions: 0, deletions: 0 }, hunks: [] }
  }

  const a = splitLines(oldStr)
  const b = splitLines(newStr)

  let prefixLen = 0
  while (prefixLen < a.length && prefixLen < b.length && a[prefixLen] === b[prefixLen]) {
    prefixLen += 1
  }

  let suffixLen = 0
  while (
    suffixLen < a.length - prefixLen &&
    suffixLen < b.length - prefixLen &&
    a[a.length - 1 - suffixLen] === b[b.length - 1 - suffixLen]
  ) {
    suffixLen += 1
  }

  const midA = a.slice(prefixLen, a.length - suffixLen)
  const midB = b.slice(prefixLen, b.length - suffixLen)

  const maxLinesGuard = options.maxLinesGuard ?? 12000
  const maxEditDistance = options.maxEditDistance ?? 2500
  const shouldGuard = a.length + b.length > maxLinesGuard

  let midOps = myersEditScript(midA, midB, {
    maxEditDistance,
    abortOnLimit: shouldGuard
  })

  if (!midOps) {
    midOps = fallbackAnchorDiff(midA, midB)
  }

  const ops = []
  for (let i = 0; i < prefixLen; i += 1) ops.push({ type: 'eq', value: a[i] })
  for (const op of midOps) ops.push(op)
  for (let i = a.length - suffixLen; i < a.length; i += 1) ops.push({ type: 'eq', value: a[i] })

  let oldNum = 1
  let newNum = 1
  const numberedOps = []
  let additions = 0
  let deletions = 0

  for (const op of ops) {
    if (op.type === 'eq') {
      numberedOps.push({ type: 'eq', value: op.value, oldLine: oldNum, newLine: newNum })
      oldNum += 1
      newNum += 1
    } else if (op.type === 'del') {
      numberedOps.push({ type: 'del', value: op.value, oldLine: oldNum, newLine: null })
      oldNum += 1
      deletions += 1
    } else {
      numberedOps.push({ type: 'add', value: op.value, oldLine: null, newLine: newNum })
      newNum += 1
      additions += 1
    }
  }

  if (additions === 0 && deletions === 0) {
    return { stats: { additions: 0, deletions: 0 }, hunks: [] }
  }

  const ctx = Math.max(0, Number.isInteger(contextLines) ? contextLines : 2)
  const ranges = []

  for (let i = 0; i < numberedOps.length; i += 1) {
    if (numberedOps[i].type === 'eq') continue
    const start = Math.max(0, i - ctx)
    const end = Math.min(numberedOps.length - 1, i + ctx)
    const prevRange = ranges[ranges.length - 1]
    if (prevRange && start <= prevRange.end + 1) {
      prevRange.end = Math.max(prevRange.end, end)
    } else {
      ranges.push({ start, end })
    }
  }

  const hunks = ranges.map(({ start, end }) => {
    const lines = numberedOps.slice(start, end + 1).map((item) => ({ ...item }))
    attachInlineWordTokens(lines)

    const firstOld = lines.find((l) => l.oldLine !== null)?.oldLine ?? 1
    const firstNew = lines.find((l) => l.newLine !== null)?.newLine ?? 1
    const oldLinesCount = lines.filter((l) => l.type !== 'add').length
    const newLinesCount = lines.filter((l) => l.type !== 'del').length

    return {
      oldStart: firstOld,
      oldLines: oldLinesCount,
      newStart: firstNew,
      newLines: newLinesCount,
      lines
    }
  })

  return {
    stats: { additions, deletions },
    hunks
  }
}
