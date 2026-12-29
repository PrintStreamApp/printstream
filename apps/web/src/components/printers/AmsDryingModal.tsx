/**
 * The drying dialog of one AMS: what the unit is doing, and the settings to start a cycle or the
 * button to stop one. A controlled modal that emits printer commands to its caller. The rules live in
 * `@printstream/shared`'s `ams-drying.ts`; what this warns about is advice, except the heater's own
 * limits, because the printer has the last word.
 */
import { useState, type ReactNode } from 'react'
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  DialogActions,
  FormControl,
  FormLabel,
  Input,
  ModalClose,
  Option,
  Select,
  Stack,
  Typography
} from '@mui/joy'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import {
  AMS_DRYING_FILAMENT_TYPES,
  AMS_DRYING_MAX_HOURS,
  amsDryingRefusalReasons,
  amsDryingRefusalText,
  amsDryingTarget,
  amsDryingTemperatureRange,
  amsSlotBadge,
  amsUnitRotatesSpoolsWhileDrying,
  assessAmsDryingRisk,
  canAmsFullyDry,
  clampDryingTemperature,
  defaultAmsDryingProfile,
  dryingCoolingTemperature,
  formatAmsDryingRiskLabel,
  isAmsDryingAreaInPrintUse,
  maxAmsDryingTemperatureWhilePrinting,
  recommendedAmsDryingDurationHours,
  recommendedAmsDryingTemperature,
  type AmsUnit,
  type PrinterCommand
} from '@printstream/shared'
import { FieldHelperText, HelperText } from '../HelperText'
import { ScrollableDialogBody, ScrollableModalDialog } from '../ScrollableDialog'
import { DialogSection } from '../DialogSection'
import { BackAwareModal as Modal } from '../BackAwareModal'
import { amsUnitDryingTitle } from '../../lib/printerTrayMapping'
import { amsDryingStateColor, formatAmsDryingPhaseDescription, formatAmsDryingPhaseLabel } from '../../lib/amsDrying'
import { formatRemaining } from '../../lib/printersViewHelpers'
import { formatList, useTr } from '../../localization/i18n'

/** One thing to know before starting, with a title, its details and possibly something to press. */
function DryingWarning({ title, action, children }: { title?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Alert color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
      <Stack spacing={0.5} sx={{ minWidth: 0 }}>
        {title && <Typography level="title-sm">{title}</Typography>}
        {children}
        {action && <Box sx={{ pt: 0.5 }}>{action}</Box>}
      </Stack>
    </Alert>
  )
}

/**
 * The running drying cycle's summary: its profile, with the temperature and duration when the
 * printer reports them. One catalog sentence per combination, never fragments joined in code.
 */
function describeDryingCycle(
  tr: (key: string, params?: Record<string, string | number>) => string,
  profile: string,
  temperature: number | null | undefined,
  durationHours: number | null | undefined
): string {
  const hasTemperature = temperature != null
  const hasDuration = durationHours != null
  if (hasTemperature && hasDuration) {
    return tr('ams.drying.cycle-at-for', { profile, temperature: Math.round(temperature), hours: durationHours })
  }
  if (hasTemperature) return tr('ams.drying.cycle-at', { profile, temperature: Math.round(temperature) })
  if (hasDuration) return tr('ams.drying.cycle-for', { profile, hours: durationHours })
  return profile
}

