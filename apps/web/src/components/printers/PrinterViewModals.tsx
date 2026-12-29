import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import { Box, Button, Chip, FormControl, FormLabel, Input, ModalClose, Option, Select, Sheet, Stack, Typography } from '@mui/joy'
import DragIndicatorRoundedIcon from '@mui/icons-material/DragIndicatorRounded'
import SaveRoundedIcon from '@mui/icons-material/SaveRounded'
import { HelperText } from '../HelperText'
import { ScrollableDialogBody, ScrollableModalDialog } from '../../components/ScrollableDialog'
import { type Printer, type PrinterView, type PrinterViewInput } from '@printstream/shared'
import { BackAwareModal as Modal } from '../../components/BackAwareModal'
import { DialogSection } from '../../components/DialogSection'
import { DefaultPrinterViewCard } from '../settings/DefaultPrinterViewCard'
import { PrinterCardContentSettingsFields } from './PrinterCardContentSettingsFields'
import { useTr } from '../../localization/i18n'
import { CARDS_PER_ROW_OPTIONS, moveListItem, updateViewCardContentSetting, clonePrinterViewInput, resetPrinterViewInput, normalizePrinterViewInput } from '../../lib/printersViewHelpers'

/**
 * Printer view configuration modals: reorder printers (PrinterSortModal) and
 * create/edit/delete a saved printer view (PrinterViewsModal). The per-card
 * content toggles render through the shared PrinterCardContentSettingsFields.
 */

export function PrinterSortModal({
  printers,
  submitting,
  error,
  onCancel,
  onSubmit
}: {
  printers: Printer[]
  submitting: boolean
  error: string | null
  onCancel: () => void
  onSubmit: (orderedIds: string[]) => void
}) {
  const { tr } = useTr()
  const [orderedPrinters, setOrderedPrinters] = useState(printers)
  const [dropTargetId, setDropTargetId] = useState<string | null>(null)
  const draggedPrinterIdRef = useRef<string | null>(null)

  useEffect(() => {
    setOrderedPrinters(printers)
  }, [printers])

  const applyDrop = useCallback((targetId: string) => {
    const draggedPrinterId = draggedPrinterIdRef.current
    if (!draggedPrinterId || draggedPrinterId === targetId) return
    setOrderedPrinters((current) => {
      const fromIndex = current.findIndex((printer) => printer.id === draggedPrinterId)
      const toIndex = current.findIndex((printer) => printer.id === targetId)
      if (fromIndex < 0 || toIndex < 0) return current
      return moveListItem(current, fromIndex, toIndex)
    })
  }, [])

  const endDrag = () => {
    draggedPrinterIdRef.current = null
    setDropTargetId(null)
  }

  const hasChanges = orderedPrinters.length !== printers.length
    || orderedPrinters.some((printer, index) => printer.id !== printers[index]?.id)

  return (
    <Modal open onClose={onCancel}>
      <ScrollableModalDialog sx={{ width: { xs: '100%', sm: 560 } }}>
        <ModalClose />
        <Typography level="h4">{tr('printer.view.sort-title')}</Typography>
        <Typography level="body-sm" textColor="text.tertiary" sx={{ mt: 0.5 }}>
          {tr('printer.view.sort-description')}
        </Typography>
        <ScrollableDialogBody sx={{ mt: 1.5, p: 0 }}>
          <Stack spacing={1}>
            {orderedPrinters.map((printer, index) => {
              const isDropTarget = dropTargetId === printer.id
              return (
                <Sheet
                  key={printer.id}
                  variant="soft"
                  draggable
                  onDragStart={(event: DragEvent<HTMLElement>) => {
                    draggedPrinterIdRef.current = printer.id
                    event.dataTransfer.effectAllowed = 'move'
                    event.dataTransfer.setData('text/plain', printer.id)
                  }}
                  onDragEnd={endDrag}
                  onDragOver={(event: DragEvent<HTMLElement>) => {
                    const draggedPrinterId = draggedPrinterIdRef.current
                    if (!draggedPrinterId || draggedPrinterId === printer.id) return
                    event.preventDefault()
                    event.dataTransfer.dropEffect = 'move'
                    setDropTargetId(printer.id)
                  }}
                  onDragLeave={() => {
                    setDropTargetId((current) => (current === printer.id ? null : current))
                  }}
                  onDrop={(event: DragEvent<HTMLElement>) => {
                    event.preventDefault()
                    applyDrop(printer.id)
                    endDrag()
                  }}
                  sx={{
                    px: 1.25,
                    py: 1,
                    borderRadius: 'md',
                    border: '1px solid',
                    borderColor: isDropTarget ? 'primary.500' : 'divider',
                    boxShadow: isDropTarget ? '0 0 0 1px var(--joy-palette-primary-500)' : 'none',
                    transition: 'border-color 120ms ease, box-shadow 120ms ease'
                  }}
                >
                  <Stack direction="row" spacing={1} alignItems="center">
                    <Chip size="sm" variant="soft" color="neutral">{index + 1}</Chip>
                    <Box
                      aria-hidden
                      sx={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'text.tertiary',
                        cursor: 'grab'
                      }}
                    >
                      <DragIndicatorRoundedIcon fontSize="small" />
                    </Box>
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                      <Typography level="title-sm" noWrap>{printer.name}</Typography>
                      <Typography level="body-xs" textColor="text.tertiary" noWrap>
                        {printer.model} · {printer.host}
                      </Typography>
                    </Box>
                  </Stack>
                </Sheet>
              )
            })}
            {error && <Typography color="danger" level="body-sm">{error}</Typography>}
          </Stack>
        </ScrollableDialogBody>
        <Stack direction="row" spacing={1} justifyContent="flex-end" sx={{ pt: 1 }}>
          <Button variant="plain" onClick={onCancel}>{tr('common.cancel')}</Button>
          <Button
            startDecorator={<SaveRoundedIcon />}
            loading={submitting}
            disabled={!hasChanges}
            onClick={() => onSubmit(orderedPrinters.map((printer) => printer.id))}
          >
            {tr('printer.view.save-order')}
          </Button>
        </Stack>
      </ScrollableModalDialog>
    </Modal>
  )
}

