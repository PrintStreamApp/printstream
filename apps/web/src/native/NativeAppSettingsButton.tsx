/** Device-level settings remain separate from workspace administration. */
import { Alert, Stack } from '@mui/joy'
import { useState } from 'react'
import { SettingsOverviewCard } from '../components/settings/SettingsOverviewCard'
import { useTr } from '../localization/i18n'
import { isNativeApp, PrintStreamInstance } from './bridge'

export function NativeAppSettingsButton() {
  const { tr } = useTr()
  const [error, setError] = useState(false)
  if (!isNativeApp()) return null

  return (
    <Stack spacing={1} sx={{ width: '100%' }}>
      <SettingsOverviewCard
        title={tr('native.app-settings.title')}
        description={tr('native.app-settings.description')}
        onAction={() => {
          setError(false)
          void PrintStreamInstance.menu({ view: 'settings' }).catch(() => {
            console.warn('Could not open app settings.')
            setError(true)
          })
        }}
      />
      {error && <Alert color="warning">{tr('native.app-settings.open-failed')}</Alert>}
    </Stack>
  )
}
