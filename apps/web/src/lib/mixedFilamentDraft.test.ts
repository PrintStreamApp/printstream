import assert from 'node:assert/strict'
import { test } from 'node:test'
import { balanceShares, evenShares, findMixDraftProblem, matchColor, matchMaterialColor, mixMaterialType, sharesFromRatios, startingMix, suggestedMixes,
  type MixedFilamentComponentOption } from './mixedFilamentDraft'

const material = (id: number, color: string, type = 'PLA', nozzleSize: string | null = null): MixedFilamentComponentOption =>
  ({ id, number: id, label: type, name: type, color, type, nozzleSize })
const blue = material(1, '#002185')
const yellow = material(2, '#FCD300')
const red = material(3, '#FF0000')
const petg = material(4, '#00FF00', 'PETG')

test('shares always add up to 100', () => {
  assert.deepEqual([evenShares(2), evenShares(3)], [[50, 50], [34, 33, 33]])
  assert.deepEqual(sharesFromRatios([0.333, 0.333, 0.334], 3), [33, 33, 34])
  assert.deepEqual(sharesFromRatios([0.5], 2), [50, 50])
})

test('a draft names what is wrong with it', () => {
  const problem = (componentIds: number[], shares: number[], materials = [blue, yellow, red, petg]) =>
    findMixDraftProblem({ componentIds, shares }, materials)
  assert.equal(problem([1, 2], [90, 10]), null)
  assert.equal(problem([1, 2], [95, 5])?.kind, 'shares')
  assert.equal(problem([1, 2], [60, 60])?.kind, 'shares')
  assert.equal(problem([1, 1], [50, 50])?.kind, 'duplicate')
  assert.equal(problem([1, 9], [50, 50])?.kind, 'missing')
  assert.deepEqual(problem([1, 4], [50, 50]), { kind: 'type', first: blue, second: petg })
  assert.equal(problem([1, 2], [50, 50], [material(1, '#002185', 'PLA', '0.4'), material(2, '#FCD300', 'PLA', '0.2')])?.kind, 'size')
})

test('a new mix starts from two materials that can be mixed', () => {
  assert.deepEqual(startingMix([petg, blue, yellow]).componentIds, [1, 2])
  assert.deepEqual(startingMix([petg, blue]).componentIds, [4, 1])
})

test('suggestions combine only what prints together, each colour once', () => {
  assert.equal(suggestedMixes([blue, yellow, red, petg], 2, null).length, 3)
  assert.equal(suggestedMixes([blue, yellow, red, petg], 3, null).length, 3)
  assert.equal(suggestedMixes([blue, { ...yellow, id: 5 }, yellow], 2, null).length, 1)
})

test('changing one share gives the rest to the others in proportion, never below the least', () => {
  assert.deepEqual(balanceShares([50, 50], 1, 30), [70, 30])
  assert.deepEqual(balanceShares([34, 33, 33], 0, 50), [50, 25, 25])
  assert.deepEqual(balanceShares([40, 45, 15], 0, 80), [80, 10, 10])
  assert.deepEqual(balanceShares([34, 33, 33], 2, 99), [10, 10, 80])
  assert.deepEqual(balanceShares([50, 50], 0, 2), [10, 90])
  // A project from elsewhere can hold shares the dialog would not make.
  assert.deepEqual(balanceShares([100, 0, 0], 0, 60), [60, 20, 20])
  for (let value = 10; value <= 80; value += 1) {
    const shares = balanceShares([17, 62, 21], 2, value)
    assert.equal(shares.reduce((sum, share) => sum + share, 0), 100)
    assert.ok(shares.every((share) => share >= 10))
  }
})

test('a support material is not suggested as part of a mix', () => {
  assert.equal(suggestedMixes([blue, yellow, { ...red, matchBlock: 'support' }], 2, null).length, 1)
})

test('a material of unknown type can be mixed with any type, whatever its name says', () => {
  // Its label is the name of a preset, so comparing it with "PLA" left it out of every suggestion.
  const unnamed = { ...material(6, '#FCD300', 'My PLA @BBL X1C'), isTypeKnown: false }
  assert.deepEqual(startingMix([unnamed, blue]).componentIds, [6, 1])
  assert.deepEqual(matchColor('#2F8D38', [blue, unnamed, petg], null)?.componentIds, [1, 6])
  // It never ties two known types together.
  const threeWay = suggestedMixes([blue, unnamed, petg], 3, null)
  assert.deepEqual(threeWay, [])
  assert.equal(mixMaterialType([unnamed, blue]), 'PLA')
})

test('a colour is matched from the other materials of one type', () => {
  const green = material(5, '#2F8D38', 'PETG')
  assert.deepEqual(matchMaterialColor(5, [blue, yellow, red, petg, green], null), { componentIds: [1, 2], shares: [50, 50], color: '#2F8D38' })
  assert.equal(matchMaterialColor(5, [blue, green], null), null)
  assert.equal(matchMaterialColor(9, [blue, yellow], null), null)
})

test('matching neither aims at nor mixes a material BambuStudio leaves out', () => {
  const green = material(5, '#2F8D38')
  const clearBlue: MixedFilamentComponentOption = { ...blue, matchBlock: 'transparent' }
  assert.equal(matchMaterialColor(5, [clearBlue, yellow, green], null), null, 'nothing is left to mix with yellow')
  assert.equal(matchMaterialColor(5, [blue, yellow, { ...green, matchBlock: 'multicolor' }], null), null)
})
