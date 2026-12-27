/**
 * Keeps the colour import dialog's palette in step with its settings without holding up the page.
 *
 * The palette is worked out in a worker. While a newer one is on its way the previous one stays
 * shown, so a slider does not blank the dialog; closing the dialog, or changing a setting again,
 * abandons the work in progress.
 */
import { useEffect, useState } from 'react'
import { requestSourceColorPalette } from './lib/sourceColorPaletteClient'
import type { SourceColorModel, SourceColorPalette, SourceColorPaletteSettings } from './lib/sourceColorPalette'

export interface SourceColorPaletteState {
  /** The latest palette, or null before the first one arrives. */
  palette: SourceColorPalette | null
  /** Whether a palette for the current settings is still being worked out. */
  isWorking: boolean
  /** Whether the last attempt failed; the dialog then offers the model without its colours. */
  hasFailed: boolean
}

export function useSourceColorPalette(model: SourceColorModel, settings: SourceColorPaletteSettings): SourceColorPaletteState {
  const { count, gammaCorrect, smoothLevel } = settings
  const [state, setState] = useState<SourceColorPaletteState>({ palette: null, isWorking: true, hasFailed: false })

  useEffect(() => {
    const controller = new AbortController()
    setState((current) => ({ ...current, isWorking: true, hasFailed: false }))
    const run = async () => {
      try {
        const palette = await requestSourceColorPalette(model, { count, gammaCorrect, smoothLevel }, controller.signal)
        if (!controller.signal.aborted) setState({ palette, isWorking: false, hasFailed: false })
      } catch (error) {
        if (controller.signal.aborted) return
        console.warn('[model-studio] the colour palette could not be worked out', error)
        setState((current) => ({ ...current, isWorking: false, hasFailed: true }))
      }
    }
    void run()
    return () => controller.abort()
  }, [model, count, gammaCorrect, smoothLevel])

  return state
}
