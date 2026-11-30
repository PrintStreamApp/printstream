/**
 * Docker quick-start modal for the bridge, for users who would rather run the
 * published container image than a native build. Shows a copy-paste compose
 * file (with BRIDGE_SERVER_URL pre-filled to this PrintStream server's origin)
 * and the command to start it. The full, commented example lives at the repo
 * root in compose.bridge.example.yml; this is the condensed get-running form.
 */
import { Button, DialogTitle, ModalClose, Stack, Typography } from '@mui/joy'
import React from 'react'
import { BackAwareModal } from './BackAwareModal'
import { CopyableCodeBlock } from './CopyableCodeBlock'
import { ScrollableDialogBody, ScrollableModalDialog } from './ScrollableDialog'
import { useTr } from '../localization/i18n'
import { RichText } from '../localization/RichText'

const BRIDGE_IMAGE = 'ghcr.io/printstreamapp/printstream-bridge:latest'

/** Build the quick-start compose.yml with the given server origin filled in. */
function bridgeComposeSnippet(serverUrl: string): string {
  return [
    'services:',
    '  bridge:',
    `    image: ${BRIDGE_IMAGE}`,
    '    restart: unless-stopped',
    '    network_mode: host  # optional: see note below',
    '    environment:',
    `      BRIDGE_SERVER_URL: ${serverUrl}`,
    '      BRIDGE_NAME: PrintStream Bridge',
    '    volumes:',
    '      - printstream-bridge-data:/data',
    '',
    'volumes:',
    '  printstream-bridge-data:',
    ''
  ].join('\n')
}

export function BridgeDockerDialog({ serverUrl, onClose }: { serverUrl: string; onClose: () => void }) {
  const { tr } = useTr()
  const code = (children: React.ReactNode) => <Typography component="code" level="body-sm">{children}</Typography>
  return (
    <BackAwareModal open onClose={onClose}>
      <ScrollableModalDialog sx={{ width: { xs: '100%', sm: 640 } }}>
        <ModalClose />
        <DialogTitle>{tr('bridges.docker.title')}</DialogTitle>
        <ScrollableDialogBody sx={{ mt: 1, p: 0 }}>
          <Stack spacing={1.25}>
            <Typography level="body-sm" textColor="text.tertiary">
              <RichText i18nKey="bridges.docker.save-compose" tags={{ code }} />
            </Typography>
            <CopyableCodeBlock text={bridgeComposeSnippet(serverUrl)} copyAriaLabel={tr('bridges.docker.copy-compose')} />
            <Typography level="body-sm" textColor="text.tertiary">
              <RichText i18nKey="bridges.docker.host-network" tags={{ code }} />
            </Typography>
            <Typography level="body-sm">{tr('bridges.docker.start')}</Typography>
            <CopyableCodeBlock text="docker compose up -d" copyAriaLabel={tr('bridges.docker.copy-command')} />
            <Typography level="body-sm" textColor="text.tertiary">
              <RichText i18nKey="bridges.docker.connect-code" tags={{ code }} />
            </Typography>
            <Typography level="body-sm">{tr('bridges.docker.update')}</Typography>
            <CopyableCodeBlock text="docker compose pull && docker compose up -d" copyAriaLabel={tr('bridges.docker.copy-command')} />
          </Stack>
        </ScrollableDialogBody>
        <Stack direction="row" spacing={1} justifyContent="flex-end" sx={{ pt: 1.5 }}>
          <Button variant="plain" color="neutral" onClick={onClose}>{tr('common.close')}</Button>
        </Stack>
      </ScrollableModalDialog>
    </BackAwareModal>
  )
}
