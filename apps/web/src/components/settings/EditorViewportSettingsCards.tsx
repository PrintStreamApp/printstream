/**
 * Model studio viewport preferences: the modelled 3D build plate, and which side the
 * settings/objects panel sits on.
 *
 * Follows the general-settings shape used by theme, layout, and slicer developer mode: a
 * workspace-wide shared default persisted through `/api/settings`
 * (`GeneralSettings.editorShowBedModel` / `.editorSidebarSide`) plus a per-device override kept in
 * browser localStorage. They were device-only before, so a workspace could not set a house default
 * at all. The editor reads the effective values via `lib/editorViewportSettings.ts`.
 *
 * Self-contained like `SlicerDeveloperModeCard`: reads and writes the same `['general-settings']`
 * React Query cache App.tsx owns (so a save here keeps app-wide consumers in sync) and derives
 * edit permission from the cached auth bootstrap. Rendered in the editor settings dialog rather
 * than the Settings page, because that is where these are used, but the workspace tier is NOT
 * editor-only state, which is why they live in core settings components.
 */
import type { EditorSidebarSideSetting } from '@printstream/shared'
import { Alert, Checkbox, Input, Option, Select } from '@mui/joy'
import { MAX_ARRANGE_SPACING, parseArrangeSpacing, useArrangeSpacing, useArrangeTurnsModels } from '../../lib/arrangePreferences'
import { DEFAULT_VIEWPORT_POINTER_PREFERENCES, useViewportPointerPreferences, type RotationSpeed } from '../../lib/viewportPointerPreferences'
import { useShowBedModelOverride, useSidebarSideOverride, useViewportSettingsDeviceOnly } from '../../lib/editorViewportSettings'
import { DeviceOverrideNotice, GeneralSettingCard, GeneralSettingSelectRow } from './GeneralSettingControls'
import { useGeneralSettingsEditor } from './useGeneralSettingsEditor'
import { useTouchPointer } from '../useTouchPointer'
import { useTr } from '../../localization/i18n'

/** `follow-default` is the absence of a device override, not a third stored value. */
type DeviceChoice<T extends string> = 'follow-default' | T

export function BuildPlateSettingCard() {
  const { tr } = useTr()
  const { canManageSettings, settings, save, saveError } = useGeneralSettingsEditor()
  // With no workspace there is no shared tier to follow, so the card shows one plain setting rather
  // than a default plus an override of it: see `useViewportSettingsDeviceOnly`.
  const deviceOnly = useViewportSettingsDeviceOnly()
  const sharedEnabled = settings?.editorShowBedModel ?? true
  const [deviceOverride, setDeviceOverride] = useShowBedModelOverride()
  const deviceValue: DeviceChoice<'on' | 'off'> = deviceOverride == null ? 'follow-default' : deviceOverride ? 'on' : 'off'

  if (deviceOnly) {
    return (
      <GeneralSettingCard
        title={tr('settings.editor.build-plate')}
        description={tr('settings.editor.build-plate-description')}
        resetDisabled={deviceOverride == null}
        onReset={() => setDeviceOverride(null)}
      >
        <GeneralSettingSelectRow label={tr('settings.editor.build-plate-label')}>
          <Select<'on' | 'off'>
            value={deviceOverride ?? true ? 'on' : 'off'}
            onChange={(_event, value) => { if (value) setDeviceOverride(value === 'on') }}
          >
            <Option value="on">{tr('settings.editor.shown')}</Option>
            <Option value="off">{tr('settings.editor.hidden')}</Option>
          </Select>
        </GeneralSettingSelectRow>
      </GeneralSettingCard>
    )
  }

  return (
    <GeneralSettingCard
      title={tr('settings.editor.build-plate')}
      description={tr('settings.editor.build-plate-description')}
      // Reset means "back to the shipped default": the plate is on by default, so a shared value
      // of true is already reset.
      resetDisabled={deviceOverride == null && !(canManageSettings && !sharedEnabled)}
      onReset={() => {
        if (canManageSettings) save.mutate({ editorShowBedModel: true })
        setDeviceOverride(null)
      }}
    >
      <GeneralSettingSelectRow label={tr('settings.general.default-setting')}>
        <Select<'on' | 'off'>
          value={sharedEnabled ? 'on' : 'off'}
          disabled={!canManageSettings || save.isPending}
          onChange={(_event, value) => { if (value) save.mutate({ editorShowBedModel: value === 'on' }) }}
        >
          <Option value="on">{tr('settings.editor.shown')}</Option>
          <Option value="off">{tr('settings.editor.hidden')}</Option>
        </Select>
      </GeneralSettingSelectRow>

      <GeneralSettingSelectRow label={tr('settings.general.this-device')}>
        <Select<DeviceChoice<'on' | 'off'>>
          value={deviceValue}
          onChange={(_event, value) => {
            if (!value) return
            setDeviceOverride(value === 'follow-default' ? null : value === 'on')
          }}
        >
          <Option value="follow-default">{tr('settings.general.follow-default')}</Option>
          <Option value="on">{tr('settings.editor.shown-device')}</Option>
          <Option value="off">{tr('settings.editor.hidden-device')}</Option>
        </Select>
      </GeneralSettingSelectRow>

      {deviceOverride != null && (
        <DeviceOverrideNotice
          message={tr('settings.editor.build-plate-override')}
          onClear={() => setDeviceOverride(null)}
        />
      )}

      {saveError && <Alert color="danger">{saveError}</Alert>}
    </GeneralSettingCard>
  )
}

