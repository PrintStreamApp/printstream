/**
 * AMS-level dialogs extracted from `pages/PrintersView.tsx`: the AMS settings modal and the AMS
 * drying modal. Both are controlled modals that emit printer commands to their caller.
 *
 * The settings modal's rows live in `AmsSettingsRows.tsx`, moved there once the sheet held three
 * different row shapes (a toggle, a choice, and a one-shot action) that must still line up as one
 * list.
 */
import { useState } from 'react'
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  DialogActions,
  FormControl,
  FormHelperText,
  FormLabel,
  Input,
  ListDivider,
  ModalClose,
  ModalDialog,
  Option,
  Select,
  Sheet,
  Stack,
  Typography
} from '@mui/joy'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import {
  AMS_DRYING_FILAMENT_TYPES,
  amsDryingTemperatureRange,
  assessAmsDryingRisk,
  clampDryingTemperature,
  defaultAmsDryingProfile,
  dryingCoolingTemperature,
  recommendedAmsDryingDurationHours,
  recommendedAmsDryingTemperature,
  formatAmsDryingRiskLabel,
  type AmsUnit,
  type PrinterCommand,
  type PrinterStatus
} from '@printstream/shared'
import { AmsOrderResetRow, AmsSettingsRow } from './AmsSettingsRows'
import { ScrollableDialogBody, ScrollableModalDialog } from '../ScrollableDialog'
import { DialogSection } from '../DialogSection'
import { BackAwareModal as Modal } from '../BackAwareModal'
import { amsUnitLetter } from '../../lib/printerTrayMapping'
import { formatAmsDryingPhaseDescription, formatAmsDryingPhaseLabel } from '../../lib/amsDrying'
import { formatRemaining } from '../../lib/printersViewHelpers'
import { useTr } from '../../localization/i18n'

