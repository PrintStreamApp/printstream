/**
 * Calibration contribution for a slice-dialog material row. It resolves every saved filament
 * calibration for the selected material, contributes the applicable values as ephemeral slice
 * settings, and labels the row so the automatic changes are visible before slicing.
 */
import { useEffect, useMemo, useState } from 'react'
import { Dropdown, IconButton, ListItem, ListItemDecorator, ListSubheader, Menu, MenuButton, MenuItem, Tooltip, Typography } from '@mui/joy'
import CheckRoundedIcon from '@mui/icons-material/CheckRounded'
import ScienceRoundedIcon from '@mui/icons-material/ScienceRounded'
import { useQuery } from '@tanstack/react-query'
import {
  resolveBestCalibrationValue,
  resolveTargetedCalibrationValue,
  calibrationMatchesPrinter,
  printerNozzleFlowSchema,
  PRESSURE_ADVANCE_MODE_SETTING,
  type CalibrationFilamentIdentity,
  type CalibrationResult
} from '@printstream/shared'
import { calibrationKeys, fetchCalibrationResults } from './api'
import { calibrationKindLabel } from './runPresentation'
import { tr, useTr } from '../../localization/i18n'
import { filamentColorDisplayName } from '../../lib/filamentColor'
import { formatNozzleFlow } from '../../lib/printersViewHelpers'

const SOURCE = 'calibration'

function finiteProjectFilamentId(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null
}

const APPLIED_SETTINGS: Partial<Record<CalibrationResult['kind'], (value: number) => Record<string, string>>> = {
  pressureAdvance: (value) => ({ enable_pressure_advance: '1', pressure_advance: String(value) }),
  flowRatio: (value) => ({ filament_flow_ratio: String(value) }),
  temperature: (value) => ({ nozzle_temperature: String(value), nozzle_temperature_initial_layer: String(value) }),
  maxVolumetricSpeed: (value) => ({ filament_max_volumetric_speed: String(value) }),
  retraction: (value) => ({ filament_retraction_length: String(value) })
}

const LABELS: Record<CalibrationResult['kind'], (value: number) => string> = {
  pressureAdvance: (value) => value.toFixed(4),
  flowRatio: (value) => value.toFixed(3),
  temperature: (value) => `${Math.round(value)} C`,
  maxVolumetricSpeed: (value) => `${value.toFixed(1)} mm3/s`,
  vfa: (value) => tr('calibration.chip.vfa', { value: Math.round(value) }),
  retraction: (value) => tr('calibration.chip.retraction', { value: value.toFixed(1) })
}

/**
 * A result's value as its menu row shows it. A pressure advance value also names its mode,
 * "0.0200 (Linear)", through a catalog template so each language writes its own brackets.
 */
function resultValueLabel(result: CalibrationResult): string {
  const value = LABELS[result.kind](result.value)
  if (result.kind !== 'pressureAdvance') return value
  const mode = result.pressureAdvanceMode === 'linear' ? tr('calibration.chip.mode-linear') : tr('calibration.chip.mode-native')
  return tr('calibration.chip.value-with-mode', { value, mode })
}

