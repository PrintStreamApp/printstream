/**
 * Repo test runner for the node:test suite (run via `npm run test`).
 *
 * Responsibilities / invariants:
 * - Discovers every `*.test.ts(x)` under apps/ and packages/ (skipping dist/node_modules).
 * - Runs the suite in bounded sequential `node --test` batches. The CLI test runner isolates each
 *   file in its own subprocess, while batching also releases the aggregate runner's native memory
 *   and test metadata instead of retaining them across hundreds of files.
 * - Caps file concurrency (`--test-concurrency`) from both CPU count and currently available memory.
 *   CPU-only sizing overloaded memory-capped WSL while leaving six heavy test children resident, so
 *   the default reserves memory for the host and dev servers as well as CPU headroom.
 * - We deliberately do NOT pass `--test-force-exit`. It would skip the post-completion event-loop
 *   drain (a few suites leak a ref'd handle that adds dead teardown time), but it also force-kills the
 *   process before node:test flushes its failure summary: you lose the failing test name, assertion
 *   message, and stack. Correct diagnostics beat shaving a couple of seconds.
 * - node:test runs every file before reporting (no early abort). On failure we attribute the failing
 *   files from the output and re-run each one ALONE to separate real failures from load-induced
 *   flakes (a file that fails under the crowded run but passes in isolation). Exit is non-zero only
 *   for reproducible failures.
 * - Skips files whose exact content (plus their whole import graph) already passed, via the
 *   content-addressed cache in `lib/result-cache.mjs`. That cache is shared across every worktree of
 *   the clone, so re-validating an unchanged tree costs nothing and a worktree that touched one
 *   workspace inherits the other workspaces' results. Only a FULLY GREEN run records anything, and
 *   what was skipped is always printed: a cached run must never read like a full run.
 *
 * Flags / env (flags win): `--list`, `--reporter=<r>` / NODE_TEST_REPORTER (default dot),
 * `--concurrency=<n>` / NODE_TEST_CONCURRENCY (explicit override of the safe default),
 * `--batch-size=<n>` / NODE_TEST_BATCH_SIZE (default 50 files per aggregate process),
 * `--test-timeout=<ms>` / NODE_TEST_TIMEOUT (default 60000, the per-test hang guard),
 * `--no-cache` / PRINTSTREAM_NO_TEST_CACHE=1, `--clear-cache`,
 * `--shard=<i>/<n>` / NODE_TEST_SHARD (run only the i-th of n round-robin slices of the plan; CI
 * splits the suite across parallel jobs this way).
 * Remaining args are path-substring filters.
 */
import { spawn } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { clearTestCache, planCachedRun, recordGreenRun } from './lib/result-cache.mjs'
import { batchTestFiles, defaultTestConcurrency, failedTestCandidates, parseTestShard, selectTestShard } from './lib/test-concurrency.mjs'

const workspaceRoot = path.resolve(new URL('../..', import.meta.url).pathname)
const searchRoots = ['apps', 'packages']
const rawArgs = process.argv.slice(2)

