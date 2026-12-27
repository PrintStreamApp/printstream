import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isOtherMaterialType, materialKey, suggestMaterials, type LibraryMaterial } from './useFilamentLibrary'

test('a file sliced as PLA-BASIC takes the plain PLA on the shelf, without a mismatch warning', () => {
  assert.equal(isOtherMaterialType('PLA', 'PLA-BASIC'), false)
  assert.equal(isOtherMaterialType('PETG', 'PLA-BASIC'), true)
  assert.equal(isOtherMaterialType('PLA-CF', 'PLA-BASIC'), true, 'only the plain grade is the same material')
  assert.equal(isOtherMaterialType(null, 'PLA'), false)
  // An item queued before this kept the sliced spelling, and is still the file's own material.
  assert.equal(materialKey('PLA-BASIC', '#FF0000'), materialKey('PLA', '#ff0000'))

  const shelf = [{ filamentType: 'PETG', color: '#FF0000' }, { filamentType: 'PLA', color: '#C12E1F' }] as LibraryMaterial[]
  assert.equal(suggestMaterials(shelf, 'PLA-BASIC', '#FF0000', 1)[0]?.filamentType, 'PLA')
})
