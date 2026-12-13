/**
 * Owns the full validation gate's runtime prerequisites inside the lock and low-priority
 * wrappers installed by the npm entrypoint. PostgreSQL coverage is mandatory even though targeted test
 * runs remain usable without a database.
 *
 * Runs `validate:stages` (everything) by default. CI splits the gate across parallel jobs and names
 * one part as the only argument (`npm run validate -- validate:checks`, or `test` with
 * NODE_TEST_SHARD set), so each part gets the same database preparation as a full run.
 */
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { checkoutDependencyIssue } from './lib/checkout-dependencies.mjs'

const workspaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

/** The npm scripts a caller may run in place of the whole gate; anything else is a typo. */
const STAGE_SCRIPTS = new Set(['validate:stages', 'validate:checks', 'test'])
const stageScript = process.argv[2] ?? 'validate:stages'
if (!STAGE_SCRIPTS.has(stageScript) || process.argv.length > 3) {
  console.error(`[validate] Unknown stage "${process.argv.slice(2).join(' ')}"; expected one of: ${[...STAGE_SCRIPTS].join(', ')}.`)
  process.exit(1)
}
const dependencyIssue = checkoutDependencyIssue(workspaceRoot)
if (dependencyIssue) {
  console.error(
    `[validate] ${dependencyIssue}. Run \`devkit prepare\` from this worktree before validation; ` +
    'do not link dependencies from another checkout.'
  )
  process.exit(1)
}

// Keep installed-package imports behind the dependency check so a fresh agent worktree receives
// the actionable preparation command instead of an unrelated ERR_MODULE_NOT_FOUND stack trace.
const { prepareValidationDatabase } = await import('./lib/validation-database.mjs')

let prepared
try {
  console.error('[validate] Preparing PostgreSQL; Devkit may refresh checkout dependencies.')
  prepared = await prepareValidationDatabase({ repoRoot: workspaceRoot })
} catch (error) {
  console.error(`[validate] ${error.message}`)
  process.exit(1)
}

console.error(`[validate] PostgreSQL coverage ready (${prepared.source}).`)

const child = spawn(
  'npm',
  ['run', stageScript],
  {
    cwd: workspaceRoot,
    env: prepared.environment,
    stdio: 'inherit',
    shell: process.platform === 'win32'
  }
)

let receivedSignal
const signalExitCodes = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 }
for (const signal of Object.keys(signalExitCodes)) {
  process.once(signal, () => {
    receivedSignal ??= signal
    if (child.exitCode === null && child.signalCode === null) child.kill(signal)
  })
}

child.on('error', (error) => {
  console.error(`[validate] could not start validation: ${error.message}`)
  process.exit(1)
})
child.on('close', (code, signal) => {
  process.exit(receivedSignal ? signalExitCodes[receivedSignal] : signal ? 1 : code ?? 1)
})
