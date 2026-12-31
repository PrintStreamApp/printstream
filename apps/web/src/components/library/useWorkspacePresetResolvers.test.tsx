/**
 * Which version of a file its own process and material values are read from. An archived version
 * shares the current one's id, so a request naming only the id is answered from the wrong bytes.
 */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals({ url: 'http://localhost/library' })
const { cleanup, renderHook } = await import('@testing-library/react')
const { useWorkspacePresetResolvers } = await import('./useWorkspacePresetResolvers')

const originalFetch = globalThis.fetch
afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})
after(() => dom.window.close())

/** Resolve one process and one material preset, and return the version each request named. */
async function requestedVersions(source: { versionId: string | null; fileRevision: string | null }) {
  const versions: unknown[] = []
  globalThis.fetch = async (_input, init) => {
    versions.push((JSON.parse(String(init?.body)) as { sourceFileUploadedAt?: string }).sourceFileUploadedAt)
    return new Response('{}', { headers: { 'content-type': 'application/json' } })
  }
  const { result } = renderHook(() => useWorkspacePresetResolvers({ fileId: 'file-1', ...source }))
  const request = { targetId: null, sourceFileId: 'file-1' }
  await result.current.resolveFileProcessConfig({ ...request, processProfileId: 'project:process:A' })
  await result.current.resolveFileFilamentConfig({ ...request, filamentProfileId: 'project:filament:A', projectFilamentId: 1 })
  return versions
}

test('an archived version is resolved from its own content', async () => {
  assert.deepEqual(await requestedVersions({ versionId: 'version-1', fileRevision: 'v1' }), ['v1', 'v1'])
})

test('the current version keeps the default, so an editor sees what it saved', async () => {
  assert.deepEqual(await requestedVersions({ versionId: null, fileRevision: 'v2' }), [undefined, undefined])
})

test('another version of the same file never shares a resolver, whose identity scopes the cache', () => {
  const view = renderHook(
    ({ fileRevision }: { fileRevision: string }) => useWorkspacePresetResolvers({ fileId: 'file-1', versionId: null, fileRevision }),
    { initialProps: { fileRevision: 'v1' } }
  )
  const first = view.result.current
  view.rerender({ fileRevision: 'v1' })
  assert.equal(view.result.current, first)
  view.rerender({ fileRevision: 'v2' })
  assert.notEqual(view.result.current.resolveFileFilamentConfig, first.resolveFileFilamentConfig)
})
