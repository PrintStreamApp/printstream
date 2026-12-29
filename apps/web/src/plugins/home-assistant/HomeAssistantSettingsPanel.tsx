/**
 * Home Assistant settings panel.
 *
 * Rendered inside the Plugin Manager accordion for the home-assistant plugin.
 * Shows bridge status, install instructions, and Lovelace card examples, no
 * standalone route is registered; everything lives in Settings > Plugins.
 */
import {
  Alert,
  Button,
  Card,
  CardContent,
  Chip,
  Divider,
  List,
  ListItem,
  Sheet,
  Stack,
  Textarea,
  Typography
} from '@mui/joy'
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import LinkRoundedIcon from '@mui/icons-material/LinkRounded'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  extractErrorMessage,
  type HomeAssistantAccessStatus,
  type HomeAssistantCreateAccessTokenResponse,
  type HomeAssistantSnapshot
} from '@printstream/shared'
import { HelperText } from '../../components/HelperText'
import { apiFetch } from '../../lib/apiClient'
import { getBrowserEnv } from '../../lib/browserEnv'
import { buildWorkspacePath, parseWorkspacePathname } from '../../lib/workspaceRoute'
import { useTr } from '../../localization/i18n'
import { RichText } from '../../localization/RichText'

const CUSTOM_COMPONENT_PATH = 'integrations/home-assistant/custom_components/printstream'
const CUSTOM_COMPONENT_TARGET = 'custom_components/printstream'
const PRINTER_CARD_EXAMPLE = `type: custom:printstream-printer-card
entity: sensor.my_printer_status`

const AMS_CARD_EXAMPLE = `type: custom:printstream-ams-card
entity: sensor.my_printer_ams_1_status`

const COMBINED_CARD_EXAMPLE = `type: custom:printstream-printer-ams-card
entity: sensor.my_printer_status`

function CodeBlock({ code }: { code: string }) {
  return (
    <Sheet
      variant="soft"
      color="neutral"
      sx={{
        p: 1.25,
        borderRadius: 'md',
        fontFamily: 'monospace',
        fontSize: 'sm',
        whiteSpace: 'pre-wrap',
        overflowWrap: 'anywhere'
      }}
    >
      {code}
    </Sheet>
  )
}

