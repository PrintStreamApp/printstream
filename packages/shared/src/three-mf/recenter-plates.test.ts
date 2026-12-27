import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bedMoveForPrinterChange, bedSizeFromPrintableArea, plateColumnCount, plateRecenterOffset, recenterBuildItemsXml, recenterPrimeTowers } from './recenter-plates.js'

const P1S = { width: 256, depth: 256 }
const H2D = { width: 350, depth: 320 }
const P1S_TO_H2D = { source: P1S, target: H2D }
const H2D_REACH = ['0x0,325x0,325x320,0x320', '25x0,350x0,350x320,25x320']

/** A `model_settings.config` with these `[objectId, instanceId]` pairs on each plate. */
function plates(...contents: Array<Array<[number, number]>>): string {
  const body = contents.map((instances, index) => `<plate><metadata key="plater_id" value="${index + 1}"/>${instances.map(([objectId, instanceId]) =>
    `<model_instance><metadata key="object_id" value="${objectId}"/><metadata key="instance_id" value="${instanceId}"/></model_instance>`).join('')}</plate>`)
  return `<config>${body.join('\n')}</config>`
}

function item(objectId: number, x: number, y: number): string {
  return `<item objectid="${objectId}" transform="1 0 0 0 1 0 0 0 1 ${x} ${y} 5" printable="1"/>`
}

/** Where each build item ends up, in document order. */
function positions(modelXml: string): Array<[number, number]> {
  return [...modelXml.matchAll(/transform="([^"]*)"/g)].map((match) => {
    const values = (match[1] ?? '').split(' ').map(Number)
    return [Math.round((values[9] ?? 0) * 10) / 10, Math.round((values[10] ?? 0) * 10) / 10]
  })
}

test('plateColumnCount matches BambuStudio grid (ceil-ish sqrt)', () => {
  assert.deepEqual([1, 2, 4, 9, 12].map(plateColumnCount), [1, 2, 2, 3, 4])
})

test('plateRecenterOffset reproduces BambuStudio P1S to H2D plate-2 shift', () => {
  const near = ([dx, dy]: [number, number], ex: number, ey: number) => {
    assert.ok(Math.abs(dx - ex) < 1e-9, `dx ${dx} ~ ${ex}`)
    assert.ok(Math.abs(dy - ey) < 1e-9, `dy ${dy} ~ ${ey}`)
  }
  // plate index 1 (Plate 2), 2 plates: col=1, row=0 -> dx=(350-256)*1.7=159.8, dy=(320-256)*0.5=32
  near(plateRecenterOffset(1, 2, P1S_TO_H2D), 159.8, 32)
  near(plateRecenterOffset(0, 2, P1S_TO_H2D), 47, 32)
  assert.deepEqual(plateRecenterOffset(1, 4, { source: H2D, target: H2D }), [0, 0])
})

test('every object moves with its own plate, onto a larger bed or a smaller one', () => {
  const model = `<model><build>${item(2, 446.8, 114.6)}${item(4, 122.5, 133.4)}${item(9, 1, 1)}</build></model>`
  const settings = plates([[4, 0]], [[2, 0]])
  const larger = recenterBuildItemsXml(model, settings, P1S_TO_H2D)
  assert.deepEqual(positions(larger), [[606.6, 146.6], [169.5, 165.4], [1, 1]], 'an item on no plate stays')

  const back = recenterBuildItemsXml(larger, settings, { source: H2D, target: P1S })
  assert.deepEqual(positions(back), [[446.8, 114.6], [122.5, 133.4], [1, 1]])
  assert.equal(recenterBuildItemsXml(model, settings, { source: H2D, target: H2D }), model)
})

test('copies of one object on different plates each move with their own', () => {
  const model = `<model><build>${item(2, 100, 100)}${item(2, 446.8, 114.6)}</build></model>`
  assert.deepEqual(positions(recenterBuildItemsXml(model, plates([[2, 0]], [[2, 1]]), P1S_TO_H2D)), [[147, 132], [606.6, 146.6]])
})

test('the purge tower takes the same shift as the objects on its plate', () => {
  const settings = { layer_height: '0.2', prime_tower_width: '35', wipe_tower_x: ['23.5', '165'], wipe_tower_y: ['91', 'nil'] }
  assert.deepEqual(recenterPrimeTowers(settings, P1S_TO_H2D), {
    ...settings,
    wipe_tower_x: ['70.5', '212'],
    wipe_tower_y: ['123', 'nil']
  })
  assert.deepEqual(recenterPrimeTowers({ layer_height: '0.2' }, P1S_TO_H2D), { layer_height: '0.2' })
})

test('the purge tower stays on the bed and within reach of every nozzle', () => {
  const tower = (x: string, move: Parameters<typeof recenterPrimeTowers>[1], extra: Record<string, unknown> = {}) =>
    recenterPrimeTowers({ prime_tower_width: '35', wipe_tower_x: [x], ...extra }, move).wipe_tower_x
  assert.deepEqual(tower('20', { source: H2D, target: P1S }), ['15'])
  assert.deepEqual(tower('300', { source: H2D, target: P1S }), ['206'])
  // Same bed size, but the second nozzle does not reach the left strip.
  assert.deepEqual(tower('15', { source: H2D, target: H2D }, { extruder_printable_area: H2D_REACH }), ['40'])
})

test('a move is only made for a change of printer', () => {
  const area = (bed: { width: number; depth: number }) => ['0x0', `${bed.width}x0`, `${bed.width}x${bed.depth}`, `0x${bed.depth}`]
  const p1s = { printer_model: 'Bambu Lab P1S', printable_area: area(P1S) }
  assert.deepEqual(bedMoveForPrinterChange(p1s, { printer_model: 'Bambu Lab H2D', printable_area: area(H2D) }), P1S_TO_H2D)
  assert.equal(bedMoveForPrinterChange(p1s, { ...p1s }), null)
  assert.equal(bedMoveForPrinterChange({ printer_model: 'Bambu Lab P1S' }, p1s), null, 'a project that states no bed')
})

test('bedSizeFromPrintableArea parses a Bambu rectangle', () => {
  assert.deepEqual(bedSizeFromPrintableArea(['0x0', '350x0', '350x320', '0x320']), H2D)
  assert.equal(bedSizeFromPrintableArea(['0x0']), null)
  assert.equal(bedSizeFromPrintableArea('nope'), null)
})
