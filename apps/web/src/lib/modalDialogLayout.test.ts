/**
 * Every dialog title must clear the close button.
 *
 * `modalDialogCloseClearanceStyles` pads the title that directly follows `ModalClose`, so a dialog
 * is covered only when its markup has that shape: the close button, then a `Typography` or
 * `DialogTitle`. A title placed before the close button, or inside a form or body box, silently
 * escaped the rule and ran under the button in German. A header laid out as a row, or a title that
 * stays inside a live region, reserves the same room with `MODAL_CLOSE_CLEARANCE` (on the element
 * after the close button, or on its first child). The few dialogs with no title, or with a header
 * that lays out its own buttons, are listed below with the reason. The rule needs the close button
 * and the title to be direct children of the dialog, which this source scan assumes rather than
 * checks.
 *
 * The scan reads the source tree, which the test-result cache cannot see.
 * @validate-cache-never
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { readSourceTree } from '../test-utils/sourceTree'

/** Elements the theme rule pads, or that reserve the close button's room themselves. */
const COVERED_TITLES = new Set(['Typography', 'DialogTitle', 'DialogFileTitle'])

/**
 * Dialogs whose close button is followed by something other than a title, by file and element,
 * with the reason it cannot run under the button.
 */
const OTHER_SHAPES: Record<string, string> = {
  'components/LazyDialogFallback.tsx LoadingBody': 'a loading placeholder with no title',
  'components/PrinterJobMediaStrip.tsx Box': 'the camera viewer header reserves its own room (pr: 4)',
  'private/cloud/MarketingHomePage.tsx ScreenshotViewer': 'the screenshot viewer header reserves its own room (pr: 4)'
}

/**
 * The element that follows each `<ModalClose />`, skipping JSX comments and the `{condition && (`
 * or `{condition ? (` that may wrap it.
 */
function elementsAfterClose(source: string): Array<{ line: number; element: string; head: string }> {
  const found: Array<{ line: number; element: string; head: string }> = []
  const close = /<ModalClose\b[^>]*\/>/g
  for (const match of source.matchAll(close)) {
    let rest = source.slice(match.index + match[0].length)
    // Skip what can sit between the close button and the next element.
    const filler = /^(?:\s+|\}|\)|\{\/\*[\s\S]*?\*\/\}|\{[^{}<]*?(?:&&|\?)\s*\(?)/
    for (let step = 0; step < 20; step += 1) {
      const skipped = filler.exec(rest)
      if (!skipped || skipped[0].length === 0) break
      rest = rest.slice(skipped[0].length)
    }
    const element = /^<([A-Za-z.]+)/.exec(rest)?.[1] ?? '(none)'
    // The element's opening tag and the tag after it, so a row or a live region whose first child
    // reserves the room is seen too.
    const openingEnd = rest.indexOf('>')
    const head = rest.slice(0, rest.indexOf('>', openingEnd + 1) + 1)
    found.push({ line: source.slice(0, match.index).split('\n').length, element, head })
  }
  return found
}

test('every dialog title follows the close button, so the theme rule keeps it clear', async () => {
  const problems: string[] = []
  const usedShapes = new Set<string>()
  const scannedFiles = new Set<string>()
  for (const file of await readSourceTree()) {
    // Forward slashes on every platform, as the shapes above are written.
    const relativePath = file.relativePath.split(path.sep).join('/')
    scannedFiles.add(relativePath)
    if (!relativePath.endsWith('.tsx') || /\.test(kit)?\.tsx$/.test(relativePath)) continue
    const closeCount = [...file.source.matchAll(/<ModalClose\b/g)].length
    const scanned = elementsAfterClose(file.source)
    if (scanned.length !== closeCount) {
      problems.push(`${relativePath}: ${closeCount - scanned.length} <ModalClose> this check cannot read; write it self-closing with no '>' in its props`)
    }
    for (const { line, element, head } of scanned) {
      if (COVERED_TITLES.has(element)) continue
      if (head.includes('MODAL_CLOSE_CLEARANCE')) continue
      const shape = `${relativePath} ${element}`
      if (OTHER_SHAPES[shape]) {
        usedShapes.add(shape)
        continue
      }
      problems.push(`${relativePath}:${line}: <ModalClose /> is followed by <${element}>`)
    }
  }
  assert.deepEqual(
    problems,
    [],
    'put the title directly after <ModalClose /> (a form dialog makes the dialog itself the form), or give a header row MODAL_CLOSE_CLEARANCE end padding'
  )
  // A listed shape is stale only when its file is here and no longer has it. The public snapshot
  // leaves out the private files, so their entries are not checked there.
  const staleShapes = Object.keys(OTHER_SHAPES).filter((shape) => {
    const file = shape.slice(0, shape.indexOf(' '))
    return scannedFiles.has(file) && !usedShapes.has(shape)
  })
  assert.deepEqual(staleShapes, [], 'remove listed shapes that no longer exist')
})