export function PanelPositionSettingCard() {
  const { tr } = useTr()
  const { canManageSettings, settings, save, saveError } = useGeneralSettingsEditor()
  const deviceOnly = useViewportSettingsDeviceOnly()
  const sharedSide = settings?.editorSidebarSide ?? 'right'
  const [deviceOverride, setDeviceOverride] = useSidebarSideOverride()

  if (deviceOnly) {
    // One tier, same reasoning as the build-plate card above.
    return (
      <GeneralSettingCard
        title={tr('settings.editor.panel-position')}
        description={tr('settings.editor.panel-position-device-only')}
        resetDisabled={deviceOverride == null}
        onReset={() => setDeviceOverride(null)}
      >
        <GeneralSettingSelectRow label={tr('settings.editor.panel-side')}>
          <Select<EditorSidebarSideSetting>
            value={deviceOverride ?? 'right'}
            onChange={(_event, value) => { if (value) setDeviceOverride(value) }}
          >
            <Option value="left">{tr('settings.editor.left')}</Option>
            <Option value="right">{tr('settings.editor.right')}</Option>
          </Select>
        </GeneralSettingSelectRow>
      </GeneralSettingCard>
    )
  }
  const deviceValue: DeviceChoice<EditorSidebarSideSetting> = deviceOverride ?? 'follow-default'

  return (
    <GeneralSettingCard
      title={tr('settings.editor.panel-position')}
      description={tr('settings.editor.panel-position-description')}
      resetDisabled={deviceOverride == null && !(canManageSettings && sharedSide !== 'right')}
      onReset={() => {
        if (canManageSettings) save.mutate({ editorSidebarSide: 'right' })
        setDeviceOverride(null)
      }}
    >
      <GeneralSettingSelectRow label={tr('settings.general.default-setting')}>
        <Select<EditorSidebarSideSetting>
          value={sharedSide}
          disabled={!canManageSettings || save.isPending}
          onChange={(_event, value) => { if (value) save.mutate({ editorSidebarSide: value }) }}
        >
          <Option value="left">{tr('settings.editor.left')}</Option>
          <Option value="right">{tr('settings.editor.right')}</Option>
        </Select>
      </GeneralSettingSelectRow>

      <GeneralSettingSelectRow label={tr('settings.general.this-device')}>
        <Select<DeviceChoice<EditorSidebarSideSetting>>
          value={deviceValue}
          onChange={(_event, value) => {
            if (!value) return
            setDeviceOverride(value === 'follow-default' ? null : value)
          }}
        >
          <Option value="follow-default">{tr('settings.general.follow-default')}</Option>
          <Option value="left">{tr('settings.editor.left-device')}</Option>
          <Option value="right">{tr('settings.editor.right-device')}</Option>
        </Select>
      </GeneralSettingSelectRow>

      {deviceOverride != null && (
        <DeviceOverrideNotice
          message={tr('settings.editor.panel-position-override')}
          onClear={() => setDeviceOverride(null)}
        />
      )}

      {saveError && <Alert color="danger">{saveError}</Alert>}
    </GeneralSettingCard>
  )
}

