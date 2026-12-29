/** URL-only remote-import workflow opened from the import source chooser. */
import CloudDownloadRoundedIcon from '@mui/icons-material/CloudDownloadRounded'
import ExtensionRoundedIcon from '@mui/icons-material/ExtensionRounded'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import LaunchRoundedIcon from '@mui/icons-material/LaunchRounded'
import PrintRoundedIcon from '@mui/icons-material/PrintRounded'
import { Alert, Box, Button, FormControl, FormLabel, Input, Stack, Typography } from '@mui/joy'
import { detectRemoteImportUrl } from '@printstream/shared'
import { FieldHelperText } from '../../components/HelperText'
import { FormDialog } from '../../components/FormDialog'
import { isNativeApp } from '../../native/bridge'
import { BrowserAssistPanel } from './BrowserAssistPanel'
import { CandidatePicker } from './CandidatePicker'
import type { RemoteImportErrorGuidance } from './errorGuidance'
import type { RemoteImportsController } from './useRemoteImportsController'
import { tr, trTextOr, useTr } from '../../localization/i18n'

export function FromUrlImportDialog({
  controller,
  open,
  onClose
}: {
  controller: RemoteImportsController
  open: boolean
  onClose: () => void
}) {
  const { tr } = useTr()
  const {
    url,
    setUrl,
    trimmedUrl,
    resolution,
    nativePastedProvider,
    nativeImportMutation,
    startNativeImport,
    showStaleCandidatesNotice,
    providerCandidates,
    pickerCandidates,
    candidateUrl,
    setCandidateUrl,
    staleProviderCandidates,
    makerWorldRef,
    makerWorld,
    showUrlImportActions,
    printFirst,
    readiness,
    importMutation,
    startServerImport,
    displayedErrorMessage,
    errorGuidance,
    canUseNativeMakerWorldImport,
    importUrl,
    challengeTestMode,
    extensionDetected
  } = controller
  const busy = importMutation.isPending || nativeImportMutation.isPending
  const primaryPrintAction = printFirst

  return (
    <FormDialog
      open={open}
      title={tr('remote-imports.url.title')}
      description={tr('remote-imports.url.description')}
      submitLabel={showUrlImportActions
        ? primaryPrintAction ? tr('remote-imports.url.import-and-print') : tr('remote-imports.url.import-only')
        : null}
      submitDisabled={!readiness.canImport || (primaryPrintAction && !readiness.canPrint)}
      busy={busy}
      onClose={onClose}
      onSubmit={() => startServerImport(primaryPrintAction)}
      secondaryActions={showUrlImportActions ? (
        <Button
          variant="soft"
          disabled={!readiness.canImport || (!primaryPrintAction && !readiness.canPrint) || busy}
          startDecorator={primaryPrintAction ? <CloudDownloadRoundedIcon /> : <PrintRoundedIcon />}
          onClick={() => startServerImport(!primaryPrintAction)}
        >
          {primaryPrintAction ? tr('remote-imports.url.import-only') : tr('remote-imports.url.import-and-print')}
        </Button>
      ) : null}
    >
      <FormControl>
        <FormLabel>{tr('remote-imports.url.source-url')}</FormLabel>
        <Input
          autoFocus
          value={url}
          placeholder="https://…"
          onChange={(event) => setUrl(event.target.value)}
          endDecorator={resolution.strategy === 'browser-assist' && (
            nativePastedProvider ? (
              <Button
                size="sm"
                variant="soft"
                startDecorator={<LaunchRoundedIcon />}
                loading={nativeImportMutation.isPending}
                onClick={() => startNativeImport({
                  provider: nativePastedProvider,
                  startUrl: url.trim(),
                  openPrintSetup: false
                })}
              >
                {tr('remote-imports.url.open-in-app')}
              </Button>
            ) : (
              <Button
                component="a"
                href={url.trim()}
                target="_blank"
                rel="noreferrer"
                size="sm"
                variant="soft"
                startDecorator={<LaunchRoundedIcon />}
              >
                {tr('remote-imports.url.open-page')}
              </Button>
            )
          )}
        />
        <FieldHelperText>
          {isNativeApp()
            ? tr('remote-imports.url.helper-native')
            : tr('remote-imports.url.helper')}
        </FieldHelperText>
      </FormControl>

      {showStaleCandidatesNotice && (
        <Alert size="sm" variant="soft" color="neutral" startDecorator={<ExtensionRoundedIcon />}>
          <Typography level="body-sm">
            {resolution.strategy === 'browser-assist'
              ? tr('remote-imports.url.stale-provider', { provider: formatProviderName(resolution.provider) })
              : tr('remote-imports.url.stale-url')}
          </Typography>
        </Alert>
      )}

      {pickerCandidates.length > 0 && (
        <FormControl>
          <FormLabel>{tr('remote-imports.url.provider-file')}</FormLabel>
          <CandidatePicker
            candidates={pickerCandidates}
            selectedUrl={candidateUrl}
            onSelect={(candidate) => setCandidateUrl(candidate.sourceUrl)}
          />
          <FieldHelperText>
            {pickerCandidates.length > 1
              ? tr('remote-imports.url.pick-file')
              : tr('remote-imports.url.single-file')}
          </FieldHelperText>
        </FormControl>
      )}

      {providerCandidates.length > 0 && !staleProviderCandidates ? (
        <Alert variant="soft" color="success" startDecorator={<ExtensionRoundedIcon />}>
          <Stack spacing={0.5}>
            <Typography level="title-sm">
              {tr('remote-imports.url.extension-provided', { count: providerCandidates.length })}
            </Typography>
            <Typography level="body-sm">
              {tr('remote-imports.url.handed-over', { provider: formatProviderName(resolution.provider) })}
            </Typography>
          </Stack>
        </Alert>
      ) : makerWorldRef ? null : resolution.strategy === 'browser-assist' && !nativePastedProvider ? (
        <BrowserAssistPanel
          extensionDetected={extensionDetected}
          providerLabel={formatProviderName(resolution.provider)}
        />
      ) : trimmedUrl ? (
        <Alert
          variant="soft"
          color={resolution.strategy === 'server-download' ? 'success' : 'neutral'}
          startDecorator={<CloudDownloadRoundedIcon />}
        >
          <Stack spacing={0.5}>
            <Typography level="title-sm">{formatResolutionTitle(resolution)}</Typography>
            <Typography level="body-sm">{trTextOr(resolution.messageText, resolution.message)}</Typography>
          </Stack>
        </Alert>
      ) : null}

      {makerWorldRef && makerWorld && (
        <Alert
          size="sm"
          variant="soft"
          color={makerWorld.enabled && makerWorld.accountConnected ? 'neutral' : 'warning'}
          startDecorator={<InfoOutlinedIcon />}
        >
          <Typography level="body-sm">
            {!makerWorld.enabled
              ? tr('remote-imports.url.makerworld-off')
              : !makerWorld.accountConnected
                  ? tr('remote-imports.url.makerworld-connect-account')
                  : makerWorld.accountLabel
                    ? tr('remote-imports.url.makerworld-downloads-as-account', { account: makerWorld.accountLabel })
                    : tr('remote-imports.url.makerworld-downloads-as')}
          </Typography>
        </Alert>
      )}

      {showUrlImportActions && readiness.reason && (
        <Typography level="body-sm" textColor="text.tertiary">{readiness.reason}</Typography>
      )}

      {displayedErrorMessage && (
        <RemoteImportErrorAlert
          message={displayedErrorMessage}
          guidance={errorGuidance}
          nativeImport={canUseNativeMakerWorldImport
            ? {
                pending: nativeImportMutation.isPending,
                onStart: () => startNativeImport({
                  provider: 'makerworld',
                  startUrl: importUrl,
                  openPrintSetup: importMutation.variables?.openPrintSetup === true
                })
              }
            : null}
        />
      )}

      {challengeTestMode && canUseNativeMakerWorldImport && !displayedErrorMessage && (
        <Alert color="warning" variant="soft">
          <Stack spacing={0.75}>
            <Typography level="title-sm">{tr('remote-imports.url.challenge-title')}</Typography>
            <Typography level="body-sm">
              {tr('remote-imports.url.challenge-description')}
            </Typography>
            <Button
              size="sm"
              variant="solid"
              loading={nativeImportMutation.isPending}
              startDecorator={<LaunchRoundedIcon />}
              onClick={() => startNativeImport({
                provider: 'makerworld',
                startUrl: importUrl,
                openPrintSetup: false
              })}
              sx={{ alignSelf: 'flex-start' }}
            >
              {tr('remote-imports.url.challenge-run')}
            </Button>
          </Stack>
        </Alert>
      )}
    </FormDialog>
  )
}

