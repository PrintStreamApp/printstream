/** The "requested, waiting" label of a load or unload goes away by itself, whatever a printer leaves behind. */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { PrinterStatus } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()

const { act, cleanup, renderHook } = await import('@testing-library/react')
const { usePendingFilamentActionLabel } = await import('./printerActionHelpers')

afterEach(() => cleanup())
after(() => dom.window.close())

function idleStatus(second: number, currentStepLabel: string | null = null): PrinterStatus {
  return {
    stage: 'finished',
    observedAt: `2026-12-25T00:00:0${second}.000Z`,
    filamentChange: { currentStepIndex: null, currentStepLabel, steps: ['Heat the nozzle', 'Cut filament'] }
  } as unknown as PrinterStatus
}

test('the label ends with the change although the printer still lists its steps', () => {
  const { result, rerender } = renderHook(({ status }) => usePendingFilamentActionLabel(status), { initialProps: { status: idleStatus(0) } })
  act(() => result.current[1]('Load'))
  assert.equal(result.current[0], 'Load')

  rerender({ status: idleStatus(1, 'Heat the nozzle') })
  assert.equal(result.current[0], 'Load')

  rerender({ status: idleStatus(2) })
  assert.equal(result.current[0], null)
})