/** Auto-arrange's options. A habit of one person at one screen, so there is no workspace default. */
export function ArrangeSettingCard() {
  const { tr } = useTr()
  const [spacing, setSpacing] = useArrangeSpacing()
  const [turnsModels, setTurnsModels] = useArrangeTurnsModels()
  return (
    <GeneralSettingCard
      title={tr('settings.editor.arrange')}
      description={tr('settings.editor.arrange-description')}
      resetDisabled={spacing === 0 && !turnsModels}
      onReset={() => { setSpacing(0); setTurnsModels(false) }}
    >
      <GeneralSettingSelectRow label={tr('settings.editor.arrange-spacing')}>
        <Input
          type="number"
          value={spacing === 0 ? '' : spacing}
          placeholder={tr('settings.value.auto')}
          endDecorator="mm"
          slotProps={{ input: { min: 0, max: MAX_ARRANGE_SPACING, step: 1 } }}
          onChange={(event) => setSpacing(parseArrangeSpacing(event.target.value) ?? 0)}
        />
      </GeneralSettingSelectRow>
      <Checkbox
        checked={turnsModels}
        onChange={(event) => setTurnsModels(event.target.checked)}
        label={tr('settings.editor.arrange-turn')}
      />
    </GeneralSettingCard>
  )
}

/** How the mouse and touch move the view. Belongs to the device, so there is no workspace default. */
export function PointerSettingCard() {
  const { tr } = useTr()
  const hasWheel = !useTouchPointer()
  const [pointer, setPointer] = useViewportPointerPreferences()
  const defaults = DEFAULT_VIEWPORT_POINTER_PREFERENCES
  const isDefault = pointer.rotationSpeed === defaults.rotationSpeed
    && pointer.reversesWheel === defaults.reversesWheel
    && pointer.zoomsToPointer === defaults.zoomsToPointer
  return (
    <GeneralSettingCard
      title={tr('settings.editor.pointer')}
      description={tr('settings.editor.pointer-description')}
      resetDisabled={isDefault}
      onReset={() => setPointer(defaults)}
    >
      <GeneralSettingSelectRow label={tr('settings.editor.rotation-speed')}>
        <Select<RotationSpeed>
          value={pointer.rotationSpeed}
          onChange={(_event, value) => { if (value) setPointer({ rotationSpeed: value }) }}
        >
          <Option value="slow">{tr('settings.editor.rotation-slow')}</Option>
          <Option value="normal">{tr('settings.editor.rotation-normal')}</Option>
          <Option value="fast">{tr('settings.editor.rotation-fast')}</Option>
        </Select>
      </GeneralSettingSelectRow>
      {hasWheel && (
        <>
          <Checkbox
            checked={pointer.zoomsToPointer}
            onChange={(event) => setPointer({ zoomsToPointer: event.target.checked })}
            label={tr('settings.editor.zoom-to-pointer')}
          />
          <Checkbox
            checked={pointer.reversesWheel}
            onChange={(event) => setPointer({ reversesWheel: event.target.checked })}
            label={tr('settings.editor.reverse-wheel')}
          />
        </>
      )}
    </GeneralSettingCard>
  )
}
