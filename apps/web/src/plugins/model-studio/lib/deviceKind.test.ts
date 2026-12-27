import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { isPhoneOrTablet, reportedMemoryGigabytes } from './deviceKind'

const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
afterEach(() => { if (original) Object.defineProperty(globalThis, 'navigator', original) })

function on(userAgent: string, maxTouchPoints: number): boolean {
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent, maxTouchPoints } })
  return isPhoneOrTablet()
}

test('phones and tablets count, an iPad that says it is a Mac included', () => {
  // An attached mouse changes the pointer queries, not what is asked for here.
  assert.equal(on('Mozilla/5.0 (Linux; Android 16; Pixel Tablet)', 5), true)
  assert.equal(on('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)', 5), true)
  assert.equal(on('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5), true)
})

test('a computer does not count, with a touch screen or without', () => {
  assert.equal(on('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 10), false)
  assert.equal(on('Mozilla/5.0 (X11; Linux x86_64)', 10), false)
  assert.equal(on('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0), false)
})

test('memory is what the browser reports, or nothing', () => {
  const memoryOf = (value: object) => {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value })
    return reportedMemoryGigabytes()
  }
  assert.equal(memoryOf({ deviceMemory: 8 }), 8)
  assert.equal(memoryOf({}), null)
  assert.equal(memoryOf({ deviceMemory: 0 }), null)
})
