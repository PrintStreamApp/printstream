import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MemoryLruCache } from './memory-cache.js'

test('MemoryLruCache evicts the least recently used entry when full', () => {
  let now = 0
  const cache = new MemoryLruCache<string, string>({
    maxEntries: 2,
    ttlMs: 1_000,
    now: () => now
  })

  cache.set('a', 'alpha')
  cache.set('b', 'bravo')
  assert.equal(cache.get('a'), 'alpha')

  now += 1
  cache.set('c', 'charlie')

  assert.equal(cache.get('a'), 'alpha')
  assert.equal(cache.get('b'), undefined)
  assert.equal(cache.get('c'), 'charlie')
})

test('MemoryLruCache expires entries after the configured ttl', () => {
  let now = 0
  const cache = new MemoryLruCache<string, string>({
    maxEntries: 2,
    ttlMs: 100,
    now: () => now
  })

  cache.set('a', 'alpha')
  now = 99
  assert.equal(cache.get('a'), 'alpha')

  now = 100
  assert.equal(cache.get('a'), undefined)
  assert.equal(cache.size, 0)
})

test('MemoryLruCache disabled mode behaves like a permanent cache miss', () => {
  const cache = new MemoryLruCache<string, string>({
    maxEntries: 2,
    ttlMs: 100,
    enabled: false
  })

  cache.set('a', 'alpha')

  assert.equal(cache.get('a'), undefined)
  assert.equal(cache.size, 0)
})

test('a weight limit evicts the oldest entries, but never the newest', () => {
  const cache = new MemoryLruCache<string, number>({ maxEntries: 10, weight: { max: 10, of: (value) => value } })
  cache.set('a', 4)
  cache.set('b', 4)
  cache.get('a')
  cache.set('c', 4)
  assert.deepEqual([cache.get('a'), cache.get('b'), cache.get('c')], [4, undefined, 4])

  cache.set('a', 1)
  cache.set('d', 5)
  assert.equal(cache.size, 3, 'a replaced entry counts with its new weight only')
  cache.set('huge', 50)
  assert.deepEqual([cache.size, cache.get('huge')], [1, 50])
})

test('an entry lives on when it is read, where the cache asks for that', () => {
  let now = 0
  const cache = new MemoryLruCache<string, string>({ maxEntries: 2, ttlMs: 100, renewOnRead: true, now: () => now })
  cache.set('a', 'alpha')
  cache.set('b', 'beta')

  now = 90
  assert.equal(cache.get('a'), 'alpha')
  now = 150
  assert.deepEqual([cache.get('a'), cache.get('b')], ['alpha', undefined])
})
