/** Launching the installed web app reopens the last workspace; asking for the chooser never does. */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { afterEach, beforeEach, test } from 'node:test'
import { rememberLastWorkspace, resolveLaunchWorkspace } from './lastWorkspace'

const farm = { id: 'workspace-1', slug: 'farm', name: 'Farm' }
const studio = { id: 'workspace-2', slug: 'studio', name: 'Studio' }
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')

beforeEach(() => {
  const values = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value) },
      removeItem: (key: string) => { values.delete(key) }
    }
  })
})

afterEach(() => {
  if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
  else Reflect.deleteProperty(globalThis, 'localStorage')
})

test('a launch reopens the last workspace, and an explicit chooser visit does not', () => {
  rememberLastWorkspace(studio.id)
  assert.equal(resolveLaunchWorkspace('?launch=1', [farm, studio])?.slug, 'studio')
  assert.equal(resolveLaunchWorkspace('', [farm, studio]), null)
})

test('a launch shows the chooser with nothing remembered or access lost', () => {
  assert.equal(resolveLaunchWorkspace('?launch=1', [farm, studio]), null)
  rememberLastWorkspace(studio.id)
  assert.equal(resolveLaunchWorkspace('?launch=1', [farm]), null)
})

test('the web manifest starts the installed app with the launch marker', async () => {
  const config = await readFile(new URL('../../vite.config.ts', import.meta.url), 'utf8')
  const startUrl = /start_url: '([^']+)'/.exec(config)?.[1]
  assert.ok(startUrl)
  rememberLastWorkspace(farm.id)
  assert.equal(resolveLaunchWorkspace(new URL(startUrl, 'https://printstream.example').search, [farm])?.slug, 'farm')
})
