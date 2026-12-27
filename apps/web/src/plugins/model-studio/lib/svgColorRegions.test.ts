/**
 * An SVG imported as coloured regions.
 *
 * What matters is what the slicer would get: every region a closed solid, no place claimed by two
 * of them, and each colour on the material that looks most like it.
 */
import assert from 'node:assert/strict'
import test, { after, before } from 'node:test'
import type { JSDOM } from 'jsdom'
import { installJsdomGlobals } from '../../../test-utils/jsdom'
import { isClosedSoup } from './meshBooleanCore'
import type { SourceColorMaterial } from './sourceColorImport'

let dom: JSDOM
let parseSvgShapes: typeof import('./svgGeometry').parseSvgShapes
let regions: typeof import('./svgColorRegions')

before(async () => {
  dom = installJsdomGlobals()
  Object.assign(globalThis, { DOMParser: dom.window.DOMParser, XMLSerializer: dom.window.XMLSerializer })
  parseSvgShapes = (await import('./svgGeometry')).parseSvgShapes
  regions = await import('./svgColorRegions')
})

after(() => {
  dom.window.close()
})

function signedVolume(soup: Float32Array): number {
  let volume = 0
  for (let i = 0; i < soup.length; i += 9) {
    const ax = soup[i]!, ay = soup[i + 1]!, az = soup[i + 2]!
    const bx = soup[i + 3]!, by = soup[i + 4]!, bz = soup[i + 5]!
    const cx = soup[i + 6]!, cy = soup[i + 7]!, cz = soup[i + 8]!
    volume += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)
  }
  return volume / 6
}

function material(id: number, color: string): SourceColorMaterial {
  return { id, color, label: `Material ${id}` } as SourceColorMaterial
}

/** A red square with a blue square painted over its right half, and a blue tile beside it. */
const OVERLAPPING = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <rect x="0" y="0" width="40" height="40" fill="#ff0000"/>
  <rect x="20" y="0" width="40" height="40" fill="#0000ff"/>
  <rect x="60" y="0" width="40" height="40" fill="#0000fe"/>
</svg>`

test('a shape keeps only what nothing painted after it covers', () => {
  const parsed = parseSvgShapes(OVERLAPPING)
  assert.equal(parsed.colorLoops.length, 3)
  const resolved = regions.resolveSvgColorRegions(parsed.colorLoops, 100)
  // 100 source units wide at 100 mm: red keeps 20 x 40, the blues keep 40 x 40 each.
  assert.deepEqual(resolved.map((region) => Math.round(region.area)), [800, 1600, 1600])
  assert.deepEqual(regions.svgRegionColors(resolved), ['#ff0000', '#0000ff', '#0000fe'])
})

test('regions on one material become one closed part, and no volume is claimed twice', () => {
  const parsed = parseSvgShapes(OVERLAPPING)
  const resolved = regions.resolveSvgColorRegions(parsed.colorLoops, 100)
  const materials = [material(1, '#f01010'), material(2, '#1010f0')]
  const byColor = regions.closestMaterialByColor(regions.svgRegionColors(resolved), materials)
  assert.deepEqual([...byColor.values()], [1, 2, 2])

  const { parts } = regions.buildSvgColorParts(resolved, (color) => byColor.get(color)!, 2)
  assert.deepEqual(parts.map((part) => part.filamentId), [1, 2])
  for (const part of parts) assert.ok(isClosedSoup(part.soup), `material ${part.filamentId} is not a closed solid`)
  // The two blue tiles share an edge and one material, so they merge with no wall between them.
  assert.ok(Math.abs(signedVolume(parts[0]!.soup) - 800 * 2) < 0.01)
  assert.ok(Math.abs(signedVolume(parts[1]!.soup) - 3200 * 2) < 0.01)
})

test('the stroke colour wins, an unfilled outline still counts, and a gradient does not', () => {
  const parsed = parseSvgShapes(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <defs><linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs>
    <rect x="0" y="0" width="20" height="20" fill="none" stroke="#00ff00"/>
    <rect x="30" y="0" width="20" height="20" fill="#ff0000" stroke="rgb(0, 0, 255)"/>
    <rect x="60" y="0" width="20" height="20" fill="url(#g)"/>
    <rect x="0" y="60" width="20" height="20"/>
  </svg>`)
  assert.deepEqual(parsed.colorLoops.map((loop) => loop.color), ['#00ff00', '#0000ff', '#000000'])
})

