import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import { Alert, Stack } from '@mui/joy'
import type { AuthBootstrap } from '@printstream/shared'
import React from 'react'
import { useTr } from '../localization/i18n'

/**
 * Platform-scoped authentication summary.
 *
 * Platform auth configures host-level users and roles. Workspace roles, users,
 * and service accounts stay managed inside the selected workspace.
 */
export function PlatformAuthSummarySection({
  authBootstrap,
  authProviders = []
}: {
  authBootstrap?: AuthBootstrap
  authProviders?: AuthBootstrap['providers']
}) {
  void authBootstrap
  void authProviders
  const { tr } = useTr()

  return (
    <Stack spacing={1.5}>
      <Alert color="primary" variant="soft" startDecorator={<InfoOutlinedIcon />}>
        {tr('access.platform.summary')}
      </Alert>
    </Stack>
  )
}