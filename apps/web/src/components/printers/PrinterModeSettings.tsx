/**
 * Multi-state printer settings whose wire values cannot be represented by the
 * boolean `setPrintOption` rows. Visibility comes only from live printer state;
 * unsupported controls are omitted rather than guessed from the selected model.
 */
import { FormControl, FormLabel, Option, Select, Sheet, Stack, Typography } from '@mui/joy'
import type { PrinterStatus } from '@printstream/shared'
import type { ReactNode } from 'react'
import type { PrinterSettingsDialogCommand } from '../../lib/printerViewTypes'
import { useTr } from '../../localization/i18n'

interface PrinterModeSettingsProps {
  settings: PrinterStatus['printOptions']
  submitting: boolean
  onSubmit: (command: PrinterSettingsDialogCommand) => void
}

/** Render the capability-backed mode and camera-resolution controls. */
export function PrinterModeSettings({ settings, submitting, onSubmit }: PrinterModeSettingsProps) {
  const { tr } = useTr()
  const hasProtectionModes = settings.purifyAirAtPrintEnd?.supported === true
    || settings.openDoorDetection?.supported === true
    || settings.smartNozzleBlobDetection?.supported === true

  return (
    <>
      {hasProtectionModes && (
        <Stack spacing={1}>
          <Typography level="title-sm">{tr('printer.mode.protection-modes')}</Typography>
          <Stack spacing={1}>
            {settings.purifyAirAtPrintEnd?.supported === true && (
              <ModeSetting label={tr('printer.mode.purify-air')} description={tr('printer.mode.purify-air-description')}>
                <Select
                  value={settings.purifyAirAtPrintEnd.current}
                  placeholder={tr('printer.mode.choose')}
                  disabled={submitting}
                  onChange={(_event, mode) => mode && onSubmit({ type: 'setPurifyAirAtPrintEnd', mode })}
                >
                  <Option value="off">{tr('printer.mode.off')}</Option>
                  <Option value="internal">{tr('printer.mode.purify-internal')}</Option>
                  <Option value="exhaust">{tr('printer.mode.purify-exhaust')}</Option>
                </Select>
              </ModeSetting>
            )}
            {settings.openDoorDetection?.supported === true && (
              <ModeSetting label={tr('printer.mode.open-door')} description={tr('printer.mode.open-door-description')}>
                <Select
                  value={settings.openDoorDetection.current}
                  placeholder={tr('printer.mode.choose')}
                  disabled={submitting}
                  onChange={(_event, mode) => mode && onSubmit({ type: 'setOpenDoorDetection', mode })}
                >
                  <Option value="off">{tr('printer.mode.off')}</Option>
                  <Option value="notify">{tr('printer.mode.open-door-notify')}</Option>
                  <Option value="pause">{tr('printer.mode.open-door-pause')}</Option>
                  {/* Offered only where the printer reports it. A printer already set to it from
                      its own screen still needs the option, or the Select shows nothing. */}
                  {(settings.openDoorDetection.slowDownSupported === true || settings.openDoorDetection.current === 'slow') && (
                    <Option value="slow" disabled={settings.openDoorDetection.slowDownSupported !== true}>
                      {tr('printer.mode.open-door-slow')}
                    </Option>
                  )}
                </Select>
              </ModeSetting>
            )}
            {settings.smartNozzleBlobDetection?.supported === true && (
              <ModeSetting label={tr('printer.mode.blob-detection')} description={tr('printer.mode.blob-detection-description')}>
                <Select
                  value={settings.smartNozzleBlobDetection.current}
                  placeholder={tr('printer.mode.choose')}
                  disabled={submitting}
                  onChange={(_event, mode) => mode && onSubmit({ type: 'setSmartNozzleBlobDetection', mode })}
                >
                  <Option value="auto">{tr('printer.mode.auto')}</Option>
                  <Option value="on">{tr('printer.mode.on')}</Option>
                  <Option value="off">{tr('printer.mode.off')}</Option>
                </Select>
              </ModeSetting>
            )}
          </Stack>
        </Stack>
      )}

      {settings.cameraResolution?.supported === true && (
        <Stack spacing={1}>
          <Typography level="title-sm">{tr('printer.mode.camera-quality')}</Typography>
          <ModeSetting label={tr('printer.mode.resolution')} description={tr('printer.mode.resolution-description')}>
            <Select
              value={settings.cameraResolution.current}
              placeholder={tr('printer.mode.choose')}
              disabled={submitting}
              onChange={(_event, resolution) => resolution && onSubmit({ type: 'setCameraResolution', resolution })}
            >
              {settings.cameraResolution.available.map((resolution) => (
                <Option key={resolution} value={resolution}>{resolution}</Option>
              ))}
            </Select>
          </ModeSetting>
        </Stack>
      )}
    </>
  )
}

function ModeSetting({
  label,
  description,
  children
}: {
  label: string
  description: string
  children: ReactNode
}) {
  return (
    <Sheet variant="soft" sx={{ p: 1.25, borderRadius: 'md' }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} alignItems={{ sm: 'flex-start' }}>
        <Stack spacing={0.5} sx={{ flex: 1, minWidth: 0 }}>
          <Typography level="body-sm">{label}</Typography>
          <Typography level="body-xs" textColor="text.tertiary">{description}</Typography>
        </Stack>
        <FormControl size="sm" sx={{ minWidth: { xs: '100%', sm: 190 } }}>
          <FormLabel sx={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
            {label}
          </FormLabel>
          {children}
        </FormControl>
      </Stack>
    </Sheet>
  )
}