export function AmsSettingsModal({
  printerName,
  settings,
  canReorderAmsUnits,
  submitting,
  onClose,
  onUpdateUserSettings,
  onUpdateFilamentBackup,
  onResetAmsOrder
}: {
  printerName: string
  settings: PrinterStatus['amsSettings']
  /** From `supportsAmsSettingsReorder`: A2L only, so the row is absent everywhere else. */
  canReorderAmsUnits: boolean
  submitting: boolean
  onClose: () => void
  onUpdateUserSettings: (command: Extract<PrinterCommand, { type: 'setAmsUserSettings' }>) => void
  onUpdateFilamentBackup: (enabled: boolean) => void
  onResetAmsOrder: () => void
}) {
  const { tr } = useTr()
  const userSettingsReady =
    settings.detectOnInsert != null &&
    settings.detectOnPowerup != null &&
    settings.remainEnabled != null

  return (
    <Modal open onClose={() => { if (!submitting) onClose() }}>
      <ScrollableModalDialog sx={{ width: { xs: '100%', sm: 640 } }}>
        <ModalClose disabled={submitting} />
        <Typography level="h4">{tr('ams.settings.title')}</Typography>
        <Typography level="body-sm" textColor="text.tertiary">
          {printerName}
        </Typography>
        <ScrollableDialogBody sx={{ mt: 1.5, p: 0 }}>
          <Stack spacing={1.5}>
            <Sheet variant="outlined" sx={{ borderRadius: 'md', overflow: 'hidden' }}>
              <Stack divider={<ListDivider inset="gutter" />}>
                {/* Hardware actions go first, where BambuStudio puts them: they describe the
                    hardware that everything below is a setting for. AMS type switching remains
                    hidden until status exposes the filament-in-extruder safety prerequisite. */}
                {canReorderAmsUnits && (
                  <AmsOrderResetRow disabled={submitting} onReset={onResetAmsOrder} />
                )}
                <AmsSettingsRow
                  title={tr('ams.settings.read-on-insert')}
                  description={tr('ams.settings.read-on-insert-description')}
                  value={settings.detectOnInsert}
                  disabled={!userSettingsReady || submitting}
                  onToggle={(nextValue) => {
                    if (!userSettingsReady) return
                    onUpdateUserSettings({
                      type: 'setAmsUserSettings',
                      trayReadOption: nextValue,
                      startupReadOption: settings.detectOnPowerup ?? false,
                      calibrateRemainFlag: settings.remainEnabled ?? false
                    })
                  }}
                />
                <AmsSettingsRow
                  title={tr('ams.settings.read-on-startup')}
                  description={tr('ams.settings.read-on-startup-description')}
                  value={settings.detectOnPowerup}
                  disabled={!userSettingsReady || submitting}
                  onToggle={(nextValue) => {
                    if (!userSettingsReady) return
                    onUpdateUserSettings({
                      type: 'setAmsUserSettings',
                      trayReadOption: settings.detectOnInsert ?? false,
                      startupReadOption: nextValue,
                      calibrateRemainFlag: settings.remainEnabled ?? false
                    })
                  }}
                />
                <AmsSettingsRow
                  title={tr('ams.settings.update-remain')}
                  description={tr('ams.settings.update-remain-description')}
                  value={settings.remainEnabled}
                  disabled={!userSettingsReady || submitting}
                  onToggle={(nextValue) => {
                    if (!userSettingsReady) return
                    onUpdateUserSettings({
                      type: 'setAmsUserSettings',
                      trayReadOption: settings.detectOnInsert ?? false,
                      startupReadOption: settings.detectOnPowerup ?? false,
                      calibrateRemainFlag: nextValue
                    })
                  }}
                />
                <AmsSettingsRow
                  title={tr('ams.settings.filament-backup')}
                  description={tr('ams.settings.filament-backup-description')}
                  value={settings.autoRefill}
                  unsupported={settings.supportFilamentBackup === false}
                  disabled={settings.autoRefill == null || submitting || settings.supportFilamentBackup === false}
                  onToggle={(nextValue) => onUpdateFilamentBackup(nextValue)}
                />
              </Stack>
            </Sheet>
          </Stack>
        </ScrollableDialogBody>
        <Stack direction="row" justifyContent="flex-end" spacing={1} sx={{ pt: 1 }}>
          <Button variant="plain" color="neutral" onClick={onClose} disabled={submitting}>{tr('common.close')}</Button>
        </Stack>
      </ScrollableModalDialog>
    </Modal>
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
  onStop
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
}) {
  const { tr, trText } = useTr()
  const defaultProfile = defaultAmsDryingProfile(unit, { printing })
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
  const canStart =
    filamentType !== '' &&
    Number.isFinite(parsedTemperature) &&
    parsedTemperature >= temperatureRange.min &&
    parsedTemperature <= temperatureRange.max &&
    Number.isFinite(parsedDurationHours) &&
    parsedDurationHours >= 1 &&
    parsedDurationHours <= 24

  const handleFilamentTypeChange = (_event: unknown, nextValue: string | null) => {
    if (!nextValue) return
    setFilamentType(nextValue)
    setTemperature(String(clampDryingTemperature(
      recommendedAmsDryingTemperature(nextValue, { printing }),
      temperatureRange
    )))
    setDurationHours(String(recommendedAmsDryingDurationHours(nextValue, unit.type)))
  }

  return (
    <Modal open onClose={() => { if (!submitting) onClose() }}>
      <ModalDialog sx={{ width: { xs: '96vw', sm: 460 } }}>
        <ModalClose disabled={submitting} />
        <Typography level="h4">{tr('ams.drying.dialog-title', { unit: amsUnitLetter(unit.unitId) })}</Typography>
        <Typography level="body-sm" textColor="text.tertiary">{printerName}</Typography>
        <Stack spacing={2} sx={{ mt: 1.5 }}>
          <DialogSection title={tr('ams.drying.section-status')}>
            <Stack spacing={1}>
              <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap' }}>
                {unit.temperature != null && <Chip size="sm" variant="soft">{`${Math.round(unit.temperature)} °C`}</Chip>}
                {unit.humidityPercent != null && <Chip size="sm" variant="soft">{tr('ams.drying.humidity-rh', { percent: Math.round(unit.humidityPercent) })}</Chip>}
                <Chip size="sm" variant="soft" color={unit.dryingActive ? 'warning' : 'neutral'}>
                  {dryingPhaseLabel}
                </Chip>
                {unit.dryTimeRemainingMinutes != null && unit.dryTimeRemainingMinutes > 0 && (
                  <Chip size="sm" variant="soft">{tr('ams.drying.time-left', { time: formatRemaining(unit.dryTimeRemainingMinutes) })}</Chip>
                )}
              </Stack>
              <Typography level="body-sm">{dryingPhaseDescription}</Typography>
            </Stack>
          </DialogSection>

          {unit.dryingActive ? (
            <DialogSection title={tr('ams.drying.section-cycle')}>
              <Stack spacing={1}>
                <Typography level="body-sm">
                  {dryingCycleSummary}
                </Typography>
                <Typography level="body-xs" textColor="text.tertiary">
                  {tr('ams.drying.stop-only-hint')}
                </Typography>
              </Stack>
            </DialogSection>
          ) : (
            <DialogSection
              title={tr('ams.drying.section-settings')}
              description={tr('ams.drying.cooling-derived')}
            >
              <Stack spacing={1.25}>
                <FormControl>
                  <FormLabel>{tr('ams.drying.material-type')}</FormLabel>
                  <Select value={filamentType} onChange={handleFilamentTypeChange}>
                    {AMS_DRYING_FILAMENT_TYPES.map((type) => (
                      <Option key={type} value={type}>{type}</Option>
                    ))}
                  </Select>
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
                    <FormHelperText>{tr('ams.drying.temperature-range-hint', { min: temperatureRange.min, max: temperatureRange.max })}</FormHelperText>
                  </FormControl>
                  <FormControl>
                    <FormLabel>{tr('ams.drying.duration')}</FormLabel>
                    <Input
                      type="number"
                      value={durationHours}
                      onChange={(event) => setDurationHours(event.target.value)}
                      endDecorator="h"
                      slotProps={{ input: { min: 1, max: 24 } }}
                    />
                  </FormControl>
                </Box>
                <Checkbox
                  label={tr('ams.drying.rotate-trays')}
                  checked={rotateTray}
                  onChange={(event) => setRotateTray(event.target.checked)}
                />
                {dryingRisks.length > 0 && (
                  <Alert color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
                    <Stack spacing={0.5} sx={{ minWidth: 0 }}>
                      <Typography level="title-sm">{tr('ams.drying.too-hot-title')}</Typography>
                      {dryingRisks.map((risk) => (
                        <Typography key={risk.slot} level="body-sm">
                          {trText(formatAmsDryingRiskLabel(unit.unitId, risk))}
                        </Typography>
                      ))}
                      <Typography level="body-sm">
                        {tr('ams.drying.too-hot-advice')}
                        {dryingRisks.some((risk) => risk.filamentType == null) ? ` ${tr('ams.drying.unidentified-treated-as-pla')}` : ''}
                      </Typography>
                    </Stack>
                  </Alert>
                )}
              </Stack>
            </DialogSection>
          )}
        </Stack>
        <DialogActions>
          <Button variant="plain" color="neutral" onClick={onClose} disabled={submitting}>{tr('common.close')}</Button>
          {unit.dryingActive ? (
            <Button color="danger" variant="soft" loading={submitting} onClick={() => onStop(unit.unitId)}>
              {tr('ams.drying.stop')}
            </Button>
          ) : (
            <Button
              loading={submitting}
              disabled={!canStart}
              onClick={() => onStart({
                type: 'startAmsDrying',
                amsId: unit.unitId,
                filamentType,
                temperature: Math.round(parsedTemperature),
                durationHours: Math.round(parsedDurationHours),
                rotateTray,
                coolingTemp: dryingCoolingTemperature(filamentType),
                closePowerConflict: false,
                acknowledgeRisks: dryingRisks.length > 0
              })}
            >
              {tr('ams.drying.start')}
            </Button>
          )}
        </DialogActions>
      </ModalDialog>
    </Modal>
  )
}
