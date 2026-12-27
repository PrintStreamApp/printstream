/**
 * Brim ears through a save. BambuStudio measures a one-part object's ears from the middle of that
 * part, so ears written in the object's own coordinates sit above the bed and none of them print.
 * The expected positions here are the ones the 2.9.2.65 engine was seen to print.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { planEditedThreeMf, readThreeMfBakeSource, type ThreeMfBakeSource } from './bake.js'
import { parseBrimEarPoints } from './brim-ear-points.js'
import type { SceneEdit } from '../slicing.js'

const EARS_ENTRY = 'Metadata/brim_ear_points.txt'
const IDENTITY = '1 0 0 0 1 0 0 0 1 0 0 0'

/** A mesh whose box runs from the origin to `size`. */
function mesh(size: [number, number, number]): string {
  const [x, y, z] = size
  return `<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="${x}" y="0" z="0"/><vertex x="0" y="${y}" z="0"/><vertex x="0" y="0" z="${z}"/></vertices>`
    + '<triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/></triangles></mesh>'
}

function model(objects: string, placedIds: number[]): string {
  return `<model unit="millimeter"><resources>${objects}</resources><build>${placedIds.map((id) => `<item objectid="${id}"/>`).join('')}</build></model>`
}

/** Settings for one object whose parts are `partIds`. `textInfo` goes on the first. */
function settings(objectId: number, partIds: number[], textInfo = ''): string {
  const parts = partIds.map((id, index) => `<part id="${id}" subtype="normal_part"><metadata key="name" value="P${id}"/>${index === 0 ? textInfo : ''}</part>`)
  return `<config><object id="${objectId}"><metadata key="name" value="A"/>${parts.join('')}</object></config>`
}

function source(overrides: Partial<ThreeMfBakeSource> = {}): ThreeMfBakeSource {
  return {
    modelXml: model(`<object id="1" type="model">${mesh([10, 20, 30])}</object>`, [1]),
    modelSettingsXml: settings(1, [1]),
    projectSettingsJson: null,
    customGcodeXml: null,
    sliceInfoXml: null,
    modelRelsXml: null,
    subModelEntries: new Map(),
    hasBase: true,
    ...overrides
  }
}

/** Two boxes of 10 x 20 x 30 in one object, the second standing on the first. */
const TWO_PARTS = {
  modelXml: model([
    `<object id="1" type="model">${mesh([10, 20, 30])}</object>`,
    `<object id="2" type="model">${mesh([10, 20, 30])}</object>`,
    `<object id="3" type="model"><components><component objectid="1" transform="${IDENTITY}"/><component objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 30"/></components></object>`
  ].join(''), [3]),
  modelSettingsXml: settings(3, [1, 2])
}

const at = (objectId: number, x = 0) => ({
  objectId, plateIndex: 1, position: { x, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 }
})
const ears = (objectId: number, x = 0) => ({ objectId, points: [{ x, y: 0, z: 0, radius: 4 }] })
const place = (objectId: number, more: Partial<SceneEdit> = {}): SceneEdit => ({ plates: [{ index: 1 }], instances: [at(objectId)], ...more })

/** Save, and return the ears file with the model it belongs to. */
function save(base: ThreeMfBakeSource, edit: SceneEdit) {
  const { copy } = planEditedThreeMf(base, edit, [])
  assert.ok(copy)
  const modelXml = copy.transforms.get('3D/3dmodel.model')!('')!
  return { copy, modelXml, text: copy.transforms.get(EARS_ENTRY)!(base.brimEarPointsText ?? '') ?? '' }
}

test('a one-part object writes its ears from the middle of the part, and they read back in place', () => {
  const { text, modelXml } = save(source(), place(1, { brimEars: [ears(1)] }))
  assert.equal(text, 'brim_points_format_version=0 origins=1:5.000000,10.000000,15.000000\nobject_id=1|-5.000000 -10.000000 -15.000000 4.000000\n')
  assert.deepEqual(parseBrimEarPoints(text, modelXml).get(1), [{ x: 0, y: 0, z: 0, radius: 4 }])
})

test('the middle includes how the part is placed in its object', () => {
  const modelXml = model([
    `<object id="1" type="model">${mesh([10, 20, 30])}</object>`,
    '<object id="2" type="model"><components><component objectid="1" transform="0 1 0 -1 0 0 0 0 1 100 0 0"/></components></object>'
  ].join(''), [2])
  const { text } = save(source({ modelXml, modelSettingsXml: settings(2, [1]) }), place(2, { brimEars: [ears(2)] }))
  assert.match(text, /origins=1:90\.000000,5\.000000,15\.000000/)
})

