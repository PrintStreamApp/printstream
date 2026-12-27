import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'

const SINGLE_BRACES = /(?<!\{)\{\w+\}(?!\})/

test('every placeholder has double braces; a single pair would be shown to the user as it is', () => {
  const catalogs = readdirSync(new URL('.', import.meta.url)).filter((name) => name.endsWith('.json'))
  assert.ok(catalogs.length >= 7)
  for (const name of catalogs) {
    const messages = JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8')) as Record<string, unknown>
    const wrong = Object.entries(messages).filter(([, message]) => SINGLE_BRACES.test(JSON.stringify(message).replaceAll('":{"', ''))).map(([key]) => key)
    assert.deepEqual(wrong, [], name)
  }
})
