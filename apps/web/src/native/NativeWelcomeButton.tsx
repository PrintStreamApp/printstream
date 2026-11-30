/** Non-destructive escape to the bundled chooser, shared by auth and public pages. */
import { Alert, Button, Stack } from '@mui/joy'
import { useState } from 'react'
import { PrintStreamInstance } from './bridge'
import { useTr } from '../localization/i18n'
import { clearNativeReturnPath } from './navigation'

export function NativeWelcomeButton({ label }: { label?: string }) {
  const { tr } = useTr()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(false)

  async function returnToWelcome() {
    setPending(true)
    setError(false)
    try {
      await PrintStreamInstance.welcome()
      clearNativeReturnPath()
    } catch {
      console.warn('Could not return to the native welcome screen.')
      setError(true)
    } finally {
      setPending(false)
    }
  }

  return <Stack spacing={1}>
    <Button size="sm" variant="plain" color="neutral" loading={pending} onClick={() => { void returnToWelcome() }}>{label ?? tr('native.welcome.back-to-start')}</Button>
    {error && <Alert color="warning">{tr('native.welcome.return-failed')}</Alert>}
  </Stack>
}