test('an object of several parts keeps its own origin', () => {
  const { text } = save(source(TWO_PARTS), place(3, { brimEars: [ears(3)] }))
  assert.equal(text, 'brim_points_format_version=0\nobject_id=1|0.000000 0.000000 0.000000 4.000000\n')
})

test('a text keeps its origin, because BambuStudio does not centre a text', () => {
  const modelSettingsXml = settings(1, [1], '<text_info text="Hi" font_name="Arial"/>')
  const { text } = save(source({ modelSettingsXml }), place(1, { brimEars: [ears(1)] }))
  assert.equal(text, 'brim_points_format_version=0\nobject_id=1|0.000000 0.000000 0.000000 4.000000\n')
})

test('any save corrects ears an older version wrote, without moving them in the editor', () => {
  const brimEarPointsText = 'brim_points_format_version=0\nobject_id=1|0 0 0 4\n'
  const { text, modelXml } = save(source({ brimEarPointsText }), place(1))
  assert.match(text, /object_id=1\|-5\.000000 -10\.000000 -15\.000000/)
  assert.deepEqual(parseBrimEarPoints(text, modelXml).get(1), [{ x: 0, y: 0, z: 0, radius: 4 }])
})

test('ears BambuStudio wrote are carried over as they are', () => {
  const brimEarPointsText = 'brim_points_format_version=1\nobject_id=1|0 0 0 4 -1\n'
  assert.equal(save(source({ brimEarPointsText }), place(1)).text, brimEarPointsText)
})

test('ears follow the origin when a save leaves the object with one part', () => {
  const brimEarPointsText = 'brim_points_format_version=1\nobject_id=1|0 0 0 4 -1 1 0 0 4 1\n'
  const edit = place(3, { removedParts: [{ objectId: 3, partIndex: 1 }] })
  const { text } = save(source({ ...TWO_PARTS, brimEarPointsText }), edit)
  assert.equal(text, 'brim_points_format_version=0 origins=1:5.000000,10.000000,15.000000\nobject_id=1|-5.000000 -10.000000 -15.000000 4.000000\n')
})

test('an independent copy keeps its own ears, height ranges, layer heights and painting', () => {
  const edit = place(1, {
    instances: [at(1), at(-1, 40)],
    objectClones: [{ objectId: -1, sourceObjectId: 1 }],
    brimEars: [ears(1), ears(-1, 10)],
    heightRanges: [{ objectId: -1, ranges: [{ minZ: 0, maxZ: 2, settings: { layer_height: '0.1' } }] }],
    layerHeightProfiles: [{ objectId: -1, profile: [0, 0.2, 10, 0.2, 20, 0.1, 30, 0.1] }],
    supportPaint: [{ objectId: -1, componentObjectId: 1, triangles: { 0: '4' } }]
  })
  const { copy, text, modelXml } = save(source(), edit)
  assert.deepEqual(parseBrimEarPoints(text, modelXml).get(2), [{ x: 10, y: 0, z: 0, radius: 4 }])
  assert.match(copy.transforms.get('Metadata/layer_config_ranges.xml')!('')!, /<object id="2">/)
  assert.match(copy.transforms.get('Metadata/layer_heights_profile.txt')!('')!, /^object_id=2\|/)
  assert.doesNotMatch(/<object id="1"[\s\S]*?<\/object>/.exec(modelXml)![0], /paint_supports/)
  assert.match(/<object id="2"[\s\S]*?<\/object>/.exec(modelXml)![0], /paint_supports="4"/)
})

test('a mesh in its own file is read to place the ears, and a copy of it takes its own painting', async () => {
  const entries: Record<string, string> = {
    '3D/3dmodel.model': model('<object id="2" type="model"><components><component p:path="/3D/Objects/a.model" objectid="1"/></components></object>', [2]),
    '3D/Objects/a.model': `<model><resources><object id="1" type="model">${mesh([10, 20, 30])}</object></resources></model>`,
    'Metadata/model_settings.config': settings(2, [1])
  }
  const edit = place(2, {
    instances: [at(2), at(-1, 40)],
    objectClones: [{ objectId: -1, sourceObjectId: 2 }],
    brimEars: [ears(2), ears(-1)],
    supportPaint: [{ objectId: -1, componentObjectId: 1, triangles: { 0: '4' } }]
  })
  const base = await readThreeMfBakeSource(async (entryPath) => entries[entryPath] ?? null, edit)
  const { copy, text } = save(base, edit)
  assert.match(text, /origins=1:5\.000000,10\.000000,15\.000000;2:5\.000000,10\.000000,15\.000000/)
  const copied = copy.appendEntries.find((entry) => entry.name.startsWith('3D/Objects/'))
  assert.match(String(copied?.content), /paint_supports="4"/)
})
