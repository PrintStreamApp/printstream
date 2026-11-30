/** Shared app-required explanation for menu and legacy import-page entry points. */
import { useState } from 'react'
import { Typography } from '@mui/joy'
import { FormDialog } from '../../components/FormDialog'
import { NativeAppDownloadsDialog } from '../../components/NativeAppDownloadsDialog'
import { isNativeApp, type NativeModelProvider } from '../../native/bridge'
import { useRuntimePolicy } from '../../lib/runtimePolicy'
import { detectNativeModelBrowserApp } from './nativeModelBrowserApp'
import { useTr } from '../../localization/i18n'

export function ModelProviderRequiredDialog({ provider, onClose }: {
  provider: NativeModelProvider
  onClose: () => void
}) {
  const { tr } = useTr()
  const [downloadsOpen, setDownloadsOpen] = useState(false)
  const nativeApp = isNativeApp()
  const recommendation = detectNativeModelBrowserApp()
  const { selfHosted } = useRuntimePolicy()
  const label = provider === 'makerworld' ? 'MakerWorld' : 'Printables'

  return downloadsOpen ? (
    <NativeAppDownloadsDialog open onClose={onClose} useHostedCatalogue={selfHosted} />
  ) : (
    <FormDialog
      title={tr('remote-imports.app-required.title', { provider: label })}
      description={null}
      submitLabel={nativeApp ? recommendation.storeLabel : tr('app.menu.download-app')}
      cancelLabel={tr('common.close')}
      onClose={onClose}
      onSubmit={() => {
        if (!nativeApp) {
          setDownloadsOpen(true)
        } else {
          if (recommendation.storeUrl) window.open(recommendation.storeUrl, '_blank', 'noopener,noreferrer')
          onClose()
        }
      }}
      width="min(480px, 100%)"
    >
      <Typography level="body-sm">
        {nativeApp
          ? tr('remote-imports.app-required.update-app', { platform: recommendation.platformLabel, provider: label })
          : tr('remote-imports.app-required.has-apps', { provider: label })}
      </Typography>
      <Typography level="body-sm" textColor="text.tertiary">
        {tr('remote-imports.app-required.alternative')}
      </Typography>
    </FormDialog>
  )
}