export function AmsDryingModal({
  printerName,
  unit,
  printing,
  submitting,
  onClose,
  onStart,
  onStop,
  onUnload
}: {
  printerName: string
  unit: AmsUnit
  /**
   * Whether a print is running. Bambu recommends a lower drying temperature while one is, for
   * eight materials; the suggestion follows it, and the user can still override.
   */
  printing: boolean
  submitting: boolean
  onClose: () => void
  onStart: (command: Extract<PrinterCommand, { type: 'startAmsDrying' }>) => void
  onStop: (amsId: number) => void
  /** Unloads the filament that blocks the unit's outlet. Leave out when nothing there can be unloaded. */
  onUnload?: () => void
}) {
  const { tr, trText } = useTr()
  // Another AMS may feed the print, and then this one can be dried as if the printer were idle.
  const feedsPrint = isAmsDryingAreaInPrintUse(unit, printing)
  const defaultProfile = defaultAmsDryingProfile(unit, { printing: feedsPrint })
  const [filamentType, setFilamentType] = useState(defaultProfile.filamentType)
  const [temperature, setTemperature] = useState(String(defaultProfile.temperature))
  const [durationHours, setDurationHours] = useState(String(defaultProfile.durationHours))
  const [rotateTray, setRotateTray] = useState(defaultProfile.rotateTray)
  const parsedTemperature = Number(temperature)
  const parsedDurationHours = Number(durationHours)
  const dryingPhaseLabel = formatAmsDryingPhaseLabel(unit)
  const dryingPhaseDescription = formatAmsDryingPhaseDescription(unit)
  const temperatureRange = amsDryingTemperatureRange(unit.type)
  // Live: recomputes as tray state updates, so unloading a flagged spool
  // clears the warning without reopening the dialog. Risks are advisory:
  // starting anyway sends `acknowledgeRisks` so the API lets it through.
  const dryingRisks = assessAmsDryingRisk(unit, parsedTemperature)
  // The running cycle as one sentence per case, so a translation can order the parts its own way.
  const dryingProfile = unit.dryFilament
    ? tr('ams.drying.cycle-profile', { filament: unit.dryFilament })
    : tr('ams.drying.cycle-current-profile')
  const dryingCycleSummary = describeDryingCycle(tr, dryingProfile, unit.dryTemperature, unit.dryDurationHours)
  // A unit that dries by zone or module heats only some slots, and reports that chamber apart from
  // its own climate; the dialog is about the chamber, the printer card keeps showing the unit.
  const dryingSlots = amsDryingTarget(unit)?.slots ?? null
  const reading = unit.dryingChamber ?? unit
  const canRotateSpools = amsUnitRotatesSpoolsWhileDrying(unit.type)
  // Shown, never enforced: the printer has the last word, and a stale reason must not lock the form.
  const refusalReasons = amsDryingRefusalReasons(unit)
  const isOutletBlocked = refusalReasons.includes('filamentAtOutlet')
  const maxWhilePrinting = maxAmsDryingTemperatureWhilePrinting(unit)
  const mayAffectPrint = feedsPrint && parsedTemperature > maxWhilePrinting
  // "Ready for a new cycle" would contradict the refusal below it.
  const describesPhase = unit.dryingActive || refusalReasons.length === 0
  const canStart =
    filamentType !== '' &&
    Number.isFinite(parsedTemperature) &&
    parsedTemperature >= temperatureRange.min &&
    parsedTemperature <= temperatureRange.max &&
    Number.isFinite(parsedDurationHours) &&
    parsedDurationHours >= 1 &&
    parsedDurationHours <= AMS_DRYING_MAX_HOURS

  const handleFilamentTypeChange = (_event: unknown, nextValue: string | null) => {
    if (!nextValue) return
    setFilamentType(nextValue)
    setTemperature(String(clampDryingTemperature(
      recommendedAmsDryingTemperature(nextValue, { printing: feedsPrint, unitType: unit.type }),
      temperatureRange
    )))
    setDurationHours(String(recommendedAmsDryingDurationHours(nextValue, unit.type)))
  }

  return (
    <Modal open onClose={() => { if (!submitting) onClose() }}>
      <ScrollableModalDialog sx={{ width: { xs: '100%', sm: 460 } }}>
        <ModalClose disabled={submitting} />
        <Typography level="h4">{amsUnitDryingTitle(unit.unitId)}</Typography>
        <Typography level="body-sm" textColor="text.tertiary">{printerName}</Typography>
        <ScrollableDialogBody sx={{ mt: 1.5, p: 0 }}>
          <Stack spacing={2}>
            <DialogSection title={tr('ams.drying.section-status')}>
              <Stack spacing={1}>
                <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap' }}>
                  {reading.temperature != null && <Chip size="sm" variant="soft">{`${Math.round(reading.temperature)} °C`}</Chip>}
                  {reading.humidityPercent != null && <Chip size="sm" variant="soft">{tr('ams.drying.humidity-rh', { percent: Math.round(reading.humidityPercent) })}</Chip>}
                  <Chip size="sm" variant="soft" color={amsDryingStateColor(unit)}>
                    {dryingPhaseLabel}
                  </Chip>
                  {unit.dryTimeRemainingMinutes != null && unit.dryTimeRemainingMinutes > 0 && (
                    <Chip size="sm" variant="soft">{tr('ams.drying.time-left', { time: formatRemaining(unit.dryTimeRemainingMinutes) })}</Chip>
                  )}
                  {unit.dryingModule?.powerConnected != null && (
                    <Chip size="sm" variant="soft" color={unit.dryingModule.powerConnected ? 'neutral' : 'warning'}>
                      {unit.dryingModule.powerConnected ? tr('ams.drying.power-connected') : tr('ams.drying.power-not-connected')}
                    </Chip>
                  )}
                </Stack>
                {describesPhase && <Typography level="body-sm">{dryingPhaseDescription}</Typography>}
                {dryingSlots && (
                  <Typography level="body-sm">
                    {tr('ams.drying.slots-only', { slots: formatList(dryingSlots.map((slot) => amsSlotBadge(unit.unitId, slot))) })}
                  </Typography>
                )}
              </Stack>
            </DialogSection>

            {!unit.dryingActive && refusalReasons.length > 0 && (
              <DryingWarning
                title={tr('ams.drying.blocked-title')}
                action={isOutletBlocked && onUnload && (
                  <Button size="sm" color="warning" disabled={submitting} onClick={onUnload}>{tr('printer.actions.unload-filament')}</Button>
                )}
              >
                {refusalReasons.map((reason) => (
                  <Typography key={reason} level="body-sm">{trText(amsDryingRefusalText(reason))}</Typography>
                ))}
              </DryingWarning>
            )}

            {unit.dryingActive ? (
              <DialogSection title={tr('ams.drying.section-cycle')}>
                <Stack spacing={1}>
                  <Typography level="body-sm">
                    {dryingCycleSummary}
                  </Typography>
                  <HelperText>
                    {tr('ams.drying.stop-only-hint')}
                  </HelperText>
                </Stack>
              </DialogSection>
            ) : (
              <DialogSection
                title={tr('ams.drying.section-settings')}
                description={canRotateSpools ? tr('ams.drying.pull-out-advice-rotate') : tr('ams.drying.pull-out-advice')}
              >
                <Stack spacing={1.25}>
                  <FormControl>
                    <FormLabel>{tr('ams.drying.material-type')}</FormLabel>
                    <Select value={filamentType} onChange={handleFilamentTypeChange}>
                      {AMS_DRYING_FILAMENT_TYPES.map((type) => (
                        <Option key={type} value={type}>{type}</Option>
                      ))}
                    </Select>
                    {!canAmsFullyDry(filamentType, unit.type) && <FieldHelperText>{tr('ams.drying.not-fully-dried')}</FieldHelperText>}
                  </FormControl>
                  <Box
                    sx={{
                      display: 'grid',
                      gap: 1,
                      gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' },
                      '& > *': { minWidth: 0 }
                    }}
                  >
                    <FormControl>
                      <FormLabel>{tr('ams.drying.temperature')}</FormLabel>
                      <Input
                        type="number"
                        value={temperature}
                        onChange={(event) => setTemperature(event.target.value)}
                        endDecorator="°C"
                        slotProps={{ input: { min: temperatureRange.min, max: temperatureRange.max } }}
                      />
                      <FieldHelperText>{tr('ams.drying.temperature-range-hint', { min: temperatureRange.min, max: temperatureRange.max })}</FieldHelperText>
                    </FormControl>
                    <FormControl>
                      <FormLabel>{tr('ams.drying.duration')}</FormLabel>
                      <Input
                        type="number"
                        value={durationHours}
                        onChange={(event) => setDurationHours(event.target.value)}
                        endDecorator="h"
                        slotProps={{ input: { min: 1, max: AMS_DRYING_MAX_HOURS } }}
                      />
                      <FieldHelperText>{tr('ams.drying.duration-range-hint', { min: 1, max: AMS_DRYING_MAX_HOURS })}</FieldHelperText>
                    </FormControl>
                  </Box>
                  {canRotateSpools && (
                    <Checkbox
                      label={tr('ams.drying.rotate-trays')}
                      checked={rotateTray}
                      onChange={(event) => setRotateTray(event.target.checked)}
                    />
                  )}
                  {mayAffectPrint && (
                    <DryingWarning>
                      <Typography level="body-sm">{tr('ams.drying.feeds-print', { temperature: maxWhilePrinting })}</Typography>
                    </DryingWarning>
                  )}
                  {dryingRisks.length > 0 && (
                    <DryingWarning title={tr('ams.drying.too-hot-title', { temperature: parsedTemperature })}>
                      {dryingRisks.map((risk) => (
                        <Typography key={risk.slot} level="body-sm">{trText(formatAmsDryingRiskLabel(unit.unitId, risk))}</Typography>
                      ))}
                      <Typography level="body-sm">
                        {tr('ams.drying.too-hot-advice')}
                        {dryingRisks.some((risk) => risk.filamentType == null) ? ` ${tr('ams.drying.unidentified-treated-as-pla')}` : ''}
                      </Typography>
                    </DryingWarning>
                  )}
                </Stack>
              </DialogSection>
            )}
          </Stack>
        </ScrollableDialogBody>
        <DialogActions>
          <Button variant="plain" color="neutral" onClick={onClose} disabled={submitting}>{tr('common.close')}</Button>
          {unit.dryingActive && (
            <Button color="danger" variant="soft" loading={submitting} onClick={() => onStop(unit.unitId)}>
              {tr('ams.drying.stop')}
            </Button>
          )}
          {!unit.dryingActive && (
            <Button
              loading={submitting}
              disabled={!canStart}
              onClick={() => onStart({
                type: 'startAmsDrying',
                amsId: unit.unitId,
                filamentType,
                temperature: Math.round(parsedTemperature),
                durationHours: Math.round(parsedDurationHours),
                rotateTray: canRotateSpools && rotateTray,
                coolingTemp: dryingCoolingTemperature(filamentType, unit.type),
                closePowerConflict: false,
                acknowledgeRisks: dryingRisks.length > 0
              })}
            >
              {tr('ams.drying.start')}
            </Button>
          )}
        </DialogActions>
      </ScrollableModalDialog>
    </Modal>
  )
}
