/**
 * The Text tool's layout rules, tested on the real bundled font: where lines sit, what alignment
 * moves, and what turning a letter does to it and to the letter after it.
 */
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import opentype, { type Font, type Path } from 'opentype.js'
import { BUNDLED_UNITS_PER_EM } from './textFonts'
import {
  alignedArcStart, fontVerticalMetrics, layoutText, lineGapFontUnitsToMm, lineGapLimits,
  lineGapMmToFontUnits, missingCharacters, type LaidOutLine
} from './textLayout'

const FONT_DIR = path.resolve(import.meta.dirname, '../../../../public/fonts/text-tool')

async function loadFont(file = 'dejavu-sans.ttf'): Promise<Font> {
  const bytes = await readFile(path.join(FONT_DIR, file))
  return opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
}

const OPTIONS = { text: 'A', fontSize: 10, textGap: 0 }

/** Ink edges of a line after its alignment shift. */
function inkEdges(line: LaidOutLine): { left: number; right: number } {
  let left = Infinity
  let right = -Infinity
  for (const glyph of line.glyphs) {
    if (!glyph.ink) continue
    left = Math.min(left, line.shiftX + glyph.x + glyph.ink.minX)
    right = Math.max(right, line.shiftX + glyph.x + glyph.ink.maxX)
  }
  return { left, right }
}

/** Bounding box of a glyph outline's on-curve points, Y-up. */
function outlineBox(outline: Path): { minX: number; maxX: number; minY: number; maxY: number } {
  const box = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity }
  for (const command of outline.commands) {
    if (command.type === 'Z') continue
    box.minX = Math.min(box.minX, command.x ?? 0)
    box.maxX = Math.max(box.maxX, command.x ?? 0)
    box.minY = Math.min(box.minY, -(command.y ?? 0))
    box.maxY = Math.max(box.maxY, -(command.y ?? 0))
  }
  return box
}

test('every bundled face is drawn on the units per em the tool assumes before a font loads', async () => {
  const files = (await readdir(FONT_DIR)).filter((file) => file.endsWith('.ttf'))
  assert.ok(files.length > 0)
  for (const file of files) assert.equal((await loadFont(file)).unitsPerEm, BUNDLED_UNITS_PER_EM, file)
})

test('a character the font lacks is named and left out, never drawn as a box', async () => {
  const font = await loadFont()
  assert.deepEqual(missingCharacters(font, 'Sign 看板\tかばん 看'), ['看', '板', 'か', 'ば', 'ん'])
  assert.deepEqual(missingCharacters(font, 'Größe 5\u2009mm\r\n'), [], 'a space was reported as missing')

  const [mixed] = layoutText(font, { ...OPTIONS, text: 'A看A' }).lines
  const [plain] = layoutText(font, { ...OPTIONS, text: 'AA' }).lines
  assert.equal(mixed!.glyphs.length, 2)
  assert.equal(mixed!.length, plain!.length)
  assert.equal(layoutText(font, { ...OPTIONS, text: '看板' }).lines[0]!.glyphs.length, 0)
})

test('every bundled face writes the European languages', async () => {
  const samples = [
    'Zażółć gęślą jaźń ŁÓDŹ', 'Příliš žluťoučký kůň úpěl ďábelské ódy', 'Árvíztűrő tükörfúrógép', 'Șase ținte ăâî',
    'Pijamalı hasta yağız şoföre İI', 'Größe Œuvre Đorđe Ħamrun ŽŠČ', 'Ξεσκεπάζω την ψυχοφθόρα βδελυγμία Ώ Ϊ',
    'Съешь же ещё этих мягких французских булок', 'Їжак єдина ґанок Ў Љубав Џ Ѓ Ќ'
  ]
  for (const file of (await readdir(FONT_DIR)).filter((name) => name.endsWith('.ttf'))) {
    assert.deepEqual(missingCharacters(await loadFont(file), samples.join('')), [], file)
  }
})