export function HomeAssistantSettingsPanel() {
  const { tr } = useTr()
  const strong = (children: ReactNode) => <strong>{children}</strong>
  const navigate = useNavigate()
  const location = useLocation()
  const workspaceSlug = parseWorkspacePathname(location.pathname).workspaceSlug
  const queryClient = useQueryClient()
  const [copiedValue, setCopiedValue] = useState<'base' | 'token' | null>(null)
  const [revealedToken, setRevealedToken] = useState<HomeAssistantCreateAccessTokenResponse | null>(null)
  const query = useQuery<HomeAssistantSnapshot>({
    queryKey: ['home-assistant-snapshot'],
    queryFn: () => apiFetch<HomeAssistantSnapshot>('/api/plugins/home-assistant/snapshot')
  })
  const accessQuery = useQuery<HomeAssistantAccessStatus>({
    queryKey: ['home-assistant-access'],
    queryFn: () => apiFetch<HomeAssistantAccessStatus>('/api/plugins/home-assistant/access')
  })
  const createAccessTokenMutation = useMutation({
    mutationFn: () => apiFetch<HomeAssistantCreateAccessTokenResponse>('/api/plugins/home-assistant/access/token', {
      method: 'POST'
    }),
    onSuccess: async (data) => {
      setRevealedToken(data)
      setCopiedValue(null)
      await queryClient.invalidateQueries({ queryKey: ['home-assistant-access'] })
    }
  })
  const hubBaseUrl = (() => {
    const configuredApiBase = getBrowserEnv().apiBaseUrl.trim().replace(/\/$/, '')
    if (configuredApiBase) {
      return configuredApiBase
    }
    return window.location.origin
  })()
  const printerCount = query.data?.printers.length ?? 0
  const amsUnitCount = query.data?.printers.reduce((count, printer) => count + printer.ams.length, 0) ?? 0
  const accessStatus = accessQuery.data
  const accessError = accessQuery.error ? extractErrorMessage(accessQuery.error) : null
  const tokenActionLabel = accessStatus?.state === 'active'
    ? tr('home-assistant.token.create-replacement')
    : accessStatus?.state === 'missing'
      ? tr('home-assistant.token.create')
      : tr('home-assistant.token.create-new')

  async function handleCopy(value: string, kind: 'base' | 'token') {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedValue(kind)
    } catch {
      setCopiedValue(null)
    }
  }

  return (
    <Stack spacing={2}>
      <Stack direction="row" spacing={1} flexWrap="wrap">
        <Chip size="sm" variant="soft">
          {tr('home-assistant.printer-count', { count: printerCount })}
        </Chip>
        <Chip size="sm" variant="soft">
          {tr('home-assistant.ams-unit-count', { count: amsUnitCount })}
        </Chip>
      </Stack>

      <Card variant="outlined">
        <CardContent>
          <Stack spacing={1.25}>
            <Typography level="title-md">{tr('home-assistant.connection.title')}</Typography>
            <Stack spacing={0.75}>
              <Typography level="body-sm" textColor="text.tertiary">
                {tr('home-assistant.connection.description')}
              </Typography>
              <CodeBlock code={hubBaseUrl} />
              <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                <Button size="sm" variant="soft" color="neutral" onClick={() => void handleCopy(hubBaseUrl, 'base')}>
                  {tr('home-assistant.connection.copy-base-url')}
                </Button>
              </Stack>
              {copiedValue && (
                <Alert color="success" variant="soft">
                  {copiedValue === 'base' ? tr('home-assistant.connection.base-url-copied') : tr('home-assistant.token.copied')}
                </Alert>
              )}
            </Stack>
          </Stack>
        </CardContent>
      </Card>

      <Card variant="outlined">
        <CardContent>
          <Stack spacing={1.25}>
            <Typography level="title-md">{tr('home-assistant.setup.title')}</Typography>
            <List marker="decimal">
              <ListItem>
                {tr('home-assistant.setup.copy-component', { path: CUSTOM_COMPONENT_PATH, target: CUSTOM_COMPONENT_TARGET })}
              </ListItem>
              <ListItem>
                {tr('home-assistant.setup.create-token')}
              </ListItem>
              <ListItem>
                <RichText i18nKey="home-assistant.setup.add-integration" tags={{ strong }} />
              </ListItem>
              <ListItem>
                {tr('home-assistant.setup.cards-ready')}
              </ListItem>
              <ListItem>
                <RichText i18nKey="home-assistant.setup.replace-token" tags={{ strong }} />
              </ListItem>
            </List>
          </Stack>
        </CardContent>
      </Card>

      <Card variant="outlined">
        <CardContent>
          <Stack spacing={1.25}>
            <Typography level="title-md">{tr('home-assistant.token.title')}</Typography>
            <Typography level="body-sm" textColor="text.tertiary">
              {tr('home-assistant.token.description')}
            </Typography>
            {accessQuery.isLoading && (
              <Typography level="body-sm" textColor="text.tertiary">
                {tr('home-assistant.token.loading')}
              </Typography>
            )}
            {accessError && (
              <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>
                {accessError}
              </Alert>
            )}
            {accessStatus && (
              <>
                {accessStatus.state === 'active' && accessStatus.serviceAccount && (
                  <Alert color="success" variant="soft">
                    <RichText i18nKey="home-assistant.token.state-active" values={{ prefix: accessStatus.serviceAccount.tokenPrefix }} tags={{ strong }} />
                  </Alert>
                )}
                {accessStatus.state === 'missing' && (
                  <Alert color="warning" variant="soft" startDecorator={<InfoOutlinedIcon />}>
                    {tr('home-assistant.token.state-missing')}
                  </Alert>
                )}
                {accessStatus.state === 'deleted' && (
                  <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>
                    {tr('home-assistant.token.state-deleted')}
                  </Alert>
                )}
                {accessStatus.state === 'revoked' && (
                  <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>
                    {tr('home-assistant.token.state-revoked')}
                  </Alert>
                )}
                {accessStatus.state === 'misconfigured' && (
                  <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>
                    {tr('home-assistant.token.state-misconfigured')}
                  </Alert>
                )}
              </>
            )}
            <Stack spacing={0.75}>
              <Typography level="title-sm">{tr('home-assistant.token.access-included')}</Typography>
              <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                {(accessStatus?.recommendedPermissions ?? []).map((permission) => (
                  <Chip key={permission} size="sm" variant="soft" color="primary">
                    {permission}
                  </Chip>
                ))}
              </Stack>
              <HelperText>
                {tr('home-assistant.token.access-description')}
              </HelperText>
            </Stack>
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
              <Button
                size="sm"
                variant="solid"
                color="primary"
                loading={createAccessTokenMutation.isPending}
                onClick={() => void createAccessTokenMutation.mutateAsync()}
              >
                {tokenActionLabel}
              </Button>
              <Button
                size="sm"
                variant="soft"
                color="neutral"
                startDecorator={<LinkRoundedIcon />}
                onClick={() => {
                  if (workspaceSlug) navigate(buildWorkspacePath(workspaceSlug, '/settings/authentication'))
                }}
              >
                {tr('home-assistant.token.review-in-authentication')}
              </Button>
            </Stack>
            {createAccessTokenMutation.error && (
              <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>
                {extractErrorMessage(createAccessTokenMutation.error)}
              </Alert>
            )}
            {revealedToken && (
              <Card variant="soft" color="warning">
                <CardContent>
                  <Stack spacing={1.25}>
                    <Typography level="title-sm">{tr('home-assistant.token.new-title')}</Typography>
                    <Typography level="body-sm">
                      {tr('home-assistant.token.save-now')}
                    </Typography>
                    <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                      <Chip size="sm" variant="soft" color="primary">{revealedToken.serviceAccount.name}</Chip>
                      <Chip size="sm" variant="soft" color="neutral">{revealedToken.serviceAccount.tokenPrefix}</Chip>
                    </Stack>
                    <Textarea minRows={3} value={revealedToken.token} readOnly />
                    <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                      <Button size="sm" onClick={() => void handleCopy(revealedToken.token, 'token')}>
                        {tr('home-assistant.token.copy')}
                      </Button>
                      <Button size="sm" variant="plain" color="neutral" onClick={() => setRevealedToken(null)}>
                        {tr('home-assistant.token.dismiss')}
                      </Button>
                    </Stack>
                    {copiedValue === 'token' && (
                      <Alert color="success" variant="soft">
                        {tr('home-assistant.token.copied')}
                      </Alert>
                    )}
                  </Stack>
                </CardContent>
              </Card>
            )}
          </Stack>
        </CardContent>
      </Card>

      <Card variant="outlined">
        <CardContent>
          <Stack spacing={1.25}>
            <Typography level="title-md">{tr('home-assistant.cards.title')}</Typography>
            <Typography level="body-sm" textColor="text.tertiary">
              <RichText i18nKey="home-assistant.cards.description" tags={{ strong }} />
            </Typography>
            <Divider />
            <Stack spacing={0.75}>
              <Typography level="title-sm">{tr('home-assistant.cards.printer')}</Typography>
              <CodeBlock code={PRINTER_CARD_EXAMPLE} />
            </Stack>
            <Stack spacing={0.75}>
              <Typography level="title-sm">{tr('home-assistant.cards.ams')}</Typography>
              <CodeBlock code={AMS_CARD_EXAMPLE} />
            </Stack>
            <Stack spacing={0.75}>
              <Typography level="title-sm">{tr('home-assistant.cards.combined')}</Typography>
              <CodeBlock code={COMBINED_CARD_EXAMPLE} />
            </Stack>
          </Stack>
        </CardContent>
      </Card>

      <Card variant="outlined">
        <CardContent>
          <Stack spacing={1.25}>
            <Typography level="title-md">{tr('home-assistant.inventory.title')}</Typography>
            {query.isLoading && <Typography level="body-sm">{tr('home-assistant.inventory.loading')}</Typography>}
            {query.error && (
              <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>
                {(query.error as Error).message}
              </Alert>
            )}
            {!query.isLoading && !query.error && query.data?.printers.length === 0 && (
              <Typography level="body-sm" textColor="text.tertiary">
                {tr('home-assistant.inventory.empty')}
              </Typography>
            )}
            {query.data?.printers.map((printer) => (
              <Sheet key={printer.id} variant="soft" sx={{ p: 1.25, borderRadius: 'md' }}>
                <Stack spacing={0.5}>
                  <Typography level="title-sm">
                    {printer.name} <span style={{ color: 'var(--joy-palette-text-tertiary)', fontSize: '0.75rem' }}>({printer.model})</span>
                  </Typography>
                  <Typography level="body-sm" textColor="text.tertiary">
                    {printer.online
                      ? (printer.jobName
                        ? tr('home-assistant.inventory.online-job', { stage: printer.stage, job: printer.jobName })
                        : tr('home-assistant.inventory.online', { stage: printer.stage }))
                      : (printer.jobName
                        ? tr('home-assistant.inventory.offline-job', { job: printer.jobName })
                        : tr('home-assistant.inventory.offline'))}
                  </Typography>
                  <Typography level="body-xs" textColor="text.tertiary">
                    {tr('home-assistant.inventory.serial-ams', { serial: printer.serial, units: printer.ams.length })}
                  </Typography>
                  {printer.ams.length > 0 && (
                    <Typography level="body-xs" textColor="text.tertiary">
                      {printer.ams.map((unit) => (unit.activeSlot != null
                        ? tr('home-assistant.inventory.ams-unit-active', { name: unit.name, slot: unit.activeSlot + 1 })
                        : unit.name)).join(' · ')}
                    </Typography>
                  )}
                </Stack>
              </Sheet>
            ))}
          </Stack>
        </CardContent>
      </Card>
    </Stack>
  )
}
