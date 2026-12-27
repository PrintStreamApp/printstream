/** The bulleted "setting: value" list a prompt shows when it offers to change several settings. */
import { Stack, Typography } from '@mui/joy'
import { processSettingsCatalog, type ProcessConfigValue } from '@printstream/shared'
import { formatSettingValueForDisplay } from './settingValueDisplay'

/**
 * @param formatValue names a value the catalogue cannot, such as a material slot; return null to
 *   leave a setting to the catalogue
 */
export function SettingChangeList({ changes, formatValue }: {
  changes: Readonly<Record<string, ProcessConfigValue>>
  formatValue?: (key: string, value: string) => string | null
}) {
  return (
    <Stack component="ul" spacing={0.25} sx={{ pl: 2.5, my: 0 }}>
      {Object.entries(changes).map(([key, value]) => {
        const option = processSettingsCatalog.options[key]
        // A per-extruder value is shown through its first element, as the dialog's own field does.
        const scalar = Array.isArray(value) ? value[0] ?? '' : value
        return (
          <Typography key={key} component="li" level="body-sm">
            {option?.label ?? key}:{' '}
            <Typography fontWeight="lg">{formatValue?.(key, scalar) ?? formatSettingValueForDisplay(option, scalar)}</Typography>
          </Typography>
        )
      })}
    </Stack>
  )
}
