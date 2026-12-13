/**
 * Chooses a safe default for the subprocess-per-file test runner.
 *
 * CPU count alone is not a safe proxy inside WSL or a container with a memory cap. Each test child
 * can load tsx, jsdom, and a large application graph, so leave memory for dev servers and the host
 * before assigning the remainder to workers. An explicit runner flag or environment variable still
 * overrides this default when a dedicated CI machine can sustain more.
 */
import path from 'node:path'

const GIB = 1024 ** 3
const MAX_DEFAULT_CONCURRENCY = 4
const MEMORY_RESERVE_BYTES = 3 * GIB
const MEMORY_PER_WORKER_BYTES = 1.5 * GIB

export function defaultTestConcurrency({ cpuCount, availableMemoryBytes }) {
  const cpuBound = Math.max(1, Math.ceil(cpuCount / 2))
  const workerMemory = Math.max(0, availableMemoryBytes - MEMORY_RESERVE_BYTES)
  const memoryBound = Math.max(1, Math.floor(workerMemory / MEMORY_PER_WORKER_BYTES))
  return Math.min(cpuBound, memoryBound, MAX_DEFAULT_CONCURRENCY)
}

/**
 * Parses a shard selector such as `2/3` (the second of three shards, counted from 1).
 *
 * CI splits the suite across parallel jobs because one 2-core runner cannot run files any faster
 * concurrently: each test child already uses about two cores.
 *
 * @param {string | undefined} value the raw selector; empty or undefined means "no sharding"
 * @returns {{index: number, total: number} | null} null when not sharding
 * @throws {Error} on a malformed or out-of-range selector, so a typo cannot silently run nothing
 */
export function parseTestShard(value) {
  if (value === undefined || value === '') return null

  const match = /^(\d+)\/(\d+)$/.exec(value)
  if (!match) throw new Error(`Invalid test shard "${value}": expected <index>/<total>, for example 2/3.`)

  const index = Number(match[1])
  const total = Number(match[2])
  if (total < 1 || index < 1 || index > total) {
    throw new Error(`Invalid test shard "${value}": the index must be between 1 and the total.`)
  }
  return { index, total }
}

/**
 * Picks one shard's files from the full, sorted test plan.
 *
 * Round-robin over the sorted list rather than contiguous slices: heavy files cluster by folder
 * (the React component tests under `apps/web`), and dealing them out one at a time spreads each
 * cluster evenly across the shards. Every file lands in exactly one shard, and the split depends
 * only on the file list, so every job of one commit agrees on it.
 *
 * @param {string[]} files the full plan, already sorted
 * @param {{index: number, total: number} | null} shard from {@link parseTestShard}
 * @returns {string[]} the files this shard runs, in plan order
 */
export function selectTestShard(files, shard) {
  if (!shard) return files
  return files.filter((_file, position) => position % shard.total === shard.index - 1)
}

/** Splits one discovered test plan into bounded aggregate-runner lifetimes. */
export function batchTestFiles(files, batchSize) {
  const batches = []
  for (let start = 0; start < files.length; start += batchSize) {
    batches.push(files.slice(start, start + batchSize))
  }
  return batches
}

/**
 * Identifies every file that must be checked again after aggregate batches fail.
 *
 * Attribution is deliberately scoped to each failed batch. If one subprocess is killed before it
 * names a file, output from a different failed batch must not make that loss disappear: every file
 * in the unnamed batch remains a candidate for isolation.
 */
export function failedTestCandidates(failedBatches, workspaceRoot) {
  const candidates = []
  const unattributed = []

  for (const { files, output } of failedBatches) {
    const named = files.filter((file) => (
      output.includes(file) || output.includes(relativeTestPath(workspaceRoot, file))
    ))
    if (named.length > 0) {
      candidates.push(...named)
    } else {
      candidates.push(...files)
      unattributed.push(...files)
    }
  }

  return { candidates, unattributed }
}

function relativeTestPath(workspaceRoot, file) {
  return path.relative(workspaceRoot, file)
}
