import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { loadTargets, validateTarget } from './schema.js'
import { fetchAllTargets } from './fetcher.js'
import { computeDiff } from './diff.js'

function defaultSleep (ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Parses CLI flags for `node src/verify.js [--only=id1,id2] [--files=targets/a.json] [--summary-file=out.md]`.
 * @param {string[]} [argv]
 * @returns {{ onlyIds: string[] | null, onlyFiles: string[] | null, summaryFile: string | null }}
 */
export function parseVerifyArgs (argv = []) {
  let onlyIds = null
  let onlyFiles = null
  let summaryFile = null

  for (const arg of argv) {
    if (arg.startsWith('--only=')) {
      const ids = arg.slice('--only='.length).split(',').map((s) => s.trim()).filter(Boolean)
      if (ids.length > 0) onlyIds = ids
    } else if (arg.startsWith('--files=')) {
      const files = arg.slice('--files='.length).split(',').map((s) => s.trim()).filter(Boolean)
      if (files.length > 0) onlyFiles = files
    } else if (arg.startsWith('--summary-file=')) {
      const path = arg.slice('--summary-file='.length).trim()
      if (path) summaryFile = path
    }
  }

  return { onlyIds, onlyFiles, summaryFile }
}

async function extractTargetIdsFromFiles (filePaths) {
  const ids = new Set()

  for (const relOrAbs of filePaths) {
    const absPath = resolve(relOrAbs)
    const raw = JSON.parse(await readFile(absPath, 'utf8'))
    const list = Array.isArray(raw) ? raw : (raw.targets || [])
    const context = {
      sourceFile: relOrAbs,
      vendor: typeof raw.vendor === 'string' ? raw.vendor : undefined,
      group: typeof raw.group === 'string' ? raw.group : undefined
    }
    for (const entry of list) {
      const validated = validateTarget(entry, context)
      ids.add(validated.id)
    }
  }

  return ids
}

/**
 * Renders a GFM Markdown summary table for PR verification comments / `$GITHUB_STEP_SUMMARY`.
 * @param {{ ok: boolean, total: number, passed: number, failed: number, rows: object[] }} report
 * @returns {string}
 */
export function renderVerifyMarkdownSummary (report) {
  const lines = [
    `## Target Readiness & Determinism Audit (${report.passed}/${report.total} passed)`,
    '',
    '| Verdict | Target ID | Format | HTTP | Chars (Min) | SHA-256 | Detail |',
    '| --- | --- | --- | --- | --- | --- | --- |'
  ]

  for (const row of report.rows) {
    const verdict = row.ok ? 'PASS' : 'FAIL'
    const shaShort = row.sha1 ? `\`${row.sha1.slice(0, 12)}\`` : '—'
    lines.push(
      `| **${verdict}** | \`${row.id}\` | \`${row.format}\` | ${row.status1}/${row.status2} | ${row.chars1} (${row.minExpectedChars}) | ${shaShort} | ${row.detail} |`
    )
  }

  lines.push('')
  return lines.join('\n')
}

/**
 * Audits configured targets twice separated by `intervalMs` to verify
 * HTTP 200 status, minimum normalized length, and deterministic SHA-256 stability.
 * @param {object} [options]
 */
export async function verifyTargets (options = {}) {
  let targets
  if (options.targets) {
    targets = options.targets
  } else if (Array.isArray(options.onlyFiles) && options.onlyFiles.length > 0) {
    const fileIds = await extractTargetIdsFromFiles(options.onlyFiles)
    const allTargets = options.targetsDir ? await loadTargets(options.targetsDir) : await loadTargets()
    const matched = allTargets.filter((t) => fileIds.has(t.id))
    targets = matched.length > 0 ? matched : Array.from(fileIds).map((id) => ({ id }))
    if (matched.length === 0) {
      // Fallback when verifying standalone manifest files outside targetsDir in unit tests.
      targets = []
      for (const relOrAbs of options.onlyFiles) {
        const raw = JSON.parse(await readFile(resolve(relOrAbs), 'utf8'))
        const list = Array.isArray(raw) ? raw : (raw.targets || [])
        for (const entry of list) {
          targets.push(validateTarget(entry, { sourceFile: relOrAbs, vendor: raw.vendor, group: raw.group }))
        }
      }
    }
  } else {
    targets = await loadTargets(options.targetsDir)
  }

  if (Array.isArray(options.onlyIds) && options.onlyIds.length > 0) {
    const allowed = new Set(options.onlyIds)
    targets = targets.filter((t) => allowed.has(t.id))
  }

  const sleepImpl = options.sleepImpl || defaultSleep
  const intervalMs = options.intervalMs ?? 1000

  const run1 = await fetchAllTargets(targets, options)
  await sleepImpl(intervalMs)
  const run2 = await fetchAllTargets(targets, options)

  const rows = []
  let failed = 0

  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i]
    const r1 = run1[i]
    const r2 = run2[i]

    const statusOk = Boolean(r1?.ok && r2?.ok && r1.status === 200 && r2.status === 200)
    const lengthOk = Boolean(
      r1?.ok &&
      r2?.ok &&
      r1.markdown.length >= target.minExpectedChars &&
      r2.markdown.length >= target.minExpectedChars
    )
    const deterministic = Boolean(statusOk && r1.sha256 === r2.sha256)
    const ok = statusOk && lengthOk && deterministic

    let nonDeterministicDiff = null
    if (statusOk && !deterministic) {
      nonDeterministicDiff = computeDiff(r1.markdown, r2.markdown, 1)
    }

    if (!ok) failed += 1

    rows.push({
      id: target.id,
      format: r1?.format || target.format || 'html',
      status1: r1?.status ?? 0,
      status2: r2?.status ?? 0,
      chars1: r1?.markdown?.length ?? 0,
      chars2: r2?.markdown?.length ?? 0,
      minExpectedChars: target.minExpectedChars,
      sha1: r1?.sha256 ?? null,
      sha2: r2?.sha256 ?? null,
      deterministic,
      detail: !r1?.ok ? r1?.detail : (!r2?.ok ? r2?.detail : (deterministic ? 'OK' : 'NON_DETERMINISTIC')),
      nonDeterministicDiff,
      ok
    })
  }

  return {
    ok: failed === 0,
    total: targets.length,
    passed: targets.length - failed,
    failed,
    rows
  }
}