const listOnly = rawArgs.includes('--list')
const noCache = rawArgs.includes('--no-cache')
const clearCache = rawArgs.includes('--clear-cache')
const reporter = readFlag('--reporter=') ?? process.env.NODE_TEST_REPORTER ?? 'dot'
const defaultConcurrency = defaultTestConcurrency({
  cpuCount: os.availableParallelism(),
  availableMemoryBytes: os.freemem()
})
const concurrency = resolvePositiveInt(readFlag('--concurrency=') ?? process.env.NODE_TEST_CONCURRENCY, defaultConcurrency)
const batchSize = resolvePositiveInt(readFlag('--batch-size=') ?? process.env.NODE_TEST_BATCH_SIZE, 50)
// Per-test timeout (ms). node:test defaults to Infinity, so a single hung test
// (a never-resolving await, a wedged server handle) stalls the whole run/CI
// forever. Bound it; a timeout fails that test with a normal node:test diagnostic
// (unlike --test-force-exit, which would lose the failure summary).
const testTimeoutMs = resolvePositiveInt(readFlag('--test-timeout=') ?? process.env.NODE_TEST_TIMEOUT, 60_000)
let shard
try {
  shard = parseTestShard(readFlag('--shard=') ?? process.env.NODE_TEST_SHARD)
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
const filters = rawArgs.filter((arg) => arg !== '--list'
  && arg !== '--no-cache'
  && arg !== '--clear-cache'
  && !arg.startsWith('--reporter=')
  && !arg.startsWith('--concurrency=')
  && !arg.startsWith('--batch-size=')
  && !arg.startsWith('--test-timeout=')
  && !arg.startsWith('--shard='))

// Cap on how many files we re-run individually to pinpoint failures. A broad failure (e.g. the DB is
// down) would otherwise trigger dozens of slow isolation runs; past this we just list the failures.
const ISOLATION_LIMIT = 60

const testFiles = []
for (const root of searchRoots) {
  await collectTests(path.join(workspaceRoot, root), testFiles)
}

if (testFiles.length === 0) {
  console.error('No test files found under apps/ or packages/.')
  process.exit(1)
}

const matchingTestFiles = (filters.length === 0 ? testFiles : testFiles.filter((file) => matchesAnyFilter(file, filters))).sort(
  (left, right) => left.localeCompare(right)
)
// Shard after sorting so every job of a commit splits the identical list the same way.
const selectedTestFiles = selectTestShard(matchingTestFiles, shard)
if (shard) {
  console.error(`Test shard ${shard.index}/${shard.total}: ${selectedTestFiles.length} of ${matchingTestFiles.length} file(s).`)
}

if (selectedTestFiles.length === 0) {
  console.error(`No test files found under apps/ or packages/ matching ${filters.join(', ')}.`)
  process.exit(1)
}

if (listOnly) {
  for (const file of selectedTestFiles) {
    console.log(path.relative(workspaceRoot, file))
  }
  process.exit(0)
}

if (clearCache) {
  clearTestCache(workspaceRoot)
  console.error('Cleared the cached test results for this clone.')
}

const startedAt = Date.now()

const plan = noCache
  ? { enabled: false, reason: 'disabled by --no-cache', skip: [], run: selectedTestFiles, uncacheable: [], digests: new Map(), store: '' }
  : await planCachedRun({ workspaceRoot, testFiles: selectedTestFiles, saltExtras: { testTimeoutMs: String(testTimeoutMs) } })

// State the coverage of this run before it starts, so a heavily cached run can never be mistaken
// for a full one. `run-changed.mjs` makes the same promise for its scoping.
if (!plan.enabled) {
  console.error(`Result cache off (${plan.reason}).`)
} else if (plan.skip.length > 0) {
  console.error(
    `Result cache: skipping ${plan.skip.length} of ${selectedTestFiles.length} file(s) unchanged since a green run`
      + `${plan.uncacheable.length > 0 ? `, ${plan.uncacheable.length} always run (not exactly hashable)` : ''}.`
  )
}

if (plan.run.length === 0) {
  console.error(`\n✓ All ${selectedTestFiles.length} test file(s) already green (nothing to run) in ${formatElapsed(startedAt)}.`)
  process.exit(0)
}

const batches = batchTestFiles(plan.run, batchSize)
console.error(`Running ${plan.run.length} test file(s) in ${batches.length} batch(es), ≤${concurrency} concurrent…`)

const failedBatches = []
for (const [index, batch] of batches.entries()) {
  if (batches.length > 1) console.error(`Batch ${index + 1}/${batches.length} (${batch.length} files)…`)
  const result = await runTest(batch)
  if (result.status !== 0) {
    failedBatches.push({ files: batch, output: result.output })
    console.error(`Batch ${index + 1}/${batches.length} exited nonzero.`)
  }
}

if (failedBatches.length === 0) {
  // Only a fully green run teaches the cache anything: see the contract in lib/result-cache.mjs.
  const recorded = plan.enabled ? recordGreenRun(plan, plan.run) : 0
  const skipped = plan.skip.length > 0 ? ` (+${plan.skip.length} cached)` : ''
  console.error(`\n✓ All ${plan.run.length} test file(s) passed in ${formatElapsed(startedAt)}${skipped}.`)
  if (recorded > 0) console.error(`Recorded ${recorded} result(s) for reuse.`)
  process.exit(0)
}

// Attribute each failed batch independently. A subprocess killed before it emits a file name keeps
// its entire batch in the isolation set even when another batch produced an ordinary stack trace.
const { candidates: attributed, unattributed } = failedTestCandidates(failedBatches, workspaceRoot)

console.error('\n================ TEST SUMMARY ================')
console.error(
  `Files: ${plan.run.length} run${plan.skip.length > 0 ? ` + ${plan.skip.length} cached` : ''}`
    + ` | Wall clock: ${formatElapsed(startedAt)}`
)

if (unattributed.length > 0) {
  console.error(
    `\n${unattributed.length} file(s) belonged to failed batches that named no file; retaining them for isolation.`
  )
}

// Confirm each attributed failure in isolation: a file that now passes alone failed only under the
// crowded run (a load-induced flake), not because the code is broken.
const realFailures = []
const flakes = []
const toIsolate = attributed.slice(0, ISOLATION_LIMIT)
console.error(`\nRe-running ${toIsolate.length} failing file(s) individually to confirm…`)
for (const file of toIsolate) {
  const result = await runTest([file], { quiet: true })
  if (result.status !== 0) {
    realFailures.push({ file, output: result.output })
  } else {
    flakes.push(file)
  }
}
for (const file of attributed.slice(ISOLATION_LIMIT)) {
  realFailures.push({ file, output: '' })
}

if (flakes.length > 0) {
  console.error(`\n⚠ ${flakes.length} file(s) failed under the full run but PASSED when re-run alone (load-induced flake):`)
  for (const file of flakes) {
    console.error(`    ${path.relative(workspaceRoot, file)}`)
  }
}

if (realFailures.length === 0) {
  console.error('\nNo reproducible failures: every failure was a load-induced flake.')
  console.error('Treating the run as PASSING. If flakes recur, lower --concurrency or harden the tests above.')
  process.exit(0)
}

for (const { file, output: failureOutput } of realFailures) {
  if (failureOutput) {
    console.error(`\n----- ${path.relative(workspaceRoot, file)} -----`)
    process.stderr.write(failureOutput.endsWith('\n') ? failureOutput : `${failureOutput}\n`)
  }
}

console.error(`\n✖ ${realFailures.length} file(s) FAILED:`)
for (const { file } of realFailures) {
  console.error(`    ${path.relative(workspaceRoot, file)}`)
}
console.error('\nRe-run one file with:  npm run test -- <path-or-substring>')
process.exit(1)

function runTest(files, { quiet = false } = {}) {
  return new Promise((resolve) => {
    const child = spawn(
      'node',
      ['--import', 'tsx', '--test', `--test-concurrency=${concurrency}`, `--test-timeout=${testTimeoutMs}`, `--test-reporter=${reporter}`, ...files],
      {
        cwd: workspaceRoot,
        // TZ is pinned so a result cannot depend on where the developer is sitting. Tests that build
        // a UTC instant and assert on LOCAL formatting (apps/web/src/lib/time.test.ts) silently
        // assumed the development container and CI, both of which run with TZ unset (UTC); on a host machine
        // in any other zone they failed with no hint that the clock was the variable. Override it
        // deliberately for a test that needs a specific zone, rather than relying on the ambient one.
        env: {
          ...process.env,
          TZ: process.env.TZ ?? 'UTC',
          TSX_TSCONFIG_PATH: path.join(workspaceRoot, 'tsconfig.test.json')
        },
        stdio: ['ignore', 'pipe', 'pipe']
      }
    )

    const chunks = []
    const capture = (chunk, stream) => {
      chunks.push(chunk)
      if (!quiet) stream.write(chunk)
    }
    child.stdout.on('data', (chunk) => capture(chunk, process.stdout))
    child.stderr.on('data', (chunk) => capture(chunk, process.stderr))

    child.on('error', (error) => {
      resolve({ status: 1, output: String(error?.stack ?? error) })
    })
    child.on('close', (code, signal) => {
      const status = signal ? 1 : code ?? 1
      resolve({ status, output: Buffer.concat(chunks).toString('utf8') })
    })
  })
}

async function collectTests(dirPath, out) {
  const entries = await readdir(dirPath, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (entry.name === 'dist' || entry.name === 'node_modules') continue
    const fullPath = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      await collectTests(fullPath, out)
      continue
    }
    if (entry.name.endsWith('.test.ts') || entry.name.endsWith('.test.tsx')) {
      out.push(fullPath)
    }
  }
}

function matchesAnyFilter(filePath, activeFilters) {
  const normalizedPath = filePath.toLowerCase()
  const relativePath = path.relative(workspaceRoot, filePath).toLowerCase()
  return activeFilters.some((filter) => {
    const normalizedFilter = filter.toLowerCase()
    return normalizedPath.includes(normalizedFilter) || relativePath.includes(normalizedFilter)
  })
}

function readFlag(prefix) {
  const found = rawArgs.find((arg) => arg.startsWith(prefix))
  return found ? found.slice(prefix.length) : undefined
}

function resolvePositiveInt(value, fallback) {
  const parsed = Number.parseInt(value ?? '', 10)
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return parsed
}

function formatElapsed(since) {
  const seconds = (Date.now() - since) / 1000
  return seconds >= 60 ? `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s` : `${seconds.toFixed(1)}s`
}
