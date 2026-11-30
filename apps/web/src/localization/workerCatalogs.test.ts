/**
 * No Web Worker bundle may ship a wording catalog.
 *
 * Code that runs in a worker carries its text as data (`text()` from the catalog-free
 * `@printstream/shared/localized-text`, see docs/localization.md), because the catalogs would be
 * copied into every worker that reaches them: the import-staging worker once grew to 1.1 MB, half of
 * it the English catalog, through shared three-mf code that imported `text` from
 * `messages/catalogs.ts`, whose module-level copy of the English JSON no bundler could drop.
 *
 * A type check cannot see this and a reviewer rarely will, so the check bundles each worker the way
 * Vite discovers it (`new Worker(new URL('./x.ts', import.meta.url))`) and asserts that no catalog
 * JSON contributes bytes to the output. It checks what ships rather than what is imported: shared
 * modules a worker runs may import `messages/catalogs.ts` (`validation.ts` does, for `hasMessage`),
 * which is harmless while nothing the worker calls reads a catalog.
 *
 * The bundle reads the whole worker graph from disk, which the test-result cache cannot see.
 * @validate-cache-never
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { build } from 'esbuild'
import { firstPartySourceOnly, repoRoot } from '../test-utils/firstPartyBundle'
import { readSourceTree } from '../test-utils/sourceTree'

/** A worker entry as Vite finds it: `new Worker(new URL('<relative path>', import.meta.url)`. */
const WORKER_ENTRY = /new\s+(?:Shared)?Worker\(\s*new\s+URL\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g

/** Any worker construction, so one written another way is caught instead of silently unchecked. */
const ANY_WORKER = /new\s+(?:Shared)?Worker\(/g

/** Vite's other worker form, `import X from './x?worker'`, which the entry pattern does not read. */
const WORKER_QUERY_IMPORT = /['"][^'"]+\?(?:shared)?worker(?:&[^'"]*)?['"]/

/** Any wording catalog, public or private: `messages/<catalog>.json`. */
const CATALOG_JSON = /(^|\/)messages\/[^/]+\.json$/

/** Worker entries the web app constructs, and any construction the entry pattern cannot read. */
async function workerEntries(): Promise<{ entries: string[]; unreadable: string[] }> {
  const entries = new Set<string>()
  const unreadable: string[] = []
  for (const file of await readSourceTree()) {
    if (/\.test(kit)?\.tsx?$/.test(file.relativePath)) continue
    const found = [...file.source.matchAll(WORKER_ENTRY)]
    for (const match of found) entries.add(path.resolve(path.dirname(file.absolutePath), match[1]!))
    const constructions = [...file.source.matchAll(ANY_WORKER)].length
    if (constructions !== found.length || WORKER_QUERY_IMPORT.test(file.source)) unreadable.push(file.relativePath)
  }
  return { entries: [...entries].sort(), unreadable }
}

test('every worker the web app constructs is one this check can find', async () => {
  const { entries, unreadable } = await workerEntries()
  assert.deepEqual(unreadable, [], 'construct workers as new Worker(new URL(\'./x.ts\', import.meta.url)) so this check bundles them')
  assert.ok(entries.length > 0, 'found no worker entries, so the pattern no longer matches how workers are built')
})

test('no worker bundle ships a wording catalog', async () => {
  const { entries } = await workerEntries()
  const result = await build({
    entryPoints: entries,
    bundle: true,
    write: false,
    metafile: true,
    format: 'esm',
    platform: 'browser',
    logLevel: 'silent',
    outdir: path.join(repoRoot, '.esbuild-worker-check-unused'),
    absWorkingDir: repoRoot,
    plugins: [firstPartySourceOnly()]
  })

  const shipped: string[] = []
  for (const output of Object.values(result.metafile.outputs)) {
    if (!output.entryPoint) continue
    for (const [input, { bytesInOutput }] of Object.entries(output.inputs)) {
      if (CATALOG_JSON.test(input) && bytesInOutput > 0) {
        shipped.push(`${output.entryPoint} ships ${input} (${bytesInOutput} bytes)`)
      }
    }
  }
  assert.deepEqual(
    shipped,
    [],
    'worker code must not read the catalogs; use text() from @printstream/shared/localized-text (docs/localization.md)'
  )
})