test('regions come out the right way up and curved overlaps stay closed', () => {
  // A disc with a smaller disc painted off-centre over it: curved cuts at no convenient angle.
  const parsed = parseSvgShapes(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <circle cx="50" cy="50" r="40" fill="#ffffff"/>
    <circle cx="65" cy="30" r="25" fill="#000000"/>
    <path d="M 10 90 L 30 90 L 10 70 Z" fill="#ff0000"/>
  </svg>`)
  const resolved = regions.resolveSvgColorRegions(parsed.colorLoops, 80)
  const { parts } = regions.buildSvgColorParts(resolved, (color) => ['#ffffff', '#000000', '#ff0000'].indexOf(color) + 1, 3)
  assert.equal(parts.length, 3)
  let total = 0
  for (const part of parts) {
    assert.ok(isClosedSoup(part.soup), `material ${part.filamentId} is not a closed solid`)
    assert.ok(signedVolume(part.soup) > 0, 'faces must point outward')
    total += signedVolume(part.soup)
  }
  assert.ok(Math.abs(total - resolved.reduce((sum, region) => sum + region.area, 0) * 3) < 0.05)

  // The red triangle is at the bottom left of the drawing (large SVG y), so low model y.
  const red = parts.find((part) => part.filamentId === 3)!.soup
  let maxY = -Infinity
  for (let i = 1; i < red.length; i += 3) maxY = Math.max(maxY, red[i]!)
  assert.ok(maxY < 0, 'the drawing must not be mirrored top to bottom')
})

test('a drawing with no plain colour offers no regions', () => {
  const parsed = parseSvgShapes(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient></defs>
    <rect x="0" y="0" width="20" height="20" fill="url(#g)"/>
  </svg>`)
  assert.equal(parsed.colorLoops.length, 0)
  assert.deepEqual(regions.resolveSvgColorRegions(parsed.colorLoops, 40), [])
})

test('regions honour a clip path', () => {
  const parsed = parseSvgShapes(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <defs><clipPath id="c"><rect x="0" y="0" width="50" height="100"/></clipPath></defs>
    <rect x="10" y="10" width="80" height="80" fill="#ff0000" clip-path="url(#c)"/>
  </svg>`)
  const resolved = regions.resolveSvgColorRegions(parsed.colorLoops, 40)
  assert.equal(resolved.length, 1)
  // Trimmed to 40 x 80 source units, so 40 x 80 mm at 40 mm wide.
  assert.ok(Math.abs(resolved[0]!.area - 3200) < 0.01)
})

test('a backdrop under hundreds of shapes is separated in reasonable time', () => {
  // The commonest real drawing and the worst case for the trim: one big shape that everything
  // else is painted over. 400 discs of 48 segments is about 19,000 cutting triangles.
  let shapes = '<rect x="0" y="0" width="400" height="400" fill="#ffffff"/>'
  for (let i = 0; i < 400; i++) {
    const x = 10 + (i % 20) * 20
    const y = 10 + Math.floor(i / 20) * 20
    shapes += `<circle cx="${x}" cy="${y}" r="${6 + (i % 5)}" fill="${i % 2 === 0 ? '#ff0000' : '#0000ff'}"/>`
  }
  const started = Date.now()
  const parsed = parseSvgShapes(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">${shapes}</svg>`)
  const resolved = regions.resolveSvgColorRegions(parsed.colorLoops, 200)
  const { parts } = regions.buildSvgColorParts(resolved, (color) => ['#ffffff', '#ff0000', '#0000ff'].indexOf(color) + 1, 1)
  const elapsed = Date.now() - started

  assert.equal(parts.length, 3)
  for (const part of parts) assert.ok(isClosedSoup(part.soup), `material ${part.filamentId} is not a closed solid`)
  // The parts tile the 200 x 200 mm square exactly once.
  const volume = parts.reduce((sum, part) => sum + signedVolume(part.soup), 0)
  assert.ok(Math.abs(volume - 200 * 200) < 1, `volume ${volume}`)
  // Measured at about 1.5 s. The bound is loose on purpose: it is there to catch the trim going
  // quadratic again (every fragment against every cutter), which takes minutes, not a slow machine.
  assert.ok(elapsed < 20_000, `took ${elapsed} ms`)
})

test('a dense pile of curved shapes forms closed parts in every material', () => {
  // Enough crossing arcs to leave corners a few hundred-thousandths of a millimetre apart, which is
  // what used to leave cracks. Deterministic, so a failure is reproducible.
  let seed = 5
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (let drawing = 0; drawing < 3; drawing += 1) {
    const colors = ['#ff0000', '#00ff00', '#0000ff', '#ffffff']
    const circles = Array.from({ length: 400 }, (_, index) =>
      `<circle cx="${(random() * 200).toFixed(2)}" cy="${(random() * 200).toFixed(2)}" r="${(4 + random() * 16).toFixed(2)}" fill="${colors[index % 4]}"/>`)
    const parsed = parseSvgShapes(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">${circles.join('')}</svg>`)
    const resolved = regions.resolveSvgColorRegions(parsed.colorLoops, 100)
    const { parts, leftOut } = regions.buildSvgColorParts(resolved, (color) => colors.indexOf(color) + 1, 2)
    assert.equal(leftOut, 0, `drawing ${drawing}`)
    assert.equal(parts.length, 4)
    for (const part of parts) {
      assert.ok(Math.abs(signedVolume(part.soup) - part.area * 2) < part.area * 2e-3, `material ${part.filamentId} lost or gained material`)
    }
  }
})
