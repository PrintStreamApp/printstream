/**
 * Filament-manager plugin (web side).
 *
 * Adds the top-level **Filament** tab (custom spool icon on mobile), a spool
 * inventory with catalog-backed barcode scanning, search/filter/sort/group, list and icon views,
 * and graphical + numeric remaining-filament. Also contributes the plugin-manager settings panel
 * for the `autoAddBambuSpools` toggle, and the filament stats cards into the stats slot.
 *
 * Eager-loaded with the app shell. (The @mui/x-charts dependency the stats cards use is
 * already in the shell via the core printer/workspace stats, so this adds no bundle weight.)
 *
 * Spool editing of AMS/external slots (pick-from-library / save-to-library) is
 * contributed separately into the slot editors via plugin slots.
 */
import type { WebPlugin } from '../../plugin/types'
import { tr } from '../../localization/i18n'
import { FilamentSpoolIcon } from '../../components/FilamentSpoolIcon'
import { registerSlotFilamentIdentityHook } from '../../lib/slotFilamentIdentity'
import { FilamentManagerSettingsPanel } from './SettingsPanel'
import { SlotEditorActions } from './SlotEditorActions'
import { AmsSlotFilamentIdentity } from './AmsSlotFilamentIdentity'
import { FilamentView } from './FilamentView'
import { FilamentStatsCards } from './FilamentStatsCards'
import { useLoadedSpoolIdentityLookup } from './api'
import { CalibrationIdentitySuggestions, CalibrationSpoolPicker, CalibrationSpoolTarget } from './CalibrationSpoolTargets'

export const filamentManagerPlugin: WebPlugin = {
  name: 'filament-manager',
  version: '0.1.0',
  description: 'Track your spools: Bambu spools are added automatically, and you can see what is loaded where and how much is left.',
  // Core print/slice dialogs resolve the loaded spool's identity through the
  // slotFilamentIdentity registry (pull-based, like the API's slot resolver) so
  // a tracked custom spool labels as itself ("Michael's PLA") without core
  // importing this plugin.
  init: () => registerSlotFilamentIdentityHook('filament-manager', useLoadedSpoolIdentityLookup),
  settingsPanel: FilamentManagerSettingsPanel,
  routes: [
    {
      path: '/filament/*',
      navLabel: () => tr('spools.nav.label'),
      navDescription: () => tr('spools.nav.description'),
      navMobileIcon: <FilamentSpoolIcon />,
      element: FilamentView
    }
  ],
  slots: [
    { name: 'ams.slotEditor', component: SlotEditorActions },
    { name: 'externalSpool.editor', component: SlotEditorActions },
    { name: 'printer.amsSlot.filamentIdentity', component: AmsSlotFilamentIdentity },
    { name: 'calibration.spoolPicker', component: CalibrationSpoolPicker },
    { name: 'calibration.spoolTarget', component: CalibrationSpoolTarget },
    { name: 'calibration.identitySuggestions', component: CalibrationIdentitySuggestions },
    { name: 'stats.cards', component: FilamentStatsCards }
  ]
}
