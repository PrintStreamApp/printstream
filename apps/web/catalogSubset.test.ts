import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { parseCatalogSubsetSpecifier, pickCatalogEntries } from './catalogSubset.js'

const sharedRoot = path.resolve('/repo/packages/shared/src')

test('a subset keeps exact keys and every key under a prefix', () => {
  const catalog = { 'a.b.one': '1', 'a.b.two': '2', 'a.c': '3', 'a.bc': '4' }
  assert.deepEqual(pickCatalogEntries(catalog, ['a.b.', 'a.c']), { 'a.b.one': '1', 'a.b.two': '2', 'a.c': '3' })
})

test('a selector that matches nothing fails, so a renamed key cannot drop out silently', () => {
  assert.throws(() => pickCatalogEntries({ 'a.b': '1' }, ['a.b', 'a.gone']), /"a\.gone" matches no key/)
  assert.throws(() => pickCatalogEntries({ 'a.b': '1' }, ['z.']), /"z\." matches no key/)
})

test('the specifier names a catalog in the shared sources and the keys to keep', () => {
  const request = parseCatalogSubsetSpecifier('catalog-subset:private/messages/en-US.json?keys=cloud.public.,app.title', sharedRoot)
  assert.equal(request.catalogFile, path.join(sharedRoot, 'private/messages/en-US.json'))
  assert.deepEqual(request.selectors, ['cloud.public.', 'app.title'])
})

test('only catalog files inside the shared sources can be read', () => {
  assert.throws(() => parseCatalogSubsetSpecifier('catalog-subset:../../../secrets/messages/x.json?keys=a.b', sharedRoot), /must name a catalog/)
  assert.throws(() => parseCatalogSubsetSpecifier('catalog-subset:locales.ts?keys=a.b', sharedRoot), /must name a catalog/)
  assert.throws(() => parseCatalogSubsetSpecifier('catalog-subset:messages/en-US.json', sharedRoot), /names no keys/)
})
