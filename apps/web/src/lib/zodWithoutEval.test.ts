/** Zod must not try to generate code in a built page: the production CSP reports every attempt. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { build, type Plugin } from 'vite'
import { zodWithoutEval } from '../../zodWithoutEval'

const webRoot = fileURLToPath(new URL('../..', import.meta.url))
const ENTRY_ID = '\0zod-check-entry'

/** A page that creates one object schema and parses with it. */
const entry: Plugin = {
  name: 'zod-check-entry',
  resolveId: (source) => (source === 'zod-check-entry' ? ENTRY_ID : null),
  load: (id) => (id === ENTRY_ID
    ? "import { z } from 'zod'\nglobalThis.accepted = z.object({ name: z.string() }).safeParse({ name: 'a' }).success"
    : null)
}

/** Builds and runs that page, and counts how often it reached for `Function`. */
async function codeGenerationAttempts(plugins: Plugin[]): Promise<number> {
  const built = await build({
    root: webRoot,
    configFile: false,
    publicDir: false,
    logLevel: 'silent',
    plugins: [entry, ...plugins],
    build: { write: false, rolldownOptions: { input: 'zod-check-entry', output: { format: 'iife' } } }
  })
  const output = (Array.isArray(built) ? built[0]! : built) as { output: Array<{ type: string; code?: string }> }
  const code = output.output.find((file) => file.type === 'chunk')!.code!

  let attempts = 0
  const context = vm.createContext({
    Function: function refusedByPolicy() {
      attempts += 1
      throw new EvalError('Refused by the Content-Security-Policy')
    }
  })
  vm.runInContext(code, context)
  assert.equal(context.accepted, true, 'the page must still parse')
  return attempts
}

test('a built page never asks Zod to generate code', async () => {
  assert.equal(await codeGenerationAttempts([zodWithoutEval()]), 0)
})

test('Zod does try without the plugin, so the check above means something', async () => {
  assert.ok(await codeGenerationAttempts([]) > 0)
})
