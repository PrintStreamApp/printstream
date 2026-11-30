/**
 * Shared presentation helpers for a calibration run, used by both the Calibration
 * view and the slice/print progress dialog so a run reads the same everywhere.
 */
import { isAutomaticPressureAdvance, type CalibrationRun, type CalibrationResult } from '@printstream/shared'
import { tr } from '../../localization/i18n'

/** Human title for a run, e.g. "Pressure advance tower" or "Flow ratio: coarse (pass 1)". */
export function runTitle(run: CalibrationRun): string {
  if (isAutomaticPressureAdvance(run.parameters)) return tr('calibration.run.automatic-pressure-advance')
  switch (run.parameters.kind) {
    case 'pressureAdvance': return tr('calibration.test.pressure-advance')
    case 'flowRatio': return run.parameters.pass === 1 ? tr('calibration.test.flow-pass-1') : tr('calibration.test.flow-pass-2')
    case 'temperature': return tr('calibration.test.temperature')
    case 'maxVolumetricSpeed': return tr('calibration.run.max-volumetric-speed-tower')
    case 'vfa': return tr('calibration.test.vfa')
    case 'retraction': return tr('calibration.test.retraction')
  }
}

/** Describe hardware targets without presenting the original measurement model as applicability. */
export function calibrationPrinterTargetLabel(result: CalibrationResult, printerNames: ReadonlyMap<string, string>): string {
  if (!result.printerTarget) return result.printerModel
  if (result.printerTarget.scope === 'models') return result.printerTarget.models.join(', ')
  return result.printerTarget.printerIds.map((id) => printerNames.get(id) ?? tr('calibration.run.unavailable-printer')).join(', ')
}

/** User-facing saved calibration kind label. */
export function calibrationKindLabel(kind: CalibrationRun['kind']): string {
  switch (kind) {
    case 'pressureAdvance': return tr('calibration.kind.pressure-advance')
    case 'flowRatio': return tr('calibration.kind.flow-ratio')
    case 'temperature': return tr('calibration.kind.temperature')
    case 'maxVolumetricSpeed': return tr('calibration.kind.max-volumetric-speed')
    case 'vfa': return tr('calibration.kind.vfa')
    case 'retraction': return tr('calibration.kind.retraction')
  }
}

/** Format a saved value with the unit owned by its calibration kind. */
export function calibrationValueLabel(kind: CalibrationRun['kind'], value: number): string {
  switch (kind) {
    case 'pressureAdvance': return `K ${value.toFixed(4)}`
    case 'flowRatio': return value.toFixed(3)
    case 'temperature': return `${Math.round(value)} °C`
    case 'maxVolumetricSpeed': return `${value.toFixed(1)} mm³/s`
    case 'vfa': return `${Math.round(value)} mm/s`
    case 'retraction': return `${value.toFixed(1)} mm`
  }
}