function RemoteImportErrorAlert({
  message,
  guidance,
  nativeImport
}: {
  message: string
  guidance: RemoteImportErrorGuidance | null
  nativeImport: { pending: boolean; onStart(): void } | null
}) {
  const { tr } = useTr()
  return (
    <Alert color="danger" variant="soft">
      <Stack spacing={0.75}>
        <Typography level="body-sm">{message}</Typography>
        {guidance && (
          <>
            <Typography level="title-sm">{guidance.title}</Typography>
            <Box component="ol" sx={{ pl: 2.5, m: 0 }}>
              {guidance.steps.map((step) => (
                <li key={step}><Typography level="body-sm">{step}</Typography></li>
              ))}
            </Box>
            <Typography level="body-sm">{guidance.note}</Typography>
            {nativeImport && (
              <Box>
                <Button
                  size="sm"
                  variant="solid"
                  loading={nativeImport.pending}
                  startDecorator={<LaunchRoundedIcon />}
                  onClick={nativeImport.onStart}
                >
                  {tr('remote-imports.error.open-makerworld-download')}
                </Button>
                <Typography level="body-xs" sx={{ mt: 0.75 }}>
                  {tr('remote-imports.error.complete-check')}
                </Typography>
              </Box>
            )}
          </>
        )}
      </Stack>
    </Alert>
  )
}

function formatResolutionTitle(resolution: ReturnType<typeof detectRemoteImportUrl>): string {
  if (resolution.strategy === 'server-download') {
    // A link to a file on any other site has no provider name to show: one whole label for it.
    if (resolution.provider !== 'makerworld' && resolution.provider !== 'printables') return tr('remote-imports.resolution.direct-file-link')
    return tr('remote-imports.resolution.direct-file', { provider: formatProviderName(resolution.provider) })
  }
  if (resolution.strategy === 'browser-assist') return tr('remote-imports.resolution.model-page', { provider: formatProviderName(resolution.provider) })
  return tr('remote-imports.resolution.unsupported')
}

function formatProviderName(provider: ReturnType<typeof detectRemoteImportUrl>['provider']): string {
  if (provider === 'makerworld') return 'MakerWorld'
  if (provider === 'printables') return 'Printables'
  return tr('remote-imports.provider.generic')
}
