/**
 * Decides whether one of CI's gate jobs may skip its work because the exact same commit already
 * passed that job in another workflow run.
 *
 * The gate is split into parallel jobs (`checks` and the `tests i/n` shards), and each looks up its
 * own earlier pass, named in GATE_JOB: a shard can only be vouched for by the same shard of the
 * same split, which is why the shard count is part of the name.
 *
 * Why: every publishing workflow gates itself by calling `ci.yml` (CI-4, D-139), and a release can
 * push one commit to more than one branch, so the same commit was validated once per workflow per
 * branch. A later image build also queued behind the earlier one for that commit and then
 * validated it again, so a release spent most of its time re-proving a green result. The
 * `validate` job serialises per commit (`concurrency` keyed on the SHA), so by the time a second
 * gate for a commit starts, the first has finished and this lookup can reuse it. Each gate job has
 * its own per-commit queue, so the jobs of one gate still run side by side.
 *
 * What counts as a pass: a job named GATE_JOB (or `<caller> / GATE_JOB` when called as a gate)
 * that concluded `success`, in another run of this repository for the same `head_sha`, started by
 * `push` or `workflow_dispatch`. Pull-request runs never reuse or get reused: they test a merge
 * commit, not the head SHA the API reports. A reused job also concludes `success`, so reuse is
 * transitive, which is sound because every chain starts from a run that did the full work.
 *
 * Failure policy: any API problem means "no pass found", so the gate runs in full. A slow correct
 * gate beats a skipped one.
 *
 * Writes `passed=true|false` to `$GITHUB_OUTPUT`. Reads GITHUB_TOKEN, GITHUB_REPOSITORY,
 * GITHUB_SHA, GITHUB_RUN_ID, GITHUB_EVENT_NAME, GITHUB_API_URL and GATE_JOB (the job's own name as
 * the Actions API reports it, for example `tests 2/3`).
 */
import { appendFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/** Events whose runs test exactly `head_sha`, so a pass in one proves the same tree as another. */
const REUSABLE_EVENTS = new Set(['push', 'workflow_dispatch'])

/**
 * True for the named gate job, whether it ran standalone (`checks`) or as a called gate
 * (`gate / checks`).
 *
 * @param {string} name the job name the Actions API reports
 * @param {string} jobName the gate job being looked up
 */
export function isGateJobName(name, jobName) {
  return name === jobName || name.endsWith(` / ${jobName}`)
}

/**
 * Picks the other runs of the same commit whose jobs are worth inspecting.
 *
 * @param {Array<{id: number, event: string}>} runs the API's `workflow_runs` for this head SHA
 * @param {number} currentRunId this run's id, which must never vouch for itself
 * @returns {number[]} candidate run ids, newest first as the API returned them
 */
export function candidateRunIds(runs, currentRunId) {
  return runs
    .filter((run) => run.id !== currentRunId)
    .filter((run) => REUSABLE_EVENTS.has(run.event))
    .map((run) => run.id)
}

/**
 * Whether one run holds a passed copy of the named gate job.
 *
 * @param {Array<{name: string, conclusion: string | null}>} jobs the run's latest-attempt jobs
 * @param {string} jobName the gate job being looked up
 */
export function hasPassedGate(jobs, jobName) {
  return jobs.some((job) => job.conclusion === 'success' && isGateJobName(job.name, jobName))
}

/**
 * Looks up a passed copy of one gate job for this commit through the Actions API.
 *
 * @param {{api: string, repository: string, sha: string, runId: number, token: string,
 *   jobName: string, fetchJson?: (url: string) => Promise<any>}} options `fetchJson` is
 *   injectable for tests
 * @returns {Promise<number | null>} the id of a run where that job passed, or null
 */
export async function findPassedGateRun({ api, repository, sha, runId, token, jobName, fetchJson }) {
  const get = fetchJson ?? ((url) => fetchGitHubJson(url, token))

  const runs = await get(`${api}/repos/${repository}/actions/runs?head_sha=${sha}&per_page=100`)
  for (const candidate of candidateRunIds(runs.workflow_runs ?? [], runId)) {
    const jobs = await get(`${api}/repos/${repository}/actions/runs/${candidate}/jobs?per_page=100`)
    if (hasPassedGate(jobs.jobs ?? [], jobName)) return candidate
  }
  return null
}

/** GETs one Actions API page, failing on any non-2xx so the caller falls back to a full gate. */
async function fetchGitHubJson(url, token) {
  const response = await fetch(url, {
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'x-github-api-version': '2022-11-28'
    }
  })
  if (!response.ok) throw new Error(`GitHub API ${response.status} for ${url}`)
  return response.json()
}

/** Entry point for the workflow step: resolves the answer and records it as a step output. */
async function main() {
  const env = process.env
  let passed = false

  if (!env.GATE_JOB) {
    console.log('::warning::GATE_JOB is not set, so no earlier pass can be matched; running the full gate.')
  } else if (REUSABLE_EVENTS.has(env.GITHUB_EVENT_NAME ?? '')) {
    try {
      const runId = await findPassedGateRun({
        api: env.GITHUB_API_URL ?? 'https://api.github.com',
        repository: env.GITHUB_REPOSITORY,
        sha: env.GITHUB_SHA,
        runId: Number(env.GITHUB_RUN_ID),
        token: env.GITHUB_TOKEN,
        jobName: env.GATE_JOB
      })
      if (runId !== null) {
        passed = true
        console.log(`Commit ${env.GITHUB_SHA} already passed ${env.GATE_JOB} in run ${runId}; skipping it here.`)
      } else {
        console.log(`No earlier passed ${env.GATE_JOB} for ${env.GITHUB_SHA}; running it in full.`)
      }
    } catch (error) {
      console.log(`::warning::Could not check for an earlier passed gate (${error.message}); running the full gate.`)
    }
  } else {
    console.log(`A ${env.GITHUB_EVENT_NAME} run always runs the full gate.`)
  }

  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `passed=${passed}\n`)
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null
if (invokedPath === import.meta.url) {
  await main()
}
