import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import type { TransformGizmoMode } from './editorGeometry'
import type { ScaleCoordinates } from './lib/editorObjectPose'

const dom = installJsdomGlobals()
const React = (await import('react')).default
// Node's test transpiler uses classic JSX; Vite supplies the runtime in the app.
Object.assign(globalThis, { React })
const { CssVarsProvider } = await import('@mui/joy/styles')
const { act, cleanup, fireEvent, render, screen } = await import('@testing-library/react')
const { LiveTransformPanel, TransformPanel } = await import('./TransformPanel')

afterEach(cleanup)
after(() => dom.window.close())

const transform = {
  position: { x: 12.345, y: 0, z: 0 }, rotationDeg: { x: 0, y: 0, z: 0 },
  scalePct: { x: 100, y: 100, z: 100 }, sizeMm: { x: 40, y: 30, z: 20 }
}

function panel(mode: TransformGizmoMode, coordinates: ScaleCoordinates | null = 'world') {
  const edits: unknown[][] = []
  const record = (name: string) => (...args: unknown[]) => { edits.push([name, ...args]) }
  const escaped: string[] = []
  const runs: symbol[] = []
  render(
    <CssVarsProvider>
      <div onKeyDown={(event) => escaped.push(event.key)}>
        <TransformPanel
          transform={transform} mode={mode} uniformScale onToggleUniformScale={record('lock')}
          scaleCoordinates={coordinates} onScaleCoordinates={record('coordinates')}
          onPosition={record('position')} onRotation={record('rotation')} onScale={record('scale')} onSize={record('size')}
          onResetScale={record('reset')} applyInRun={(run, edit) => { runs.push(run); edit() }}
        />
        <button>elsewhere</button>
      </div>
    </CssVarsProvider>
  )
  return { edits, escaped, runs }
}
const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement

test('a number applies on Enter or when the field is left, once, and not while it is typed', () => {
  const { edits } = panel('translate')
  const x = field('Position (mm) X')
  assert.equal(x.value, '12.35')
  x.focus()
  for (const typed of ['1', '12', '120']) fireEvent.change(x, { target: { value: typed } })
  assert.deepEqual(edits, [])
  fireEvent.keyDown(x, { key: 'Enter' })
  x.blur()
  assert.deepEqual(edits, [['position', 'x', 120]])

  // A press elsewhere applies it before that press is handled, while the same model is selected.
  const y = field('Position (mm) Y')
  fireEvent.change(y, { target: { value: '7' } })
  fireEvent.pointerDown(screen.getByText('elsewhere'))
  assert.deepEqual(edits.at(-1), ['position', 'y', 7])
})

/** One press of a field's arrow, as Chromium and WebKit, or Firefox, report it. */
const stepTo = (input: HTMLInputElement, value: string, inputType = '') => fireEvent.input(input, { target: { value }, inputType })

test('an arrow step applies at once, and the steps made before the field is left are one run', () => {
  const { edits, runs } = panel('scale')
  const x = field('Size (mm) X')
  x.focus()
  fireEvent.input(x, { target: { value: '4' }, inputType: 'insertText' })
  assert.deepEqual(edits, [])
  stepTo(x, '41')
  stepTo(x, '42', 'insertReplacementText')
  assert.deepEqual(edits, [['size', 'x', 41], ['size', 'x', 42]])
  act(() => x.blur())
  assert.equal(edits.length, 2, 'leaving the field applies nothing twice')
  x.focus()
  stepTo(x, '41')
  assert.equal(runs[0], runs[1])
  assert.notEqual(runs[1], runs[2])
})

test('Escape puts the field back, changes nothing and goes no further', () => {
  const { edits, escaped } = panel('rotate')
  const z = field('Rotation (°) Z')
  z.focus()
  fireEvent.change(z, { target: { value: '45' } })
  fireEvent.keyDown(z, { key: 'Escape' })
  assert.equal(z.value, '0')
  fireEvent.change(z, { target: { value: '' } })
  z.blur()
  assert.deepEqual([edits, escaped], [[], []])
})

test('Scale shows the size and offers the axes for one whole object only', () => {
  const { edits } = panel('scale')
  assert.equal(field('Size (mm) X').value, '40')
  fireEvent.click(screen.getByRole('button', { name: 'Object' }))
  fireEvent.change(field('Size (mm) Y'), { target: { value: '60' } })
  fireEvent.keyDown(field('Size (mm) Y'), { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: 'Reset scale' }))
  assert.deepEqual(edits, [['coordinates', 'object'], ['size', 'y', 60], ['reset']])
  cleanup()
  panel('scale', null)
  assert.equal(screen.queryByRole('button', { name: 'Object' }), null)
})

test('a panel opened after a drag shows where the model was dragged to, until another is selected', () => {
  const show = (initial: typeof transform, latestRef: Parameters<typeof LiveTransformPanel>[0]['latestRef']) => (
    <CssVarsProvider>
      <LiveTransformPanel
        initial={initial} setterRef={{ current: null }} latestRef={latestRef} mode="translate"
        uniformScale onToggleUniformScale={() => {}} scaleCoordinates={null} onScaleCoordinates={() => {}}
        onPosition={() => {}} onRotation={() => {}} onScale={() => {}} onSize={() => {}} onResetScale={() => {}}
        applyInRun={(_run, edit) => edit()}
      />
    </CssVarsProvider>
  )
  const shownX = () => (screen.getByLabelText(/X$/) as HTMLInputElement).value
  const latestRef = { current: { seed: transform, value: { ...transform, position: { x: 99, y: 0, z: 0 } } } }
  const view = render(show(transform, latestRef))
  assert.equal(shownX(), '99')

  view.rerender(show({ ...transform, position: { x: 7, y: 0, z: 0 } }, latestRef))
  assert.equal(shownX(), '7')
})
