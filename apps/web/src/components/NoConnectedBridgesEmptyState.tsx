import React from 'react'
import HubRoundedIcon from '@mui/icons-material/HubRounded'
import { Button, Stack } from '@mui/joy'
import { ConnectivityGuideButton } from './ConnectivityGuideButton'
import { EmptyState } from './EmptyState'
import { useRuntimePolicy } from '../lib/runtimePolicy'
import { useTr } from '../localization/i18n'

/**
 * Placeholder shown when a workspace has no connected bridge.
 *
 * In normal installs this means the operator has not paired a bridge yet, so we
 * point them at Settings > Bridges. In managed-bridge mode the server owns a
 * single bundled bridge the operator never manages, so the same condition
 * instead means that bundled printer connection service has not come online
 * yet: the copy drops all "bridge" wording and we never offer the (hidden)
 * bridges settings page.
 */
export function NoConnectedBridgesEmptyState({
  title,
  description,
  managedTitle,
  managedDescription,
  canOpenBridgesSettings = false,
  onOpenBridgesSettings
}: {
  title: string
  description: string
  managedTitle?: string
  managedDescription?: string
  canOpenBridgesSettings?: boolean
  onOpenBridgesSettings?: () => void
}) {
  const { tr } = useTr()
  const { managedBridge } = useRuntimePolicy()

  if (managedBridge) {
    return (
      <EmptyState
        icon={<HubRoundedIcon />}
        title={managedTitle ?? tr('bridges.empty.managed-title')}
        description={managedDescription
          ?? tr('bridges.empty.managed-description')}
        action={<ConnectivityGuideButton />}
      />
    )
  }

  return (
    <EmptyState
      icon={<HubRoundedIcon />}
      title={title}
      description={canOpenBridgesSettings
        ? description
        : tr('bridges.empty.ask-manager', { description })}
      action={(
        <Stack direction="row" spacing={1} justifyContent="center" flexWrap="wrap" useFlexGap>
          {canOpenBridgesSettings && onOpenBridgesSettings && (
            <Button size="sm" onClick={onOpenBridgesSettings}>
              {tr('bridges.empty.open-bridges')}
            </Button>
          )}
          <ConnectivityGuideButton />
        </Stack>
      )}
    />
  )
}
