/**
 * Slicing settings control for BambuStudio's developer-mode (`develop`-tier)
 * slicer options in the process-settings editor.
 *
 * Follows the general-settings shape (theme, layout): a workspace-wide shared
 * default persisted through `/api/settings` (`GeneralSettings.slicerDeveloperMode`)
 * plus a per-device override kept in browser localStorage. The editor
 * (`ProcessSettingsDialog`) reads the effective value via
 * `useEffectiveSlicerDeveloperMode`.
 *
 * Self-contained: it reads/writes the same `['general-settings']` React Query
 * cache App.tsx owns (so a save here keeps the app-wide consumers in sync) and
 * derives edit permission from the cached auth bootstrap. Rendered from
 * `EditorSettingsDialog`, which is NOT gated on `canManageSettings`: the card
 * carries that gate itself: the shared default is read-only without the
 * capability, while the per-device override is a personal preference anyone
 * using the editor may set. The public editor omits it (no workspace to read a
 * shared default from).
 */
import { Alert, Option, Select } from '@mui/joy'
import { useSlicerDeveloperModeOverride } from '../../lib/slicerDeveloperMode'
import { DeviceOverrideNotice, GeneralSettingCard, GeneralSettingSelectRow } from './GeneralSettingControls'
import { useGeneralSettingsEditor } from './useGeneralSettingsEditor'
import { useTr } from '../../localization/i18n'

type SharedValue = 'on' | 'off'
type DeviceValue = 'follow-default' | 'on' | 'off'

export function SlicerDeveloperModeCard() {
  const { tr } = useTr()
  const { canManageSettings, settings, save: updateGeneralSettings, saveError } = useGeneralSettingsEditor()
  const sharedEnabled = settings?.slicerDeveloperMode ?? false
  const [deviceOverride, setDeviceOverride] = useSlicerDeveloperModeOverride()

  const sharedSelectValue: SharedValue = sharedEnabled ? 'on' : 'off'
  const deviceSelectValue: DeviceValue = deviceOverride == null ? 'follow-default' : deviceOverride ? 'on' : 'off'

  return (
    <GeneralSettingCard
      title={tr('settings.developer.title')}
      description={tr('settings.developer.description')}
      resetDisabled={deviceOverride == null && !(canManageSettings && sharedEnabled)}
      onReset={() => {
        if (canManageSettings) updateGeneralSettings.mutate({ slicerDeveloperMode: false })
        setDeviceOverride(null)
      }}
    >
      <GeneralSettingSelectRow label={tr('settings.general.default-setting')}>
        <Select<SharedValue>
          value={sharedSelectValue}
          disabled={!canManageSettings || updateGeneralSettings.isPending}
          onChange={(_event, value) => {
            if (!value) return
            updateGeneralSettings.mutate({ slicerDeveloperMode: value === 'on' })
          }}
        >
          <Option value="off">{tr('settings.editor.hidden')}</Option>
          <Option value="on">{tr('settings.editor.shown')}</Option>
        </Select>
      </GeneralSettingSelectRow>

      <GeneralSettingSelectRow label={tr('settings.general.this-device')}>
        <Select<DeviceValue>
          value={deviceSelectValue}
          onChange={(_event, value) => {
            if (!value) return
            if (value === 'follow-default') {
              setDeviceOverride(null)
              return
            }
            setDeviceOverride(value === 'on')
          }}
        >
          <Option value="follow-default">{tr('settings.general.follow-default')}</Option>
          <Option value="off">{tr('settings.editor.hidden-device')}</Option>
          <Option value="on">{tr('settings.editor.shown-device')}</Option>
        </Select>
      </GeneralSettingSelectRow>

      {deviceOverride != null && (
        <DeviceOverrideNotice
          message={tr('settings.developer.override')}
          onClear={() => setDeviceOverride(null)}
        />
      )}

      {saveError && <Alert color="danger">{saveError}</Alert>}
    </GeneralSettingCard>
  )
}
