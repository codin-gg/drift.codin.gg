import { loadTargets } from './schema.js'
import { fetchAllTargets } from './fetcher.js'
import { computeDiff } from './diff.js'

function defaultSleep (ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Audits all configured targets twice separated by `intervalMs` to verify
 * HTTP 200 status, minimum normalized length, and deterministic SHA-256 stability.
 * @param {object} [options]
 */
export async function verifyTargets (options = {}) {
  const targets = options.targets || await loadTargets(options.targetsDir)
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
  const log = options.log || console.log
  const errorLog = options.errorLog || console.error
  const report = await verifyTargets(options)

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
  if (!report.ok && options.setExitCode !== false) {
    process.exitCode = 1
  }
  return report
}

/* c8 ignore next */
if (import.meta.main) await runVerifyCli()
