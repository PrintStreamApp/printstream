import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { NativeLocale } from '@printstream/shared'
import { nativeLocalePayload, resetNativeLocaleSyncForTests, syncNativeLocale } from './nativeLocale'

test('the host is told the shown language once per change, and an older host is ignored', async () => {
  resetNativeLocaleSyncForTests()
  const sent: NativeLocale[] = []
  const send = async (payload: NativeLocale) => { sent.push(payload) }
  await syncNativeLocale('de-DE', 'de-DE', send, true)
  await syncNativeLocale('de-DE', 'de-DE', send, true)
  await syncNativeLocale('fr-CA', null, send, true)
  assert.deepEqual(sent, [nativeLocalePayload('de-DE', 'de-DE'), { version: 1, resolvedLocale: 'fr-CA', workspaceLanguage: null }])

  await syncNativeLocale('ja-JP', null, async () => { throw new Error('Unknown request') }, true)
  await syncNativeLocale('ja-JP', null, send, true)
  assert.deepEqual(sent.at(-1), nativeLocalePayload('ja-JP', null))
})

test('a browser outside the installed apps sends nothing', async () => {
  resetNativeLocaleSyncForTests()
  let called = false
  await syncNativeLocale('es-ES', null, async () => { called = true }, false)
  assert.equal(called, false)
})
