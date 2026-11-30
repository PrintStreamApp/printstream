/** Dedicated Settings destination for the workspace's Bambu Cloud connection. */
import { Alert, Stack } from '@mui/joy'
import { useLocation, useNavigate } from 'react-router-dom'
import { pageSectionStackSpacing } from '../../components/dashboard/PageSectionHeading'
import { NestedViewHeader } from '../../components/NestedViewHeader'
import { useAuthBootstrapQuery } from '../../lib/authQuery'
import { buildWorkspacePath, parseWorkspacePathname } from '../../lib/workspaceRoute'
import { BambuCloudSyncCard } from './BambuCloudSyncCard'
import { useTr } from '../../localization/i18n'

export function BambuCloudAccountSettingsView(): JSX.Element {
  const { tr } = useTr()
  const location = useLocation()
  const navigate = useNavigate()
  const authBootstrapQuery = useAuthBootstrapQuery()
  const workspaceSlug = parseWorkspacePathname(location.pathname).workspaceSlug
  const settingsPath = workspaceSlug ? buildWorkspacePath(workspaceSlug, '/settings') : '/settings'

  if (!authBootstrapQuery.data?.capabilities.canManageSettings) {
    return <Alert color="warning" variant="soft">{tr('bambu-cloud.settings.access-required')}</Alert>
  }

  return (
    <Stack spacing={pageSectionStackSpacing}>
      <NestedViewHeader
        crumbs={[
          { label: tr('settings.title'), onClick: () => navigate(settingsPath) },
          { label: tr('bambu-cloud.settings.title') }
        ]}
        description={tr('bambu-cloud.settings.view-description')}
      />
      <BambuCloudSyncCard />
    </Stack>
  )
}
