/**
 * The printer-card footer action bar: the split "Print" button (with its library/local-file menu,
 * plus whatever the `printers.print.menu` slot contributes) followed by the plugin/control actions,
 * which collapse into an overflow menu when the row runs out of width. This is the per-printer
 * Print control; the page-level one next to "Add printer" lives in `PrintersView` and offers the
 * same slot, so a new print source appears in both without either being special-cased.
 * Width measurement and the inline/overflow split are owned by
 * {@link useFooterActionOverflow}; this component only renders the live row and the hidden
 * measurement copy. Extracted from PrinterCard to keep the card body render-focused.
 */
import { Fragment, type MutableRefObject } from 'react'
import { Box, CardActions, CardOverflow, Divider, Dropdown, IconButton, ListItemDecorator, Menu, MenuButton, MenuItem } from '@mui/joy'
import PrintRoundedIcon from '@mui/icons-material/PrintRounded'
import FolderCopyRoundedIcon from '@mui/icons-material/FolderCopyRounded'
import UploadFileRoundedIcon from '@mui/icons-material/UploadFileRounded'
import type { Printer } from '@printstream/shared'
import { MoreVertIcon } from './PrinterGlyphs'
import { PluginSlot } from '../../plugin/PluginSlot'
import { SplitButton } from '../SplitButton'
import type { PrinterCardFooterAction } from './useFooterActionOverflow'
import { useTr } from '../../localization/i18n'

export interface PrinterCardFooterActionsProps {
  printer: Printer
  footerActions: PrinterCardFooterAction[]
  visibleFooterActions: PrinterCardFooterAction[]
  overflowFooterActions: PrinterCardFooterAction[]
  footerActionRowRef: MutableRefObject<HTMLDivElement | null>
  footerActionMeasureRootRef: MutableRefObject<HTMLDivElement | null>
  footerOverflowMenuMeasureRef: MutableRefObject<HTMLButtonElement | null>
  footerActionMeasureRefs: MutableRefObject<Record<string, HTMLDivElement | null>>
  canShowPrintAction: boolean
  canPrintFromPrinter: boolean
  printDisabledReason: string | null
  onPrint: (printer: Printer) => void
  onPrintLocal: (printer: Printer) => void
}

export function PrinterCardFooterActions({
  printer,
  footerActions,
  visibleFooterActions,
  overflowFooterActions,
  footerActionRowRef,
  footerActionMeasureRootRef,
  footerOverflowMenuMeasureRef,
  footerActionMeasureRefs,
  canShowPrintAction,
  canPrintFromPrinter,
  printDisabledReason,
  onPrint,
  onPrintLocal
}: PrinterCardFooterActionsProps) {
  const { tr } = useTr()
  return (
    <CardOverflow variant="plain">
      <Divider sx={{ mb: 0.5 }} inset="context" />
      <CardActions
        sx={{
          pt: { xs: 1, sm: 1.25 },
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 1
        }}
      >
        <Box
          aria-hidden
          ref={footerActionMeasureRootRef}
          sx={{
            position: 'absolute',
            visibility: 'hidden',
            pointerEvents: 'none',
            height: 0,
            overflow: 'hidden',
            whiteSpace: 'nowrap'
          }}
        >
          {footerActions.map((action) => (
            <Box
              key={`measure:${action.key}`}
              ref={(node) => {
                footerActionMeasureRefs.current[action.key] = node as HTMLDivElement | null
              }}
              sx={{ display: 'inline-flex', mr: 1 }}
            >
              {action.inline}
            </Box>
          ))}
          <IconButton ref={footerOverflowMenuMeasureRef} size="sm" variant="soft" color="neutral" aria-label={tr('printer.card.measure-footer-menu')}>
            <MoreVertIcon />
          </IconButton>
        </Box>
        <Box
          ref={footerActionRowRef}
          sx={{
            width: '100%',
            display: 'flex',
            flexWrap: 'nowrap',
            justifyContent: 'flex-start',
            alignItems: 'center',
            minWidth: 0,
            gap: 1,
              '& .printer-card-action:empty': {
                display: 'none'
              },
            '& .printer-card-action': {
              flexShrink: 0
            },
            '& .printer-card-fill-action': {
              flexShrink: 0
            },
            '& .printer-card-fill-action > .MuiButton-root': {
              width: '100%',
              whiteSpace: 'nowrap'
            },
            '@container printer-card (min-width: 310px) and (max-width: 340px)': {
              '& .printer-card-fill-action': {
                flex: '1 1 0',
                minWidth: 0
              }
            }
          }}
        >
          {canShowPrintAction && (
            <SplitButton
              label={tr('printer.print.button')}
              onClick={() => onPrint(printer)}
              ariaLabel={tr('printer.print.button-aria')}
              menuAriaLabel={tr('printer.print.more-options')}
              startDecorator={<PrintRoundedIcon />}
              size="sm"
              // Both halves gate together: every print path needs the plate clear
              // and no dispatch in flight. `printDisabledReason` is non-null exactly
              // when the gate fails (see PrinterCard).
              disabled={!canPrintFromPrinter}
              disabledReason={printDisabledReason ?? undefined}
            >
              {/* Decorated, not bare: this menu hosts a plugin slot, so its own items set
                  the icon gutter the contributions line up against. */}
              <MenuItem onClick={() => onPrint(printer)}>
                <ListItemDecorator><FolderCopyRoundedIcon /></ListItemDecorator>
                {tr('printer.print.from-library')}
              </MenuItem>
              <MenuItem onClick={() => onPrintLocal(printer)}>
                <ListItemDecorator><UploadFileRoundedIcon /></ListItemDecorator>
                {tr('printer.print.from-local-file')}
              </MenuItem>
              <PluginSlot name="printers.print.menu" context={{ printerId: printer.id }} />
            </SplitButton>
          )}
          {visibleFooterActions.map((action) => (
            <Box
              key={action.key}
              className={action.fill ? 'printer-card-action printer-card-fill-action' : 'printer-card-action'}
              sx={{ display: 'flex', minWidth: 0 }}
            >
              {action.inline}
            </Box>
          ))}
          {overflowFooterActions.length > 0 && (
            <Dropdown>
              <MenuButton
                slots={{ root: IconButton }}
                slotProps={{ root: { size: 'sm', variant: 'soft', color: 'neutral', 'aria-label': tr('printer.card.more-footer-actions') } }}
              >
                <MoreVertIcon />
              </MenuButton>
              <Menu size="sm" placement="bottom-end">
                {overflowFooterActions.map((action) => (
                  <Fragment key={action.key}>
                    {action.overflow}
                  </Fragment>
                ))}
              </Menu>
            </Dropdown>
          )}
        </Box>
      </CardActions>
    </CardOverflow>
  )
}