test('each line break starts a line one line height below, and the line gap adds to it', async () => {
  const font = await loadFont()
  const metrics = fontVerticalMetrics(font, 10)
  // DejaVu Sans: ascent 1901, descent -483, no line gap of its own, on 2048 units.
  assert.ok(Math.abs(metrics.lineHeight - (2384 * 10) / 2048) < 1e-9)

  const plain = layoutText(font, { ...OPTIONS, text: 'Ab\nCd\nEf' })
  assert.equal(plain.lines.length, 3)
  assert.deepEqual(plain.lines.map((line) => line.glyphs.length), [2, 2, 2], 'a line break is not a glyph')
  assert.ok(Math.abs(plain.lineHeight - metrics.lineHeight) < 1e-9)
  // Middle alignment spreads the lines evenly about the anchor.
  assert.ok(Math.abs(plain.lines[0]!.offsetY - metrics.lineHeight) < 1e-9)
  assert.ok(Math.abs(plain.lines[1]!.offsetY) < 1e-9)
  assert.ok(Math.abs(plain.lines[2]!.offsetY + metrics.lineHeight) < 1e-9)

  const gapped = layoutText(font, { ...OPTIONS, text: 'Ab\nCd', lineGap: 2.5 })
  assert.ok(Math.abs(gapped.lines[0]!.offsetY - gapped.lines[1]!.offsetY - (metrics.lineHeight + 2.5)) < 1e-9)
  const tightened = layoutText(font, { ...OPTIONS, text: 'Ab\nCd', lineGap: -3 })
  assert.ok(Math.abs(tightened.lineHeight - (metrics.lineHeight - 3)) < 1e-9)
})

test('vertical alignment only decides which line sits on the anchor', async () => {
  const font = await loadFont()
  const text = 'A\nB\nC'
  const top = layoutText(font, { ...OPTIONS, text, verticalAlign: 'top' })
  const bottom = layoutText(font, { ...OPTIONS, text, verticalAlign: 'bottom' })
  assert.equal(top.lines[0]!.offsetY, 0, 'top hangs the lines from the first')
  assert.ok(Math.abs(bottom.lines[2]!.offsetY) < 1e-9, 'bottom stacks the lines on the last')
  assert.ok(Math.abs(bottom.lines[0]!.offsetY - 2 * bottom.lineHeight) < 1e-9)
  // One line is where it always was, whatever the alignment says.
  for (const verticalAlign of ['top', 'middle', 'bottom'] as const) {
    assert.equal(layoutText(font, { ...OPTIONS, verticalAlign }).lines[0]!.offsetY, 0)
  }
})

test('each line is aligned on its own against the anchor', async () => {
  const font = await loadFont()
  const text = 'Wide line\nI'

  const left = layoutText(font, { ...OPTIONS, text, horizontalAlign: 'left' }).lines.map(inkEdges)
  assert.ok(Math.abs(left[0]!.left) < 1e-9 && Math.abs(left[1]!.left) < 1e-9, 'left edges share the anchor')
  assert.ok(left[0]!.right > left[1]!.right + 10, 'the lines kept their own widths')

  const right = layoutText(font, { ...OPTIONS, text, horizontalAlign: 'right' }).lines.map(inkEdges)
  assert.ok(Math.abs(right[0]!.right) < 1e-9 && Math.abs(right[1]!.right) < 1e-9, 'right edges share the anchor')

  const centre = layoutText(font, { ...OPTIONS, text }).lines.map(inkEdges)
  for (const edges of centre) assert.ok(Math.abs(edges.left + edges.right) < 1e-9, 'a centred line straddles the anchor')

  // The shift between alignments is exactly the line's own ink width, per line.
  const widths = centre.map((edges) => edges.right - edges.left)
  assert.ok(Math.abs((left[1]!.left - right[1]!.left) - widths[1]!) < 1e-9)
  assert.ok(Math.abs((left[0]!.left - right[0]!.left) - widths[0]!) < 1e-9)
})

test('a surface line starts, straddles or ends at its anchor by the same alignment', () => {
  assert.equal(alignedArcStart(12, 'left'), 0)
  assert.equal(alignedArcStart(12, 'center'), -6)
  assert.equal(alignedArcStart(12, 'right'), -12)
})

test('a turned letter pivots on its own centre, keeps its left edge, and widens its advance', async () => {
  const font = await loadFont()
  const metrics = fontVerticalMetrics(font, 10)
  const upright = layoutText(font, { ...OPTIONS, text: 'II' }).lines[0]!.glyphs
  const turned = layoutText(font, { ...OPTIONS, text: 'II', charRotation: 90 }).lines[0]!.glyphs

  const before = outlineBox(upright[0]!.path!)
  const after = outlineBox(turned[0]!.path!)
  const width = before.maxX - before.minX
  const height = before.maxY - before.minY
  // A quarter turn swaps the outline's width and height.
  assert.ok(Math.abs((after.maxX - after.minX) - height) < 1e-6)
  assert.ok(Math.abs((after.maxY - after.minY) - width) < 1e-6)
  assert.ok(Math.abs(after.minX - before.minX) < 1e-6, 'the left edge moved')
  // The pivot is the middle of the font's ascent to descent, so that is where a turned I is centred,
  // NOT at the middle of the I's own height.
  const fontMiddle = (metrics.ascent + metrics.descent) / 2
  assert.ok(Math.abs((after.minY + after.maxY) / 2 - fontMiddle) < 1e-6)
  assert.ok(Math.abs((before.minY + before.maxY) / 2 - fontMiddle) > 0.1, 'the test letter must be off the font middle')

  // The advance grows by exactly the extra width, so the next letter keeps its distance.
  assert.ok(Math.abs((turned[0]!.advance - upright[0]!.advance) - (height - width)) < 1e-6)
  assert.ok(Math.abs((turned[1]!.x - upright[1]!.x) - (height - width)) < 1e-6)
  assert.deepEqual(turned[0]!.ink, { minX: before.minX, maxX: before.minX + height })
})

