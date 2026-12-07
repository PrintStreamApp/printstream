/**
 * A printer's name as an inline link to that printer's own page, styled as the
 * surrounding text so it can sit inside a sentence (job history, fault history,
 * the jobs page, order rows).
 */
import { Box } from '@mui/joy'
import type { SxProps } from '@mui/joy/styles/types'
import { useLocation, useNavigate } from 'react-router-dom'
import { buildWorkspacePath, parseWorkspacePathname } from '../lib/workspaceRoute'

/**
 * @param printerId The printer to open.
 * @param label The text to show, normally the printer's name.
 * @param onNavigate Replaces the default navigation, for hosts that open the
 *   printer some other way (a dialog, a callback that also closes a sheet).
 * @param sx Extra styles laid over the inline-text default, for a host that
 *   needs the name to read as a link rather than as part of its sentence.
 */
export function PrinterRouteButton({
  printerId,
  label,
  onNavigate,
  sx
}: {
  printerId: string
  label: string
  onNavigate?: (printerId: string) => void
  sx?: SxProps
}) {
  const navigate = useNavigate()
  const location = useLocation()
  const workspaceSlug = parseWorkspacePathname(location.pathname).workspaceSlug

  return (
    <Box
      component="button"
      type="button"
      onClick={() => {
        if (onNavigate) {
          onNavigate(printerId)
          return
        }
        if (workspaceSlug) navigate(buildWorkspacePath(workspaceSlug, `/printers/${printerId}`))
      }}
      sx={[
        {
          p: 0,
          border: 0,
          background: 'transparent',
          color: 'inherit',
          font: 'inherit',
          lineHeight: 'inherit',
          textAlign: 'inherit',
          cursor: 'pointer',
          verticalAlign: 'baseline',
          '&:hover, &:focus-visible': {
            color: 'var(--joy-palette-primary-200)'
          },
          '&:focus-visible': {
            outline: '2px solid var(--joy-palette-focusVisible)',
            outlineOffset: '2px',
            borderRadius: 'var(--joy-radius-xs)'
          }
        },
        ...(Array.isArray(sx) ? sx : [sx])
      ]}
    >
      {label}
    </Box>
  )
}