/**
 * CLI entrypoint for `npm run verify`.
 * @param {object} [options]
 */
export async function runVerifyCli (options = {}) {
  const parsedArgs = parseVerifyArgs(options.argv ?? process.argv.slice(2))
  const mergedOptions = {
    onlyIds: options.onlyIds ?? parsedArgs.onlyIds,
    onlyFiles: options.onlyFiles ?? parsedArgs.onlyFiles,
    summaryFile: options.summaryFile ?? parsedArgs.summaryFile,
    ...options
  }

  const log = mergedOptions.log || console.log
  const errorLog = mergedOptions.errorLog || console.error
  const report = await verifyTargets(mergedOptions)

  for (const row of report.rows) {
    const badge = row.ok ? 'PASS' : 'FAIL'
    const hashPreview = row.sha1 ? row.sha1.slice(0, 12) : '------------'
    log(
      `${badge.padEnd(4)} ${row.id.padEnd(42)} ` +
      `HTTP=${row.status1}/${row.status2} ` +
      `chars=${row.chars1}/${row.minExpectedChars} ` +
      `sha=${hashPreview} (${row.detail})`
    )

    if (row.nonDeterministicDiff) {
      for (const hunk of row.nonDeterministicDiff.hunks) {
        for (const line of hunk.lines) {
          if (line.type !== 'eq') {
            errorLog(`  ${line.type === 'del' ? '-' : '+'} ${line.value}`)
          }
        }
      }
    }
  }

  log(`Summary: ${report.passed}/${report.total} passed, ${report.failed} failed.`)

  if (mergedOptions.summaryFile) {
    await writeFile(mergedOptions.summaryFile, renderVerifyMarkdownSummary(report), 'utf8')
  }

  if (!report.ok && mergedOptions.setExitCode !== false) {
    process.exitCode = 1
  }
  return report
}

/* node:coverage ignore next */
if (import.meta.main) await runVerifyCli()
