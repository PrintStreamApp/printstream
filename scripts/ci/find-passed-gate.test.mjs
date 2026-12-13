import assert from 'node:assert/strict'
import { test } from 'node:test'
import { candidateRunIds, findPassedGateRun, hasPassedGate, isGateJobName } from './find-passed-gate.mjs'

const API = 'https://api.example'

/** Serves canned Actions API pages keyed by run id, recording which URLs were asked for. */
function fakeApi(runs, jobsByRun) {
  const requested = []
  const fetchJson = async (url) => {
    requested.push(url)
    if (url.includes('/actions/runs?head_sha=')) return { workflow_runs: runs }
    const match = url.match(/\/actions\/runs\/(\d+)\/jobs/)
    if (match) return { jobs: jobsByRun[match[1]] ?? [] }
    throw new Error(`unexpected ${url}`)
  }
  return { fetchJson, requested }
}

function lookup(fetchJson, runId = 1, jobName = 'checks') {
  return findPassedGateRun({ api: API, repository: 'owner/repo', sha: 'abc', runId, token: 't', jobName, fetchJson })
}

test('recognises the named gate job standalone and as a called gate, and nothing else', () => {
  assert.equal(isGateJobName('checks', 'checks'), true)
  assert.equal(isGateJobName('gate / checks', 'checks'), true)
  assert.equal(isGateJobName('gate / powershell-syntax', 'checks'), false)
  assert.equal(isGateJobName('checks-android', 'checks'), false)
})

test('a test shard is only vouched for by the same shard of the same split', () => {
  assert.equal(isGateJobName('gate / tests 2/3', 'tests 2/3'), true)
  assert.equal(isGateJobName('gate / tests 1/3', 'tests 2/3'), false)
  assert.equal(isGateJobName('gate / tests 2/4', 'tests 2/3'), false)
  // The aggregate job only reports the others; it proves nothing about any one of them.
  assert.equal(isGateJobName('gate / validate', 'tests 2/3'), false)
})

test('a run never vouches for itself, and pull-request runs are never reused', () => {
  const runs = [
    { id: 1, event: 'push' },
    { id: 2, event: 'pull_request' },
    { id: 3, event: 'workflow_dispatch' },
    { id: 4, event: 'push' }
  ]
  assert.deepEqual(candidateRunIds(runs, 1), [3, 4])
})

test('only a successful gate job counts as a pass', () => {
  assert.equal(hasPassedGate([{ name: 'gate / checks', conclusion: 'success' }], 'checks'), true)
  assert.equal(hasPassedGate([{ name: 'gate / checks', conclusion: 'failure' }], 'checks'), false)
  assert.equal(hasPassedGate([{ name: 'gate / checks', conclusion: null }], 'checks'), false)
  assert.equal(hasPassedGate([{ name: 'publish', conclusion: 'success' }], 'checks'), false)
})

test('finds an earlier run of the same commit whose gate passed', async () => {
  const { fetchJson } = fakeApi(
    [{ id: 9, event: 'push' }, { id: 8, event: 'push' }],
    {
      9: [{ name: 'gate / checks', conclusion: 'failure' }],
      8: [{ name: 'gate / checks', conclusion: 'success' }, { name: 'publish', conclusion: 'success' }]
    }
  )
  assert.equal(await lookup(fetchJson), 8)
})

test('a commit with no passed gate elsewhere runs the full gate', async () => {
  const { fetchJson, requested } = fakeApi(
    [{ id: 1, event: 'push' }, { id: 5, event: 'pull_request' }],
    { 1: [{ name: 'checks', conclusion: 'success' }], 5: [{ name: 'checks', conclusion: 'success' }] }
  )
  assert.equal(await lookup(fetchJson, 1), null)
  // Neither this run nor the pull-request run is even inspected.
  assert.equal(requested.filter((url) => url.includes('/jobs')).length, 0)
})

test('an API failure propagates so the caller falls back to the full gate', async () => {
  const fetchJson = async () => {
    throw new Error('GitHub API 403')
  }
  await assert.rejects(lookup(fetchJson), /403/)
})