test('a letter turns counter-clockwise, a half turn keeps its advance, and a space keeps its width', async () => {
  const font = await loadFont()
  // An L turned a quarter counter-clockwise lies with its stem along the bottom and its foot
  // standing up at the RIGHT end. Clockwise would hang the foot down at the left.
  const turned = layoutText(font, { ...OPTIONS, text: 'L', charRotation: 90 }).lines[0]!.glyphs[0]!
  const box = outlineBox(turned.path!)
  const heightNear = (edge: number): number => {
    let min = Infinity
    let max = -Infinity
    for (const command of turned.path!.commands) {
      if (command.type === 'Z' || Math.abs((command.x ?? 0) - edge) > 0.3) continue
      min = Math.min(min, -(command.y ?? 0))
      max = Math.max(max, -(command.y ?? 0))
    }
    return max - min
  }
  assert.ok(heightNear(box.maxX) > heightNear(box.minX) + 1, 'the foot of the L is not standing at the right')

  const upright = layoutText(font, { ...OPTIONS, text: 'A A' }).lines[0]!
  const flipped = layoutText(font, { ...OPTIONS, text: 'A A', charRotation: 180 }).lines[0]!
  assert.ok(Math.abs(flipped.length - upright.length) < 1e-6, 'a half turn changes no width')
  const leaning = layoutText(font, { ...OPTIONS, text: 'A A', charRotation: 40 }).lines[0]!
  assert.equal(leaning.glyphs[1]!.path, null)
  assert.equal(leaning.glyphs[1]!.advance, upright.glyphs[1]!.advance, 'the space changed width')
  assert.ok(leaning.glyphs[0]!.advance > upright.glyphs[0]!.advance)
})

test('a carriage return is dropped and a tab is four spaces with no outline', async () => {
  const font = await loadFont()
  const crlf = layoutText(font, { ...OPTIONS, text: 'A\r\nB' })
  assert.deepEqual(crlf.lines.map((line) => line.glyphs.length), [1, 1])

  const space = layoutText(font, { ...OPTIONS, text: ' ' }).lines[0]!.glyphs[0]!
  const tab = layoutText(font, { ...OPTIONS, text: '\t', textGap: 1 }).lines[0]!.glyphs[0]!
  assert.equal(tab.path, null)
  assert.ok(Math.abs(tab.advance - 4 * space.advance) < 1e-9)
})

test('the line gap converts between mm and font units in both directions', async () => {
  const font = await loadFont()
  // Studio's own arithmetic: units = mm * unitsPerEm / size, rounded.
  assert.equal(lineGapMmToFontUnits(2, 10, 2048), 410)
  assert.equal(lineGapMmToFontUnits(-1.5, 12, 1000), -125)
  assert.ok(Math.abs(lineGapFontUnitsToMm(410, 10, 2048) - 2.001953125) < 1e-12)
  // Whatever integer a file holds comes back out as the same integer.
  for (const units of [-1843, -410, -1, 1, 7, 333, 410, 20000]) {
    for (const size of [1, 3.3, 10, 47.5]) {
      for (const unitsPerEm of [1000, 2048]) {
        assert.equal(lineGapMmToFontUnits(lineGapFontUnitsToMm(units, size, unitsPerEm), size, unitsPerEm), units)
      }
    }
  }
  assert.equal(lineGapMmToFontUnits(2, 0, 2048), 0, 'a zero size must not divide')

  const limits = lineGapLimits(font, 10)
  const lineHeight = fontVerticalMetrics(font, 10).lineHeight
  assert.ok(Math.abs(limits.min + 0.9 * lineHeight) < 1e-9)
  assert.ok(Math.abs(limits.max - 2 * lineHeight) < 1e-9)
  assert.equal(lineGapLimits(font, 2).max, 10, 'a small font still allows 10 mm')
})
