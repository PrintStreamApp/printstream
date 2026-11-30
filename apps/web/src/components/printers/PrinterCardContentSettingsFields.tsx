import { Box, Checkbox, ListDivider, Stack, Typography } from '@mui/joy'
import type { PrinterCardContentSettings } from '@printstream/shared'
import { useTr } from '../../localization/i18n'

/**
 * The shared "Card content" toggle list: one switch per printer-card status
 * block, used by both the saved-view editor (PrinterViewsModal) and the
 * single-printer view editor (PrinterCardContentSettingsModal). Keeping the row
 * definitions in one place means a new toggle (or a copy tweak) lands in every
 * surface at once.
 *
 * The full-width snapshot and the camera thumbnail are independent: a card can
 * show both at once (the full-width view above, the thumbnail tile in the status
 * row), so each toggle stands alone.
 */

export function PrinterCardSettingsRow({
  title,
  description,
  checked,
  onChange
}: {
  title: string
  description: string
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <Stack
      direction="row"
      spacing={1.5}
      alignItems="flex-start"
      onClick={() => onChange(!checked)}
      sx={{ px: 1.5, py: 1.25, cursor: 'pointer' }}
    >
      <Checkbox
        checked={checked}
        onClick={(event) => event.stopPropagation()}
        onChange={(event) => onChange(event.target.checked)}
        sx={{ mt: 0.25 }}
      />
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography level="title-sm">{title}</Typography>
        <Typography level="body-sm" textColor="text.tertiary">{description}</Typography>
      </Box>
    </Stack>
  )
}

export function PrinterCardContentSettingsFields({
  value,
  onChange
}: {
  value: PrinterCardContentSettings
  onChange: (key: keyof PrinterCardContentSettings, checked: boolean) => void
}) {
  const { tr } = useTr()
  return (
    <Stack divider={<ListDivider inset="gutter" />}>
      <PrinterCardSettingsRow
        title={tr('printer.card-settings.full-width-snapshot-title')}
        description={tr('printer.card-settings.full-width-snapshot-description')}
        checked={value.fullWidthSnapshot}
        onChange={(checked) => onChange('fullWidthSnapshot', checked)}
      />
      <PrinterCardSettingsRow
        title={tr('printer.card-settings.model-thumbnail-title')}
        description={tr('printer.card-settings.model-thumbnail-description')}
        checked={value.modelThumbnail}
        onChange={(checked) => onChange('modelThumbnail', checked)}
      />
      <PrinterCardSettingsRow
        title={tr('printer.card-settings.camera-thumbnail-title')}
        description={tr('printer.card-settings.camera-thumbnail-description')}
        checked={value.cameraThumbnail}
        onChange={(checked) => onChange('cameraThumbnail', checked)}
      />
      <PrinterCardSettingsRow
        title={tr('printer.card-settings.print-status-title')}
        description={tr('printer.card-settings.print-status-description')}
        checked={value.printStatus}
        onChange={(checked) => onChange('printStatus', checked)}
      />
      <PrinterCardSettingsRow
        title={tr('printer.card-settings.hms-errors-title')}
        description={tr('printer.card-settings.hms-errors-description')}
        checked={value.hmsErrors}
        onChange={(checked) => onChange('hmsErrors', checked)}
      />
      <PrinterCardSettingsRow
        title={tr('printer.card-settings.nozzle-temperatures-title')}
        description={tr('printer.card-settings.nozzle-temperatures-description')}
        checked={value.nozzleTemperatures}
        onChange={(checked) => onChange('nozzleTemperatures', checked)}
      />
      <PrinterCardSettingsRow
        title={tr('printer.card-settings.bed-temperature-title')}
        description={tr('printer.card-settings.bed-temperature-description')}
        checked={value.bedTemperature}
        onChange={(checked) => onChange('bedTemperature', checked)}
      />
      <PrinterCardSettingsRow
        title={tr('printer.card-settings.chamber-temperature-title')}
        description={tr('printer.card-settings.chamber-temperature-description')}
        checked={value.chamberTemperature}
        onChange={(checked) => onChange('chamberTemperature', checked)}
      />
      <PrinterCardSettingsRow
        title={tr('printer.card-settings.print-speed-title')}
        description={tr('printer.card-settings.print-speed-description')}
        checked={value.printSpeed}
        onChange={(checked) => onChange('printSpeed', checked)}
      />
      <PrinterCardSettingsRow
        title={tr('printer.card-settings.door-state-title')}
        description={tr('printer.card-settings.door-state-description')}
        checked={value.doorState}
        onChange={(checked) => onChange('doorState', checked)}
      />
      <PrinterCardSettingsRow
        title={tr('printer.card-settings.duct-state-title')}
        description={tr('printer.card-settings.duct-state-description')}
        checked={value.ductState}
        onChange={(checked) => onChange('ductState', checked)}
      />
      <PrinterCardSettingsRow
        title={tr('printer.card-settings.ams-cards-title')}
        description={tr('printer.card-settings.ams-cards-description')}
        checked={value.amsCards}
        onChange={(checked) => onChange('amsCards', checked)}
      />
      <PrinterCardSettingsRow
        title={tr('printer.card-settings.footer-controls-title')}
        description={tr('printer.card-settings.footer-controls-description')}
        checked={value.footerControls}
        onChange={(checked) => onChange('footerControls', checked)}
      />
    </Stack>
  )
}
