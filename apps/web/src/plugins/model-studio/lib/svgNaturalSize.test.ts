import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { installJsdomGlobals } from '../../../test-utils/jsdom'
import { svgMillimetresPerUnit } from './svgNaturalSize'

const dom = installJsdomGlobals()
Object.assign(globalThis, { DOMParser: dom.window.DOMParser })
after(() => dom.window.close())

const PIXEL = 25.4 / 96

test('an SVG is as large as it says, read at 96 units to the inch as BambuStudio reads it', () => {
  const cases: Array<[attributes: string, millimetresPerUnit: number]> = [
    ['', PIXEL],
    ['viewBox="0 0 100 100"', PIXEL],
    ['width="200" height="200"', PIXEL],
    ['width="200" height="100" viewBox="0 0 100 50"', 2 * PIXEL],
    ['width="80mm" height="40mm" viewBox="0 0 160 80"', 0.5],
    ['width="1in" height="1in" viewBox="0,0,10,10"', 2.54],
    ['width="3cm" viewBox="0 0 30 10"', 1],
    // Two scales that disagree: the drawing is fitted whole, or made to fill the page.
    ['width="10mm" height="40mm" viewBox="0 0 10 10"', 1],
    ['width="10mm" height="40mm" viewBox="0 0 10 10" preserveAspectRatio="xMidYMid slice"', 4],
    // A size that depends on where the file is shown says nothing about millimetres.
    ['width="100%" height="100%" viewBox="0 0 100 100"', PIXEL],
    ['width="10em" height="10em" viewBox="0 0 100 100"', PIXEL]
  ]
  for (const [attributes, expected] of cases) {
    const found = svgMillimetresPerUnit(`<svg xmlns="http://www.w3.org/2000/svg" ${attributes}/>`)
    assert.ok(Math.abs(found - expected) < 1e-9, `${attributes}: ${found}`)
  }
})
