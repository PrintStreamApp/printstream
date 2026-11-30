import { Alert, Box, CircularProgress, Stack, Typography } from '@mui/joy'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import type { WorkspaceSummary } from '@printstream/shared'
import { useEffect, useRef } from 'react'
import { useTr } from '../localization/i18n'
import { WorkspaceSelectionView } from './WorkspaceSelectionView'

/**
 * Landing page for the `/connect-bridge?code=…` deep link a bridge surfaces.
 *
 * It resolves which workspace should receive the bridge: a single accessible
 * workspace (or the active one) connects straight through; multiple workspaces
 * prompt a chooser. Either way `onConnect` switches into that workspace and
 * lands on its Bridges settings page, where the code (carried separately in
 * session storage) is pre-filled for a one-click connect.
 */
export function ConnectBridgeView({
  code,
  workspaces,
  activeWorkspaceId,
  pending,
  onConnect
}: {
  code: string | null
  workspaces: ReadonlyArray<WorkspaceSummary>
  activeWorkspaceId: string | null
  pending: boolean
  onConnect: (workspaceId: string) => void
}) {
  const { tr } = useTr()
  // A single accessible workspace (or, in single-workspace contexts, the active
  // one) needs no chooser: route straight to its Bridges page.
  const soleTarget = workspaces.length === 1
    ? workspaces[0]?.id ?? null
    : workspaces.length === 0 && activeWorkspaceId
      ? activeWorkspaceId
      : null
  const autoConnected = useRef(false)

  useEffect(() => {
    if (!code || soleTarget == null || autoConnected.current) return
    autoConnected.current = true
    onConnect(soleTarget)
  }, [code, soleTarget, onConnect])

  if (!code) {
    return (
      <Box sx={{ py: 2 }}>
        <Alert color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
          {tr('connect-bridge.missing-code')}
        </Alert>
      </Box>
    )
  }

  if (workspaces.length >= 2) {
    return (
      <WorkspaceSelectionView
        workspaceOptions={workspaces}
        title={tr('connect-bridge.choose-title')}
        description={tr('connect-bridge.choose-description')}
        onWorkspaceSelect={onConnect}
        selectionPending={pending}
      />
    )
  }

  if (soleTarget == null) {
    return (
      <Box sx={{ py: 2 }}>
        <Alert color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
          {tr('connect-bridge.no-workspace')}
        </Alert>
      </Box>
    )
  }

  return (
    <Stack spacing={1.5} alignItems="center" sx={{ py: 6 }}>
      <CircularProgress />
      <Typography level="body-sm" textColor="text.tertiary">
        {tr('connect-bridge.opening')}
      </Typography>
    </Stack>
  )
}
