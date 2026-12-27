/**
 * The printer-card attention line: a one-line, colour-coded summary of why a printer needs
 * attention (HMS warning vs. a more serious error), with an optional inline "clear error" button.
 * Extracted from PrinterCard to keep the card body render-focused.
 */
import { type RefObject } from 'react'
import { IconButton, Stack, Typography } from '@mui/joy'
import { OverflowTooltipText } from '../OverflowTooltipText'
import type { PrinterAttentionSummary } from '../../lib/printerProgressSummary'
import { useTr } from '../../localization/i18n'

export interface PrinterCardAttentionSummaryProps {
  text: string
  summary: PrinterAttentionSummary
  observeRef: RefObject<HTMLElement | null>
  clearing: boolean
  onClear?: () => void
}

export function PrinterCardAttentionSummary({
  text,
  summary,
  observeRef,
  clearing,
  onClear
}: PrinterCardAttentionSummaryProps) {
  const { tr } = useTr()
  return (
    <Stack direction="row" spacing={0.5} alignItems="center" sx={{ minWidth: 0 }}>
      <OverflowTooltipText
        level="body-xs"
        noWrap
        sx={{
          minWidth: 0,
          flex: 1,
          color: summary.kind !== 'deviceError'
            ? 'var(--joy-palette-warning-300)'
            : 'var(--joy-palette-danger-300)'
        }}
        text={text}
        observeRef={observeRef}
      />
      {onClear && summary.kind !== 'intentionalPause' && (
        <IconButton
          size="sm"
          variant="plain"
          color="danger"
          aria-label={tr('printer.card.clear-error')}
          disabled={clearing}
          onClick={onClear}
          sx={{ minHeight: 0, minWidth: 0, p: 0.25, flexShrink: 0 }}
        >
          ✕
        </IconButton>
      )}
    </Stack>
  )
}

/**
 * What to do about a spool that ran out on a printer that takes no load during a pause (H3C, P3C),
 * where every other printer's card offers Load filament. Its own line, wrapped in full: the summary
 * above is cut to one line, and a phone has no tooltip to read the rest of it.
 */
export function SpoolChangeAtPrinterNote() {
  const { tr } = useTr()
  return <Typography level="body-xs" textColor="text.secondary">{tr('printer.card.runout-change-at-printer')}</Typography>
}