/** Render and apply saved calibrations matching one selected slice material. */
export function CalibratedFlowChip(props: Record<string, unknown>) {
  const { tr } = useTr()
  // This is an operation-local choice, never a change to the saved calibration.
  const [disabledKinds, setDisabledKinds] = useState<CalibrationResult['kind'][]>([])
  const [selectedIds, setSelectedIds] = useState<Partial<Record<CalibrationResult['kind'], string>>>({})
  const projectFilamentId = finiteProjectFilamentId(props.projectFilamentId)
  const printerModel = typeof props.printerModel === 'string' ? props.printerModel : null
  const printerId = typeof props.printerId === 'string' ? props.printerId : null
  const nozzleDiameter = typeof props.nozzleDiameter === 'string' ? props.nozzleDiameter : null
  // Null when it is not known which nozzle prints this material: a value for one flow type then waits.
  const nozzleFlow = printerNozzleFlowSchema.safeParse(props.nozzleFlow).data ?? null
  const filament = props.filament && typeof props.filament === 'object'
    ? props.filament as CalibrationFilamentIdentity
    : null
  const onSettingsChange = typeof props.onSettingsChange === 'function'
    ? props.onSettingsChange as (
      projectFilamentId: number,
      source: string,
      overrides: Record<string, string | string[]> | null
    ) => void
    : null
  const explicitSettings = props.explicitSettings && typeof props.explicitSettings === 'object'
    ? props.explicitSettings as Record<string, string | string[]>
    : {}
  const ready = projectFilamentId != null && Boolean(printerModel && nozzleDiameter && filament)
  const resultsQuery = useQuery({
    queryKey: calibrationKeys.results,
    queryFn: ({ signal }) => fetchCalibrationResults(signal),
    enabled: ready,
    staleTime: 30_000
  })
  const results = useMemo(() => {
    if (!ready || !filament) return []
    const targetResults = resultsQuery.data ?? []
    return (['pressureAdvance', 'flowRatio', 'temperature', 'maxVolumetricSpeed', 'vfa', 'retraction'] as const)
      .map((kind) => resolveTargetedCalibrationValue<CalibrationResult>(
        targetResults.filter((candidate) => candidate.kind === kind),
        filament,
        { printerId, printerModel: printerModel!, nozzleDiameter: nozzleDiameter!, nozzleFlow }
      ))
      .filter((result): result is CalibrationResult => result != null && APPLIED_SETTINGS[result.kind] != null)
  }, [filament, nozzleDiameter, nozzleFlow, printerId, printerModel, ready, resultsQuery.data])

  const candidates = (resultsQuery.data ?? []).filter((candidate) =>
    filament && printerModel && nozzleDiameter && calibrationMatchesPrinter(candidate, { printerId, printerModel, nozzleDiameter, nozzleFlow })
    && resolveBestCalibrationValue([candidate], filament) != null)
  // Saved for one flow type while it is not known which one prints: never applied, and said so, or a
  // calibration the user made would be missing from the slice without a word.
  const hasWithheldResults = nozzleFlow === null && (resultsQuery.data ?? []).some((candidate) =>
    filament && printerModel && nozzleDiameter && candidate.nozzleFlow != null && APPLIED_SETTINGS[candidate.kind] != null
    && calibrationMatchesPrinter({ ...candidate, nozzleFlow: null }, { printerId, printerModel, nozzleDiameter })
    && resolveBestCalibrationValue([candidate], filament) != null)
  const selectedResults = results.map((recommended) =>
    candidates.find((candidate) => candidate.kind === recommended.kind && candidate.id === selectedIds[recommended.kind]) ?? recommended)

  // Depend on the effective settings, not recreated slot-context objects, so a parent
  // render cannot repeatedly remove and reapply the contribution.
  const overridesJson = JSON.stringify(Object.assign({}, ...selectedResults
      .filter((result) => !disabledKinds.includes(result.kind))
      .map((result) => ({
        ...APPLIED_SETTINGS[result.kind]?.(result.value),
        ...(result.kind === 'pressureAdvance' ? { [PRESSURE_ADVANCE_MODE_SETTING]: result.pressureAdvanceMode ?? 'native' } : {})
      }))))
  useEffect(() => {
    if (projectFilamentId == null || !onSettingsChange) return
    const overrides = JSON.parse(overridesJson) as Record<string, string>
    onSettingsChange(projectFilamentId, SOURCE, Object.keys(overrides).length > 0 ? overrides : null)
    return () => onSettingsChange(projectFilamentId, SOURCE, null)
  }, [onSettingsChange, projectFilamentId, overridesJson])

  if (candidates.length === 0 && !hasWithheldResults) return null
  const enabledCount = results.filter((result) => !disabledKinds.includes(result.kind)).length
  const useSavedCalibration = enabledCount > 0
  const appliedKeys = results.flatMap((result) => Object.keys(APPLIED_SETTINGS[result.kind]?.(result.value) ?? {}))
  const explicitlyOverridden = appliedKeys.some((key) => Object.prototype.hasOwnProperty.call(explicitSettings, key))
  {
    return (
      <Dropdown>
        <Tooltip title={candidates.length === 0
          ? tr('calibration.chip.not-used')
          : explicitlyOverridden
          ? tr('calibration.chip.tooltip-overridden', { enabled: enabledCount, count: results.length })
          : tr('calibration.chip.tooltip', { enabled: enabledCount, count: results.length })}>
          <MenuButton
            slots={{ root: IconButton }}
            slotProps={{ root: { size: 'sm', variant: useSavedCalibration ? 'soft' : 'plain', color: useSavedCalibration ? 'success' : hasWithheldResults ? 'warning' : 'neutral' } }}
            aria-label={candidates.length === 0 ? tr('calibration.chip.not-used') : tr('calibration.chip.button-label', { material: String(projectFilamentId), enabled: enabledCount, total: results.length })}
          >
            <ScienceRoundedIcon fontSize="small" />
          </MenuButton>
        </Tooltip>
        <Menu size="sm" aria-label={tr('calibration.chip.menu-label')} sx={{
          maxHeight: 'min(420px, 70dvh)',
          maxWidth: 'min(400px, 90vw)',
          overflowY: 'auto',
          // Match directory dropdowns: portalled menus must sit above their parent modal.
          zIndex: (theme) => theme.zIndex.tooltip
        }}>
          {hasWithheldResults && (
            <ListItem sx={{ flexDirection: 'column', alignItems: 'flex-start', whiteSpace: 'normal' }}>
              <Typography level="title-sm">{tr('calibration.chip.not-used')}</Typography>
              <Typography level="body-xs" textColor="text.tertiary">{tr('calibration.chip.flow-unsure')}</Typography>
            </ListItem>
          )}
          {[...new Set(candidates.map((result) => result.kind))].map((kind) => {
            const supported = APPLIED_SETTINGS[kind] != null
            const selected = selectedResults.find((result) => result.kind === kind)
            return <div key={kind} role="group" aria-label={calibrationKindLabel(kind)}>
              <ListSubheader>{calibrationKindLabel(kind)}</ListSubheader>
              {!supported ? <MenuItem disabled>{tr('calibration.chip.reference-speed')}</MenuItem> : null}
              <MenuItem
                role="menuitemradio"
                aria-checked={!supported || disabledKinds.includes(kind)}
                disabled={!supported}
                onClick={() => setDisabledKinds((current) => [...new Set([...current, kind])])}
              >
                <ListItemDecorator>
                  {!supported || disabledKinds.includes(kind) ? <CheckRoundedIcon fontSize="small" /> : null}
                </ListItemDecorator>
                {tr('calibration.chip.do-not-override')}
              </MenuItem>
              {candidates.filter((result) => result.kind === kind).map((result) => (
                <MenuItem key={result.id} disabled={!supported} role="menuitemradio" aria-checked={supported && !disabledKinds.includes(kind) && selected?.id === result.id} onClick={() => {
                  setSelectedIds((current) => ({ ...current, [kind]: result.id }))
                  setDisabledKinds((current) => current.filter((value) => value !== kind))
                }}>
                  <ListItemDecorator>{supported && !disabledKinds.includes(kind) && selected?.id === result.id ? <CheckRoundedIcon fontSize="small" /> : null}</ListItemDecorator>
                  {resultValueLabel(result)} · {result.scope === 'spool' ? tr('calibration.chip.this-spool') : [result.brand, result.filamentType, result.materialSubtype, filamentColorDisplayName(result.colorName)].filter(Boolean).join(' · ')}
                  {result.nozzleFlow ? ` · ${formatNozzleFlow(result.nozzleFlow)}` : null}
                  {' · '}{result.printerTarget?.scope === 'printers' ? tr('calibration.chip.printer-specific') : result.printerTarget?.models.join(', ') ?? result.printerModel}
                </MenuItem>
              ))}
            </div>
          })}
        </Menu>
      </Dropdown>
    )
  }
}
