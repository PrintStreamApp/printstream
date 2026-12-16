/**
 * Bambu Cloud preset sync (web side).
 *
 * Contributes Settings entry and account-management surfaces that disappear when the plugin is
 * absent, plus the account panel in the slicing-preset manager (`slicing.presets.sync`), the
 * "something to sync" notice on the surfaces that USE presets: the 3D editor's slice
 * sidebar and the prepare-print dialog (`slicing.presets.syncStatus`), and the
 * link-your-account card on the Get started page (`quickstart.tips`), and the app-wide
 * reconnect banner shown when the sign-in is about to lapse (`shell.banners`).
 *
 * Counterpart: `apps/api/src/plugins/bambu-cloud-sync/index.ts`.
 */
import type { WebPlugin } from '../../plugin/types'
import { BambuCloudAccountSettingsCard } from './BambuCloudAccountSettingsCard'
import { BambuCloudAccountSettingsView } from './BambuCloudAccountSettingsView'
import { BambuCloudQuickStartTip } from './BambuCloudQuickStartTip'
import { BambuCloudSignInBanner } from './BambuCloudSignInBanner'
import { BambuCloudSyncCard } from './BambuCloudSyncCard'
import { BambuCloudSyncStatus } from './BambuCloudSyncStatus'
import { BAMBU_CLOUD_ACCOUNT_SETTINGS_PATH } from './settings-route'

export const bambuCloudSyncWebPlugin: WebPlugin = {
  name: 'bambu-cloud-sync',
  version: '1.0.0',
  description: 'Use a Bambu Lab account to import from MakerWorld and keep slicing presets in sync both ways.',
  routes: [
    {
      path: `${BAMBU_CLOUD_ACCOUNT_SETTINGS_PATH}/*`,
      element: BambuCloudAccountSettingsView
    }
  ],
  slots: [
    { name: 'settings.overview', component: BambuCloudAccountSettingsCard },
    { name: 'slicing.presets.sync', component: BambuCloudSyncCard },
    // Shown where presets are USED (editor sidebar, prepare-print dialog), not just where
    // they are managed, that is the point of checking without auto-syncing.
    { name: 'slicing.presets.syncStatus', component: BambuCloudSyncStatus },
    // Onboarding: linking an account is setup worth doing, but it is this plugin's capability, so
    // the Get started page hosts it through a slot rather than knowing about Bambu accounts.
    { name: 'quickstart.tips', component: BambuCloudQuickStartTip },
    { name: 'shell.banners', component: BambuCloudSignInBanner }
  ]
}
