/**
 * Browser storage keys owned by the bambu-cloud-sync plugin (CONF-7, D-105; the registry is
 * `lib/browserStorageKeys.ts`).
 */
import { defineStorageKeyFamily } from '../../lib/browserStorageKeys'

/** The reconnect notice someone postponed or ignored on this device, per workspace scope. */
export const signInNoticeDismissalKeys = defineStorageKeyFamily({
  prefix: 'printstream.bambuCloudSync.signInNoticeDismissal',
  storage: 'local',
  kind: 'record',
  owner: 'plugin:bambu-cloud-sync'
})