export function PrinterViewsModal({
  mode,
  activeView,
  currentViewLabel,
  currentState,
  submitting,
  error,
  onClose,
  onApplyDefault,
  onCreate,
  onUpdate,
  onDelete
}: {
  mode: 'settings' | 'create'
  activeView: PrinterView | null
  currentViewLabel: string
  currentState: PrinterViewInput
  submitting: boolean
  error: string | null
  onClose: () => void
  onApplyDefault: (input: PrinterViewInput) => void
  onCreate: (input: PrinterViewInput) => void
  onUpdate: (id: string, input: PrinterViewInput) => void
  onDelete: (id: string) => void
}) {
  const { tr } = useTr()
  const [formValues, setFormValues] = useState<PrinterViewInput>(() => clonePrinterViewInput(currentState))
  const editingView = mode === 'settings' ? activeView : null
  const isDefaultView = mode === 'settings' && editingView == null
  const isCreatingView = mode === 'create'
  const canSubmitView = !isCreatingView || formValues.name.trim().length > 0

  const submitView = () => {
    if (editingView) onUpdate(editingView.id, normalizePrinterViewInput(formValues))
    else if (isCreatingView) onCreate(normalizePrinterViewInput(formValues))
  }

  const handleFormSubmit = (event: React.FormEvent<HTMLDivElement>) => {
    event.preventDefault()
    if (!canSubmitView || submitting) return
    submitView()
  }

  return (
    <Modal open onClose={onClose}>
      <ScrollableModalDialog
        component="form"
        onSubmit={handleFormSubmit}
        sx={{
          width: { xs: '96vw', sm: 720 },
          maxWidth: '100%'
        }}
      >
        <ModalClose />
        <Typography level="h4">{isCreatingView ? tr('printer.view.new-view-title') : tr('printer.view.settings-title')}</Typography>
        <Typography level="body-sm" textColor="text.tertiary">
          {isCreatingView
            ? tr('printer.view.new-view-description')
            : tr('printer.view.settings-description', { name: currentViewLabel })}
        </Typography>

        <ScrollableDialogBody sx={{ mt: 1.5 }}>
          <Stack spacing={2}>
            <DialogSection
              title={isCreatingView ? tr('printer.view.view-section') : tr('printer.view.details-section')}
              description={isDefaultView ? tr('printer.view.overview-device-only') : undefined}
            >
              {isCreatingView || !isDefaultView ? (
                <FormControl>
                  <FormLabel>{tr('printer.view.name')}</FormLabel>
                  <Input
                    value={formValues.name}
                    onChange={(event) => setFormValues((current) => ({ ...current, name: event.target.value }))}
                  />
                </FormControl>
              ) : (
                <HelperText>
                  {tr('printer.view.overview-changes-device-only')}
                </HelperText>
              )}
            </DialogSection>

            <DialogSection title={tr('printer.view.layout-section')}>
              <FormControl sx={{ maxWidth: 280 }}>
                <FormLabel>{tr('printer.view.cards-per-row')}</FormLabel>
                <Select
                  value={formValues.cardsPerRow}
                  onChange={(_event, value) => value && setFormValues((current) => ({ ...current, cardsPerRow: value }))}
                >
                  {CARDS_PER_ROW_OPTIONS.map((value) => (
                    <Option key={`view-cards-${value}`} value={value}>{tr('printer.view.per-row', { count: value })}</Option>
                  ))}
                </Select>
              </FormControl>
            </DialogSection>

            <DialogSection
              title={tr('printer.view.card-content-section')}
              description={tr('printer.view.card-content-description')}
            >
              <PrinterCardContentSettingsFields
                value={formValues.cardContentSettings}
                onChange={(key, checked) => updateViewCardContentSetting(setFormValues, key, checked)}
              />
            </DialogSection>

            {error && <Typography color="danger" level="body-sm">{error}</Typography>}

            <DialogSection
              title={tr('printer.view.defaults-section')}
              description={tr('printer.view.defaults-description')}
            >
              <Stack
                direction="row"
                spacing={1}
                useFlexGap
                sx={{ flexWrap: 'wrap', justifyContent: 'flex-start' }}
              >
                <Button
                  type="button"
                  variant="plain"
                  color="neutral"
                  onClick={() => setFormValues((current) => {
                    // Only the dialog-owned fields reset here; sort/grouping/filters/printers
                    // are toolbar-owned and must survive (they pass through unchanged).
                    const defaults = resetPrinterViewInput(current)
                    return { ...current, cardsPerRow: defaults.cardsPerRow, cardContentSettings: defaults.cardContentSettings }
                  })}
                >
                  {tr('printer.view.reset-to-defaults')}
                </Button>
              </Stack>
            </DialogSection>

            {!isCreatingView && <DefaultPrinterViewCard />}
          </Stack>
        </ScrollableDialogBody>

        <Stack spacing={1} sx={{ mt: 2 }}>
          <Stack direction="row" spacing={1} justifyContent="space-between" alignItems="center">
            {editingView ? (
              <Button
                type="button"
                variant="soft"
                color="danger"
                loading={submitting}
                onClick={() => onDelete(editingView.id)}
              >
                {tr('common.delete')}
              </Button>
            ) : (
              <Box />
            )}
            <Stack
              direction="row"
              spacing={1}
              useFlexGap
              sx={{ flexWrap: 'wrap', justifyContent: 'flex-end', ml: 'auto' }}
            >
              <Button type="button" variant="plain" color="neutral" onClick={onClose}>{tr('common.cancel')}</Button>
              {isDefaultView && (
                <Button
                  type="button"
                  variant="soft"
                  color="neutral"
                  onClick={() => onApplyDefault(normalizePrinterViewInput(formValues))}
                >
                  {tr('common.apply')}
                </Button>
              )}
              {(editingView || isCreatingView) && (
                <Button
                  type="submit"
                  loading={submitting}
                  disabled={!canSubmitView}
                >
                  {editingView ? tr('printer.view.save-view') : tr('printer.view.create-view')}
                </Button>
              )}
            </Stack>
          </Stack>
        </Stack>
      </ScrollableModalDialog>
    </Modal>
  )
}
