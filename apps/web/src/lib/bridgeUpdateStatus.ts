import type { BridgeUpdateStatus } from '@printstream/shared'
import { tr } from '../localization/i18n'

/**
 * Human-readable label for a bridge update status. Shared by the settings bridge
 * panel and the cross-page bridge-update banner so the wording stays in one place.
 */
export function formatBridgeUpdateStatus(status: BridgeUpdateStatus): string {
  switch (status) {
    case 'current': return tr('bridges.update-status.current')
    case 'updateAvailable': return tr('bridges.update-status.update-available')
    case 'updateHeldBack': return tr('bridges.update-status.update-held-back')
    case 'updateRequired': return tr('bridges.update-status.update-required')
    case 'imageUpdateRequired': return tr('bridges.update-status.image-update-required')
    case 'runnerUpdateRequired': return tr('bridges.update-status.runner-update-required')
    case 'unsupported': return tr('bridges.update-status.unsupported')
    case 'unknown': return tr('bridges.update-status.unknown')
  }
}
