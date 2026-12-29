/**
 * Dialog components for the orders plugin.
 *
 * Owns the template editor (`TemplateDialog`) and its nested draft-item editor
 * (`TemplateDraftItemEditor`) and library-file picker
 * (`TemplateLibraryFilePickerDialog`), the order editor (`EditOrderDialog`), and
 * the order-create dialog (`OrderDialog`) with its per-copy filament color picker
 * (`OrderColorPickerModal`). These compose the pure transforms from
 * `../ordersViewHelpers`, the template-draft state helpers from
 * `../templateDraft`, and shared web primitives.
 *
 * These are extracted from `OrdersView.tsx` unchanged; behavior, props, and
 * markup are preserved.
 */
import { FieldHelperText } from '../../../components/HelperText'
import { useTagFilter } from '../../../hooks/useTagFilter'
import { useDeferredValue, useEffect, useMemo, useState } from 'react'
import {
  Accordion,
  AccordionDetails,
  AccordionGroup,
  AccordionSummary,
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  FormControl,
  FormLabel,
  IconButton,
  Input,
  ModalClose,
  ModalDialog,
  Option,
  Select,
  Sheet,
  Stack,
  Textarea,
  Typography
} from '@mui/joy'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import DeleteRoundedIcon from '@mui/icons-material/DeleteRounded'
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import FolderOpenRoundedIcon from '@mui/icons-material/FolderOpenRounded'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import KeyboardArrowDownRoundedIcon from '@mui/icons-material/KeyboardArrowDownRounded'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import type {
  LibraryBrowseResponse,
  LibraryFile,
  LibraryFolder,
  Order,
  OrderCreateInput,
  OrderTemplate,
  OrderTemplateCreateInput,
  OrderTemplateUpdateInput,
  OrderUpdateInput,
  ThreeMfProjectFilament,
  ThreeMfIndex
} from '@printstream/shared'
import { isDirectPrintableFileName } from '@printstream/shared'
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '../../../lib/apiClient'
import { formatLibraryFileName } from '../../../lib/libraryDisplay'
import { BackAwareModal as Modal } from '../../../components/BackAwareModal'
import { DialogSection } from '../../../components/DialogSection'
import { EmptyState } from '../../../components/EmptyState'
import { LibraryBreadcrumb, LibraryBreadcrumbRow } from '../../../components/LibraryBreadcrumb'
import { LibraryPickerEmptyState } from '../../../components/LibraryPickerEmptyState'
import { OverflowTooltipText } from '../../../components/OverflowTooltipText'
import { ScrollableDialogBody, ScrollableModalDialog } from '../../../components/ScrollableDialog'
import { LibraryBrowser, LibraryFileRow, type LibrarySort, type LibraryViewMode } from '../../../components/LibraryBrowser'
import { DirectoryPrimaryToolbar } from '../../../components/DirectoryToolbar'
import { LibraryMetadataFilters } from '../../../components/library/LibraryMetadataFilters'
import { PaginatedLibraryBrowser } from '../../../components/library/PaginatedLibraryBrowser'
import { libraryFacetsEmpty, useLibraryFilters } from '../../../hooks/useLibraryFilters'
import { libraryGroupOptions, type LibraryGroupBy } from '../../../lib/libraryDirectory'
import {
  LIBRARY_PAGE_SIZE_OPTIONS,
  librarySortOptions,
  parseLibraryGroup
} from '../../../lib/libraryViewHelpers'
import { parseLibrarySort, parseLibraryViewMode } from '../../../lib/printersViewHelpers'
import { useLocalStorageState } from '../../../hooks/useLocalStorageState'
import { LibraryPlatePreview } from '../../../components/LibraryPlateSelect'
import { ProgressSpinner } from '../../../components/ProgressSpinner'
import { useTr } from '../../../localization/i18n'
import { ColorSwatchPicker } from '../../../components/ColorSwatchPicker'
import { isUnslicedThreeMfFile } from '../../../lib/libraryFileTags'
import { buildLibraryBreadcrumb, fromBridgeFolderId, isBridgeFolderId, toBridgeFolderId } from '../../../lib/libraryNavigation'
import {
  addTemplateDraftItemPlate,
  createEmptyTemplateDraftItem,
  createDefaultTemplateDraftVariant,
  createEmptyTemplateDraftVariant,
  flattenTemplateDraftVariants,
  getTemplateDraftItemQuantity,
  getTemplateDraftItemTotalQuantity,
  groupTemplateVariants,
  pickTemplateDraftItemFile,
  removeTemplateDraftItemPlate,
  renameTemplateDraftItemPlate,
  setIndexedTemplateDraftItemPlateQuantity,
  setTemplateDraftItemPlateQuantity,
  startTemplateDraftItemPlates,
  type TemplateDraftItem,
  type TemplateDraftVariant
} from '../templateDraft'
import {
  buildOrderPrintFilamentOverrides,
  buildSelectedOrderVariantSelections,
  buildSelectedTemplatePrints,
  buildTemplatePrintProjectFilaments,
  buildTemplatePrintVariantCopyKey,
  countTemplateVariantCopies,
  createInitialOrderVariantQuantities,
  describeProjectFilamentColorOptions,
  formatProjectFilamentColorLabel,
  formatTemplateDraftPlateSummary,
  mergeProjectFilamentDrafts,
  normalizeProjectFilamentDraft,
  resolveProjectFilamentColorOptions,
  toColorPickerValue,
  updateProjectFilamentDraft,
  type SelectedTemplatePrintWithFilaments
} from '../ordersViewHelpers'
import { libraryGroupKey, librarySortKey, libraryViewModeKey } from '../../../lib/storageKeys'
import { filamentColorSwatchesForDisplay } from '../../../lib/filamentColor'

/** The plates of a library file's current version, shared by the picker and the item editor. */
function libraryPlatesQueryOptions(libraryFileId: string) {
  return queryOptions({
    queryKey: ['library-plates', libraryFileId],
    queryFn: ({ signal }) => apiFetch<ThreeMfIndex>(`/api/library/${libraryFileId}/plates`, { signal }),
    staleTime: 60_000
  })
}

export function TemplateDialog({
  files,
  template,
  onClose,
  onSaved
}: {
  files: LibraryFile[]
  template: OrderTemplate | null
  onClose: () => void
  onSaved: () => void
}) {
  const { tr } = useTr()
  const queryClient = useQueryClient()
  const isEditing = Boolean(template)
  const [name, setName] = useState(template?.name ?? '')
  const [code, setCode] = useState(template?.code ?? '')
  const [description, setDescription] = useState(template?.description ?? '')
  const [notesTemplate, setNotesTemplate] = useState(template?.notesTemplate ?? '')
  const [variants, setVariants] = useState<TemplateDraftVariant[]>(() => (
    template ? groupTemplateVariants(template.variants) : [createDefaultTemplateDraftVariant()]
  ))
  const [expandedVariantIndex, setExpandedVariantIndex] = useState<number | null>(0)
  // `files` covers only what saved templates and orders use, so files picked here are kept too;
  // without them a file chosen a moment ago would be labelled missing.
  const [pickedFiles, setPickedFiles] = useState<LibraryFile[]>([])
  const knownFiles = useMemo(() => [...files, ...pickedFiles], [files, pickedFiles])
  const [error, setError] = useState<string | null>(null)
  const flattenedVariants = flattenTemplateDraftVariants(variants)
  const hasBlankVariantNames = variants.some((variant) => !variant.name.trim())
  const hasIncompleteItems = variants.some((variant) => variant.items.some((item) => !item.libraryFileId))
  const hasItemsWithoutQuantities = variants.some((variant) => variant.items.some((item) => item.libraryFileId && getTemplateDraftItemTotalQuantity(item) === 0))
  const hasEmptyVariants = flattenedVariants.some((variant) => variant.items.length === 0)

  const save = useMutation({
    mutationFn: (body: OrderTemplateCreateInput | OrderTemplateUpdateInput) => {
      if (template) {
        return apiFetch(`/api/plugins/orders/templates/${template.id}`, { method: 'PATCH', body })
      }
      return apiFetch('/api/plugins/orders/templates', { method: 'POST', body })
    },
    onSuccess: onSaved,
    onError: (mutationError) => setError((mutationError as Error).message)
  })

  const updateVariant = (index: number, next: Partial<TemplateDraftVariant>) => {
    setVariants((current) => current.map((variant, variantIndex) => (variantIndex === index ? { ...variant, ...next } : variant)))
  }

  /** Update one item wherever it now sits, so a change that lands late cannot undo newer edits. */
  const updateItemById = (itemId: string, update: (item: TemplateDraftItem) => TemplateDraftItem) => {
    setVariants((current) => current.map((variant) => ({
      ...variant,
      items: variant.items.map((item) => (item.id === itemId ? update(item) : item))
    })))
  }

  /** Switch an item to a picked file, then choose its starting plate once the file's plates load. */
  const pickItemFile = async (itemId: string, file: LibraryFile) => {
    setPickedFiles((current) => [...current.filter((entry) => entry.id !== file.id), file])
    updateItemById(itemId, (item) => pickTemplateDraftItemFile(item, file))

    // The query cache already reports a failed read. Plates loaded earlier are what the editor goes
    // on listing, so they decide here too; with none, it falls back to typed plate numbers.
    const platesOptions = libraryPlatesQueryOptions(file.id)
    const index = await queryClient.fetchQuery(platesOptions)
      .catch(() => queryClient.getQueryData(platesOptions.queryKey))
    const plateIndexes = index?.plates.map((plate) => plate.index) ?? []
    updateItemById(itemId, (item) => startTemplateDraftItemPlates(item, file.id, plateIndexes))
  }

  const updateVariantItems = (variantIndex: number, nextItems: TemplateDraftItem[]) => {
    setVariants((current) => current.map((variant, currentIndex) => (
      currentIndex === variantIndex
        ? { ...variant, items: nextItems }
        : variant
    )))
  }

  return (
    <Modal open onClose={onClose}>
      <ScrollableModalDialog sx={{ width: { xs: '100%', md: 920 } }}>
        <ModalClose />
        <Typography level="h4">{isEditing ? tr('orders.template-dialog.edit-title') : tr('orders.routes.new-template')}</Typography>
        <ScrollableDialogBody sx={{ mt: 1.5, p: 0 }}>
          <Stack spacing={2} sx={{ minWidth: 0 }}>
            <DialogSection title={tr('orders.template-dialog.details')}>
              <Stack spacing={1.25}>
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.25}>
                  <FormControl sx={{ flex: 1 }}>
                    <FormLabel>{tr('orders.template-dialog.name')}</FormLabel>
                    <Input value={name} onChange={(event) => setName(event.target.value)} />
                  </FormControl>
                  <FormControl sx={{ width: { xs: '100%', sm: 180 } }}>
                    <FormLabel>{tr('orders.template-dialog.code')}</FormLabel>
                    <Input value={code} onChange={(event) => setCode(event.target.value)} />
                  </FormControl>
                </Stack>

                <FormControl>
                  <FormLabel>{tr('orders.template-dialog.description')}</FormLabel>
                  <Textarea minRows={2} value={description} onChange={(event) => setDescription(event.target.value)} />
                </FormControl>

                <FormControl>
                  <FormLabel>{tr('orders.cards.default-notes')}</FormLabel>
                  <Textarea minRows={3} value={notesTemplate} onChange={(event) => setNotesTemplate(event.target.value)} />
                </FormControl>
              </Stack>
            </DialogSection>

            <DialogSection title={tr('orders.template-dialog.variants')}>
              <Stack spacing={1}>
                <AccordionGroup sx={{ gap: 1 }}>
                  {variants.map((variant, variantIndex) => {
                    const variantCopyCount = variant.items.reduce((sum, item) => sum + getTemplateDraftItemTotalQuantity(item), 0)
                    return (
                      <Accordion
                        key={variant.id}
                        expanded={expandedVariantIndex === variantIndex}
                        onChange={(_event, expanded) => setExpandedVariantIndex(expanded ? variantIndex : null)}
                      >
                        <AccordionSummary indicator={<KeyboardArrowDownRoundedIcon />}>
                          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} justifyContent="space-between" alignItems={{ xs: 'stretch', sm: 'center' }} sx={{ width: '100%', pr: 1 }}>
                            <Typography level="title-sm">{variant.name.trim() || tr('orders.template-dialog.variant-numbered', { number: variantIndex + 1 })}</Typography>
                            <Stack direction="row" spacing={0.75} sx={{ flexWrap: 'wrap' }}>
                              <Chip size="sm" variant="soft">{tr('orders.template-dialog.print-count', { count: variant.items.length })}</Chip>
                              <Chip size="sm" variant="soft">{tr('orders.cards.copy-count', { count: variantCopyCount })}</Chip>
                            </Stack>
                          </Stack>
                        </AccordionSummary>
                        <AccordionDetails>
                          <Stack spacing={1.25}>
                            <Stack direction={{ xs: 'column', md: 'row' }} spacing={1} alignItems={{ xs: 'stretch', md: 'flex-end' }}>
                              <FormControl sx={{ flex: 1 }}>
                                <FormLabel>{tr('orders.template-dialog.variant-name')}</FormLabel>
                                <Input
                                  value={variant.name}
                                  onChange={(event) => updateVariant(variantIndex, { name: event.target.value })}
                                />
                              </FormControl>
                              <Box sx={{ display: 'flex', justifyContent: { xs: 'flex-end', md: 'flex-end' } }}>
                                <IconButton
                                  color="danger"
                                  variant="plain"
                                  disabled={variants.length <= 1}
                                  onClick={() => {
                                    setVariants((current) => current.filter((_value, index) => index !== variantIndex))
                                    setExpandedVariantIndex((current) => {
                                      if (current == null) return current
                                      if (current === variantIndex) return Math.max(0, variantIndex - 1)
                                      return current > variantIndex ? current - 1 : current
                                    })
                                  }}
                                >
                                  <DeleteRoundedIcon />
                                </IconButton>
                              </Box>
                            </Stack>

                            <Stack spacing={1}>
                              {variant.items.map((item, itemIndex) => (
                                <TemplateDraftItemEditor
                                  key={item.id}
                                  item={item}
                                  files={knownFiles}
                                  onPickFile={(file) => void pickItemFile(item.id, file)}
                                  onChange={(next) => updateVariantItems(
                                    variantIndex,
                                    variant.items.map((currentItem, currentIndex) => (
                                      currentIndex === itemIndex
                                        ? { ...currentItem, ...next }
                                        : currentItem
                                    ))
                                  )}
                                  onRemove={() => updateVariantItems(
                                    variantIndex,
                                    variant.items.filter((_value, currentIndex) => currentIndex !== itemIndex)
                                  )}
                                  canRemove={variant.items.length > 1}
                                />
                              ))}

                              <Box sx={{ display: 'flex', justifyContent: 'flex-start' }}>
                                <Button
                                  size="sm"
                                  variant="soft"
                                  startDecorator={<AddRoundedIcon />}
                                  onClick={() => updateVariantItems(variantIndex, [...variant.items, createEmptyTemplateDraftItem()])}
                                >
                                  {tr('orders.template-dialog.add-print')}
                                </Button>
                              </Box>
                            </Stack>
                          </Stack>
                        </AccordionDetails>
                      </Accordion>
                    )
                  })}
                </AccordionGroup>

                <Box sx={{ display: 'flex', justifyContent: 'flex-start' }}>
                  <Button
                    size="sm"
                    variant="soft"
                    startDecorator={<AddRoundedIcon />}
                    // Both updates are issued from here rather than one from inside the other's
                    // updater: a setState called during an updater runs at whatever point React
                    // chooses to evaluate it, which is not a guarantee to build on.
                    onClick={() => {
                      setVariants((current) => [...current, createEmptyTemplateDraftVariant(tr('orders.template-dialog.variant-numbered', { number: current.length + 1 }))])
                      setExpandedVariantIndex(variants.length)
                    }}
                  >
                    {tr('orders.template-dialog.add-variant')}
                  </Button>
                </Box>
              </Stack>
            </DialogSection>

            {error && <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>{error}</Alert>}
          </Stack>
        </ScrollableDialogBody>

        <Stack direction="row" spacing={1} justifyContent="flex-end" sx={{ pt: 1 }}>
          <Button variant="plain" onClick={onClose}>{tr('common.cancel')}</Button>
          <Button
            disabled={!name.trim() || hasBlankVariantNames || hasIncompleteItems || hasItemsWithoutQuantities || flattenedVariants.length === 0 || hasEmptyVariants}
            loading={save.isPending}
            onClick={() => save.mutate({
              name,
              code: code || null,
              description: description || null,
              notesTemplate: notesTemplate || null,
              variants: flattenedVariants
            })}
          >
            {isEditing ? tr('orders.template-dialog.save') : tr('orders.template-dialog.create')}
          </Button>
        </Stack>
      </ScrollableModalDialog>
    </Modal>
  )
}

export function EditOrderDialog({
  order,
  onClose,
  onSaved,
  pending
}: {
  order: Order
  onClose: () => void
  onSaved: (body: OrderUpdateInput) => void
  pending: boolean
}) {
  const { tr } = useTr()
  const [name, setName] = useState(order.name)
  const [notes, setNotes] = useState(order.notes ?? '')

  return (
    <Modal open onClose={onClose}>
      <ModalDialog sx={{ maxWidth: 560, width: '100%' }}>
        <ModalClose />
        <Typography level="h4">{tr('orders.edit-dialog.title')}</Typography>
        <Stack spacing={1.5}>
          <FormControl>
            <FormLabel>{tr('orders.edit-dialog.order-name')}</FormLabel>
            <Input value={name} onChange={(event) => setName(event.target.value)} />
          </FormControl>
          <FormControl>
            <FormLabel>{tr('orders.item-editor.notes')}</FormLabel>
            <Textarea minRows={4} value={notes} onChange={(event) => setNotes(event.target.value)} />
          </FormControl>
        </Stack>

        <Stack direction="row" spacing={1} justifyContent="flex-end">
          <Button variant="plain" onClick={onClose}>{tr('common.cancel')}</Button>
          <Button
            loading={pending}
            disabled={!name.trim()}
            onClick={() => onSaved({
              name,
              notes: notes || null
            })}
          >
            {tr('orders.edit-dialog.save')}
          </Button>
        </Stack>
      </ModalDialog>
    </Modal>
  )
}

export function TemplateDraftItemEditor({
  item,
  files,
  onChange,
  onPickFile,
  onRemove,
  canRemove
}: {
  item: TemplateDraftItem
  files: LibraryFile[]
  onChange: (next: Partial<TemplateDraftItem>) => void
  onPickFile: (file: LibraryFile) => void
  onRemove: () => void
  canRemove: boolean
}) {
  const { tr } = useTr()
  const [pickerOpen, setPickerOpen] = useState(false)
  const platesQuery = useQuery({
    ...libraryPlatesQueryOptions(item.libraryFileId),
    enabled: Boolean(item.libraryFileId)
  })

  const plates = useMemo(
    () => platesQuery.data?.plates ?? [],
    [platesQuery.data]
  )
  const selectedFile = item.libraryFileId
    ? files.find((file) => file.id === item.libraryFileId) ?? null
    : null
  const selectedFileLabel = item.libraryFileName
    ? formatLibraryFileName(item.libraryFileName)
    : tr('orders.item-editor.no-file')
  const hasIndexedPlates = item.libraryFileId && plates.length > 0

  return (
    <>
      <Sheet variant="outlined" sx={{ p: 1.25, borderRadius: 'md', minWidth: 0, overflow: 'hidden' }}>
        <Stack spacing={1} sx={{ minWidth: 0 }}>
          <FormControl sx={{ flex: 1 }}>
            <FormLabel>{tr('orders.item-editor.library-file')}</FormLabel>
            {selectedFile ? (
              <Sheet variant="soft" sx={{ p: 1, borderRadius: 'md', minWidth: 0 }}>
                <Stack direction={{ xs: 'column', md: 'row' }} spacing={1} alignItems={{ xs: 'stretch', md: 'center' }} sx={{ minWidth: 0 }}>
                  <Box sx={{ minWidth: 0, flex: 1 }}>
                    <LibraryFileRow
                      file={selectedFile}
                      onClick={() => setPickerOpen(true)}
                      hideMetadataTags
                    />
                  </Box>
                  <Box sx={{ display: 'flex', justifyContent: { xs: 'flex-start', md: 'flex-end' }, flexShrink: 0 }}>
                    <Button size="sm" variant="soft" onClick={() => setPickerOpen(true)}>
                      {tr('orders.item-editor.change-file')}
                    </Button>
                  </Box>
                </Stack>
              </Sheet>
            ) : (
              <Sheet variant="soft" sx={{ p: 1.25, borderRadius: 'md' }}>
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} justifyContent="space-between" alignItems={{ xs: 'stretch', sm: 'center' }}>
                  <Box sx={{ minWidth: 0 }}>
                    <Typography level="body-sm">{selectedFileLabel}</Typography>
                    <Typography level="body-xs" textColor="text.tertiary">
                      {item.libraryFileName
                        ? tr('orders.item-editor.file-missing')
                        : tr('orders.item-editor.browse-hint')}
                    </Typography>
                  </Box>
                  <Button size="sm" variant="soft" onClick={() => setPickerOpen(true)}>
                    {item.libraryFileId ? tr('orders.item-editor.change-file') : tr('orders.item-editor.browse-library')}
                  </Button>
                </Stack>
              </Sheet>
            )}
          </FormControl>

          <Stack spacing={1} sx={{ minWidth: 0 }}>
            <FormControl sx={{ flex: 1, minWidth: 0 }}>
              {!item.libraryFileId ? (
                <>
                  <FormLabel>{tr('orders.item-editor.plates')}</FormLabel>
                  <Sheet variant="soft" sx={{ p: 1.25, borderRadius: 'md' }}>
                    <Typography level="body-sm">{tr('orders.item-editor.choose-file-first')}</Typography>
                    <FieldHelperText>
                      {tr('orders.item-editor.plates-after-pick')}
                    </FieldHelperText>
                      </Sheet>
                </>
              ) : platesQuery.isLoading ? (
                <>
                  <FormLabel>{tr('orders.item-editor.plates')}</FormLabel>
                  <ProgressSpinner size="sm" />
                </>
              ) : hasIndexedPlates ? (
                <>
                  <FormLabel>{tr('orders.item-editor.plates')}</FormLabel>
                  <Stack spacing={0.75}>
                    {plates.map((plate) => (
                      <Sheet key={plate.index} variant="soft" sx={{ p: 1, borderRadius: 'md' }}>
                        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ xs: 'stretch', sm: 'center' }}>
                          <Box sx={{ flex: 1, minWidth: 0 }}>
                            <LibraryPlatePreview
                              fileId={item.libraryFileId}
                              plate={plate}
                              size={56}
                              noWrap={false}
                              subtitleFallback={formatTemplateDraftPlateSummary(plate)}
                            />
                          </Box>
                          <FormControl sx={{ width: { xs: '100%', sm: 180 }, alignSelf: { xs: 'stretch', sm: 'flex-end' } }}>
                            <FormLabel>{tr('orders.item-editor.qty')}</FormLabel>
                            <Input
                              type="number"
                              value={String(getTemplateDraftItemQuantity(item, plate.index))}
                              onChange={(event) => onChange({
                                plateQuantities: setIndexedTemplateDraftItemPlateQuantity(
                                  item,
                                  plate.index,
                                  Number(event.target.value) || 0,
                                  plates.map((entry) => entry.index)
                                ).plateQuantities
                              })}
                            />
                          </FormControl>
                        </Stack>
                      </Sheet>
                    ))}
                  </Stack>
                  <FieldHelperText>
                    {tr('orders.item-editor.quantity-hint')}
                  </FieldHelperText>
                </>
              ) : (
                <>
                  <Stack direction="row" spacing={1} justifyContent="space-between" alignItems="center">
                    <FormLabel sx={{ mb: 0 }}>{tr('orders.item-editor.plates')}</FormLabel>
                    <Button
                      size="sm"
                      variant="plain"
                      startDecorator={<AddRoundedIcon />}
                      onClick={() => onChange({ plateQuantities: addTemplateDraftItemPlate(item).plateQuantities })}
                    >
                      {tr('orders.item-editor.add-plate')}
                    </Button>
                  </Stack>
                  <Stack spacing={0.75}>
                    {item.plateQuantities.map((entry, entryIndex) => (
                      <Sheet key={`${entry.plate}:${entryIndex}`} variant="soft" sx={{ p: 1, borderRadius: 'md' }}>
                        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ xs: 'stretch', sm: 'flex-end' }}>
                          <FormControl sx={{ flex: 1, minWidth: 0 }}>
                            <FormLabel>{tr('library.plate.label')}</FormLabel>
                            <Input
                              type="number"
                              value={String(entry.plate)}
                              onChange={(event) => onChange({
                                plateQuantities: renameTemplateDraftItemPlate(
                                  item,
                                  entry.plate,
                                  Number(event.target.value) || 1
                                ).plateQuantities
                              })}
                            />
                          </FormControl>
                          <FormControl sx={{ width: { xs: '100%', sm: 180 }, alignSelf: { xs: 'stretch', sm: 'flex-end' } }}>
                            <FormLabel>{tr('orders.item-editor.qty')}</FormLabel>
                            <Input
                              type="number"
                              value={String(entry.quantity)}
                              onChange={(event) => onChange({
                                plateQuantities: setTemplateDraftItemPlateQuantity(
                                  item,
                                  entry.plate,
                                  Number(event.target.value) || 0
                                ).plateQuantities
                              })}
                            />
                          </FormControl>
                          <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
                            <IconButton
                              color="danger"
                              variant="plain"
                              disabled={item.plateQuantities.length <= 1}
                              onClick={() => onChange({
                                plateQuantities: removeTemplateDraftItemPlate(item, entry.plate).plateQuantities
                              })}
                            >
                              <DeleteRoundedIcon />
                            </IconButton>
                          </Box>
                        </Stack>
                      </Sheet>
                    ))}
                  </Stack>
                </>
              )}
            </FormControl>
          </Stack>

          <FormControl>
            <FormLabel>{tr('orders.item-editor.notes')}</FormLabel>
            <Input value={item.notes} onChange={(event) => onChange({ notes: event.target.value })} />
          </FormControl>

          <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
            <IconButton color="danger" variant="plain" disabled={!canRemove} onClick={onRemove}>
              <DeleteRoundedIcon />
            </IconButton>
          </Box>
        </Stack>
      </Sheet>

      {pickerOpen && (
        <TemplateLibraryFilePickerDialog
          files={files}
          selectedFileId={item.libraryFileId}
          onClose={() => setPickerOpen(false)}
          onPick={(file) => {
            onPickFile(file)
            setPickerOpen(false)
          }}
        />
      )}
    </>
  )
}

export function TemplateLibraryFilePickerDialog({
  files,
  selectedFileId,
  onClose,
  onPick
}: {
  files: LibraryFile[]
  selectedFileId: string
  onClose: () => void
  onPick: (file: LibraryFile) => void
}) {
  const { tr } = useTr()
  const selectedFile = selectedFileId ? files.find((file) => file.id === selectedFileId) ?? null : null
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(selectedFile?.folderId ?? null)
  const [bridgeId, setBridgeId] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const deferredSearch = useDeferredValue(search)
  // Share the global library view keys so the picker matches the Library page
  // and the other file pickers across opens.
  const [viewMode, setViewMode] = useLocalStorageState<LibraryViewMode>(libraryViewModeKey, 'list', parseLibraryViewMode, String)
  const [sort, setSort] = useLocalStorageState<LibrarySort>(librarySortKey, { key: 'name', dir: 'asc' }, parseLibrarySort)
  const [group, setGroup] = useLocalStorageState<LibraryGroupBy>(libraryGroupKey, 'none', parseLibraryGroup, String)
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const tagFilter = useTagFilter('file', 'library')
  const browseQuery = useQuery<LibraryBrowseResponse>({
    queryKey: ['library-browse', 'orders-picker', currentFolderId ?? 'root', bridgeId ?? 'none', favoritesOnly, tagFilter.value],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams()
      if (tagFilter.value.length) params.set('tagIds', tagFilter.value.join(','))
      if (currentFolderId) params.set('folderId', currentFolderId)
      if (bridgeId) params.set('bridgeId', bridgeId)
      if (favoritesOnly) params.set('favoritesOnly', 'true')
      const search = params.toString()
      return apiFetch<LibraryBrowseResponse>(`/api/library/browse${search ? `?${search}` : ''}`, { signal })
    },
    staleTime: 60_000
  })
  const browseData = browseQuery.data
  const resolvedBridgeId = browseData?.activeBridgeId ?? bridgeId
  const foldersQuery = useQuery<{ folders: LibraryFolder[] }>({
    queryKey: ['library-folders', 'orders-picker', resolvedBridgeId ?? 'none'],
    queryFn: () => {
      const params = new URLSearchParams()
      if (resolvedBridgeId) params.set('bridgeId', resolvedBridgeId)
      const search = params.toString()
      return apiFetch<{ folders: LibraryFolder[] }>(`/api/library/folders${search ? `?${search}` : ''}`)
    },
    staleTime: 60_000
  })
  const bridgeRootMode = browseData?.mode === 'bridge-root'
  const bridgeEntries = useMemo(() => browseData?.bridgeEntries ?? [], [browseData?.bridgeEntries])
  const bridgeFolders = useMemo(
    () => bridgeEntries.map((bridge) => ({ id: toBridgeFolderId(bridge.id), name: bridge.name, parentId: null } satisfies LibraryFolder)),
    [bridgeEntries]
  )

  const allFolders = useMemo(
    () => foldersQuery.data?.folders ?? [],
    [foldersQuery.data?.folders]
  )
  const childFolders = useMemo(
    () => bridgeRootMode ? bridgeFolders : (browseData?.folders ?? []),
    [bridgeFolders, bridgeRootMode, browseData?.folders]
  )
  const visibleFiles = useMemo(
    () => browseData?.files ?? [],
    [browseData?.files]
  )
  const filters = useLibraryFilters({ tagFilter,
    visibleFiles,
    childFolders,
    currentFolderId,
    requestedBridgeId: resolvedBridgeId,
    deferredSearch,
    sort,
    favoritesOnly
  })
  const activeBridgeName = resolvedBridgeId ? bridgeEntries.find((bridge) => bridge.id === resolvedBridgeId)?.name ?? null : null
  const breadcrumb = useMemo(
    () => buildLibraryBreadcrumb(allFolders, currentFolderId, resolvedBridgeId, activeBridgeName, {
      showRoot: bridgeEntries.length !== 1
    }),
    [activeBridgeName, allFolders, bridgeEntries.length, currentFolderId, resolvedBridgeId]
  )
  /**
   * Single entry point for folder moves (browser rows/tiles and the breadcrumb alike).
   * The search is cleared on every move, matching the Library page: a term left standing
   * keeps filtering the destination's children, so entering a folder that only matched by
   * name lands the user in an apparently empty folder.
   */
  const navigateToFolder = (folderEntryId: string | null) => {
    setSearch('')
    if (folderEntryId === null) {
      setCurrentFolderId(null)
      setBridgeId(null)
      return
    }
    if (isBridgeFolderId(folderEntryId)) {
      setBridgeId(fromBridgeFolderId(folderEntryId))
      setCurrentFolderId(null)
      return
    }
    setCurrentFolderId(folderEntryId)
  }

  const pickerError = (browseQuery.error ?? foldersQuery.error) as Error | undefined

  return (
    <Modal open onClose={onClose}>
      <ScrollableModalDialog sx={{ width: { xs: '100%', md: 920 } }}>
        <ModalClose />
        <Typography level="h4">{tr('orders.file-picker.title')}</Typography>
        <ScrollableDialogBody sx={{ mt: 1.5, p: 0 }}>
          <Stack spacing={2} sx={{ minHeight: 420, minWidth: 0 }}>
            <Typography level="body-sm" textColor="text.secondary">
              {tr('orders.file-picker.description')}
            </Typography>
            <DialogSection
              title={tr('printer.picker.location')}
              summary={selectedFile ? tr('orders.file-picker.current-selection', { name: formatLibraryFileName(selectedFile.name) }) : undefined}
            >
              <Stack spacing={1.25}>
                {bridgeRootMode && (
                  <Alert color="neutral" variant="outlined" startDecorator={<InfoOutlinedIcon />}>
                    {tr('orders.file-picker.select-source')}
                  </Alert>
                )}

                <LibraryBreadcrumbRow favoritesOnly={favoritesOnly} onFavoritesOnlyChange={setFavoritesOnly}>
                  <LibraryBreadcrumb
                    crumbs={breadcrumb}
                    onNavigate={navigateToFolder}
                  />
                </LibraryBreadcrumbRow>

                {pickerError && <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>{pickerError.message}</Alert>}
              </Stack>
            </DialogSection>

            <DialogSection title={tr('printer.picker.files')}>
              <Stack spacing={1}>
                <DirectoryPrimaryToolbar
                  pinnable={false}
                  searchValue={search}
                  onSearchChange={setSearch}
                  searchPlaceholder={tr('library.toolbar.search-placeholder')}
                  searchAriaLabel={tr('library.toolbar.search-label')}
                  filters={{
                    activeCount: filters.activeMetadataFilterCount,
                    onClear: filters.clearMetadataFilters,
                    clearDisabled: filters.activeMetadataFilterCount === 0,
                    disabled: libraryFacetsEmpty(filters),
                    children: <LibraryMetadataFilters filters={filters} />
                  }}
                  grouping={{ value: group, options: libraryGroupOptions(), onChange: setGroup }}
                  pageSizeValue={filters.pageSize}
                  pageSizeOptions={LIBRARY_PAGE_SIZE_OPTIONS.map((value) => ({ value, label: tr('common.per-page', { count: value }) }))}
                  onPageSizeChange={(value) => filters.setPageSize(value as (typeof LIBRARY_PAGE_SIZE_OPTIONS)[number])}
                  pageSizeAriaLabel={tr('common.items-per-page')}
                  pageSizeRenderValue={(value) => tr('common.per-page', { count: value })}
                  sortValue={sort.key}
                  sortOptions={librarySortOptions()}
                  onSortValueChange={(key) => setSort({ ...sort, key })}
                  sortDirection={sort.dir}
                  onSortDirectionChange={(dir) => setSort({ ...sort, dir })}
                  sortAriaLabel={tr('library.toolbar.sort-label')}
                  viewMode={viewMode}
                  onViewModeChange={setViewMode}
                />

                <PaginatedLibraryBrowser
                  group={group}
                  sort={sort}
                  filteredFolders={filters.filteredFolders}
                  filteredFiles={filters.filteredFiles}
                  filteredItemCount={filters.filteredItemCount}
                  pagedFolders={filters.pagedFolders}
                  pagedFiles={filters.pagedFiles}
                  pagination={{
                    showingLabel: filters.showingLabel,
                    currentPage: filters.currentPage,
                    pageCount: filters.pageCount,
                    onPageChange: filters.setPage
                  }}
                  emptyState={
                    favoritesOnly
                      ? <LibraryPickerEmptyState favoritesOnly />
                      : (
                          <EmptyState
                            icon={<FolderOpenRoundedIcon />}
                            title={bridgeRootMode ? tr('library.empty.no-bridges-title') : currentFolderId ? tr('library.empty.folder-title') : tr('orders.file-picker.empty-library-title')}
                            description={
                              bridgeRootMode
                                ? tr('printer.picker.connect-bridge-to-browse')
                                : currentFolderId
                                ? tr('orders.file-picker.empty-folder-description')
                                : tr('orders.file-picker.empty-library-description')
                            }
                          />
                        )
                  }
                  renderBrowser={(folders, files, emptyStateNode) => (
                    <LibraryBrowser
                      folders={folders}
                      files={files}
                      viewMode={viewMode}
                      sort={sort}
                      surfaceStyle="dialog"
                      emptyState={emptyStateNode}
                      onFolderOpen={(folder) => navigateToFolder(folder.id)}
                      onFilePick={onPick}
                      isFilePickable={(file) => isDirectPrintableFileName(file.name) || isUnslicedThreeMfFile(file)}
                      getFileDisabledReason={(file) => (
                        isDirectPrintableFileName(file.name) || isUnslicedThreeMfFile(file)
                          ? null
                          : tr('orders.file-picker.unsupported-file')
                      )}
                    />
                  )}
                />
              </Stack>
            </DialogSection>
          </Stack>
        </ScrollableDialogBody>

        <Stack direction="row" spacing={1} justifyContent="flex-end" sx={{ pt: 1 }}>
          <Button variant="plain" onClick={onClose}>{tr('common.cancel')}</Button>
        </Stack>
      </ScrollableModalDialog>
    </Modal>
  )
}

export function OrderDialog({
  templates,
  initialTemplateId,
  onClose,
  onSaved
}: {
  templates: OrderTemplate[]
  initialTemplateId: string
  onClose: () => void
  onSaved: () => void
}) {
  const { tr } = useTr()
  const initialTemplate = templates.find((template) => template.id === initialTemplateId) ?? templates[0] ?? null
  const [templateId, setTemplateId] = useState(initialTemplate?.id ?? '')
  const [name, setName] = useState('')
  const [notes, setNotes] = useState(initialTemplate?.notesTemplate ?? '')
  const [variantQuantities, setVariantQuantities] = useState<Record<string, number>>(() => createInitialOrderVariantQuantities(initialTemplate))
  const [printFilamentOverrides, setPrintFilamentOverrides] = useState<Record<string, ThreeMfProjectFilament[]>>({})
  const [colorPickerTarget, setColorPickerTarget] = useState<{
    templatePrintId: string
    variantCopyIndex: number
    filamentId: number
  } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const selectedTemplate = templates.find((template) => template.id === templateId) ?? null
  const selectedVariants = buildSelectedOrderVariantSelections(selectedTemplate, variantQuantities)
  const requiresVariantSelection = (selectedTemplate?.variants.length ?? 0) > 1
  const selectedTemplatePrints = useMemo(
    () => buildSelectedTemplatePrints(selectedTemplate, variantQuantities),
    [selectedTemplate, variantQuantities]
  )
  const selectedTemplatePrintFileIds = useMemo(
    () => Array.from(new Set(
      selectedTemplatePrints.flatMap(({ item }) => item.libraryFileId && item.fileAvailable ? [item.libraryFileId] : [])
    )).sort(),
    [selectedTemplatePrints]
  )
  const templateFileIndexesQuery = useQuery<Record<string, ThreeMfIndex>>({
    queryKey: ['orders', 'template-filaments', selectedTemplate?.id ?? null, selectedTemplatePrintFileIds],
    queryFn: async ({ signal }) => Object.fromEntries(
      await Promise.all(
        selectedTemplatePrintFileIds.map(async (fileId) => [
          fileId,
          await apiFetch<ThreeMfIndex>(`/api/library/${fileId}/plates`, { signal })
        ] as const)
      )
    ),
    enabled: selectedTemplatePrintFileIds.length > 0,
    staleTime: 60_000
  })
  const selectedTemplatePrintFilaments = useMemo<SelectedTemplatePrintWithFilaments[]>(
    () => selectedTemplatePrints.map((templatePrint) => {
      const fileIndex = templatePrint.item.libraryFileId
        ? templateFileIndexesQuery.data?.[templatePrint.item.libraryFileId]
        : undefined

      return {
        ...templatePrint,
        plateInfo: fileIndex?.plates.find((entry) => entry.index === templatePrint.item.plate),
        projectFilaments: buildTemplatePrintProjectFilaments(templatePrint.item, fileIndex)
      }
    }).filter((templatePrint) => templatePrint.projectFilaments.length > 0),
    [selectedTemplatePrints, templateFileIndexesQuery.data]
  )
  const selectedOrderPrintFilamentOverrides = useMemo(
    () => buildOrderPrintFilamentOverrides(selectedTemplatePrintFilaments, printFilamentOverrides),
    [printFilamentOverrides, selectedTemplatePrintFilaments]
  )
  const isFilamentMappingLoading = selectedTemplatePrintFileIds.length > 0 && templateFileIndexesQuery.isLoading
  const filamentMappingError = templateFileIndexesQuery.error as Error | null

  useEffect(() => {
    setPrintFilamentOverrides((current) => {
      const next: Record<string, ThreeMfProjectFilament[]> = {}
      for (const templatePrint of selectedTemplatePrintFilaments) {
        for (let variantCopyIndex = 0; variantCopyIndex < templatePrint.variantQuantity; variantCopyIndex += 1) {
          const copyKey = buildTemplatePrintVariantCopyKey(templatePrint.item.id, variantCopyIndex)
          next[copyKey] = mergeProjectFilamentDrafts(
            templatePrint.projectFilaments,
            current[copyKey]
          )
        }
      }
      return next
    })
  }, [selectedTemplatePrintFilaments])

  const activeColorPickerTarget = useMemo(() => {
    if (!colorPickerTarget) return null
    const templatePrint = selectedTemplatePrintFilaments.find((entry) => entry.item.id === colorPickerTarget.templatePrintId)
    if (!templatePrint) return null
    const sourceFilament = templatePrint.projectFilaments.find((entry) => entry.id === colorPickerTarget.filamentId)
    if (!sourceFilament) return null
    const copyKey = buildTemplatePrintVariantCopyKey(templatePrint.item.id, colorPickerTarget.variantCopyIndex)
    const selectedFilament = printFilamentOverrides[copyKey]?.find((entry) => entry.id === sourceFilament.id)
      ?? sourceFilament

    return {
      templatePrint,
      copyKey,
      variantCopyIndex: colorPickerTarget.variantCopyIndex,
      sourceFilament,
      selectedFilament
    }
  }, [colorPickerTarget, printFilamentOverrides, selectedTemplatePrintFilaments])

  const save = useMutation({
    mutationFn: (body: OrderCreateInput) => apiFetch('/api/plugins/orders/orders', { method: 'POST', body }),
    onSuccess: onSaved,
    onError: (mutationError) => setError((mutationError as Error).message)
  })

  return (
    <>
      <Modal open onClose={onClose}>
      <ScrollableModalDialog sx={{ width: { xs: '100%', sm: 560 } }}>
        <ModalClose />
        <Typography level="h4">{tr('orders.view.new-order')}</Typography>
        <ScrollableDialogBody sx={{ mt: 1.5, p: 0 }}>
          <Stack spacing={2}>
          <DialogSection title={tr('orders.order-dialog.details')}>
            <Stack spacing={1.25}>
              <FormControl>
                <FormLabel>{tr('orders.shared.template')}</FormLabel>
                <Select
                  value={templateId || null}
                  onChange={(_event, value) => {
                    const nextTemplate = templates.find((template) => template.id === value) ?? null
                    setTemplateId(value ?? '')
                    setNotes(nextTemplate?.notesTemplate ?? '')
                    setVariantQuantities(createInitialOrderVariantQuantities(nextTemplate))
                    setPrintFilamentOverrides({})
                    setColorPickerTarget(null)
                  }}
                >
                  {templates.map((template) => (
                    <Option key={template.id} value={template.id}>{template.name}</Option>
                  ))}
                </Select>
              </FormControl>
              <FormControl>
                <FormLabel>{tr('orders.edit-dialog.order-name')}</FormLabel>
                <Input value={name} onChange={(event) => setName(event.target.value)} />
              </FormControl>
              <FormControl>
                <FormLabel>{tr('orders.item-editor.notes')}</FormLabel>
                <Textarea minRows={4} value={notes} onChange={(event) => setNotes(event.target.value)} />
              </FormControl>
            </Stack>
          </DialogSection>

          {requiresVariantSelection && selectedTemplate && (
            <DialogSection
              title={tr('orders.template-dialog.variants')}
              description={tr('orders.order-dialog.variants-description')}
            >
              <Stack spacing={1}>
                {selectedTemplate.variants.map((variant) => {
                  const quantity = variantQuantities[variant.id] ?? 0
                  const selected = quantity > 0
                  return (
                    <Sheet key={variant.id} variant="outlined" sx={{ p: 1.25, borderRadius: 'md' }}>
                      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.25} alignItems={{ xs: 'stretch', sm: 'center' }}>
                        <Box sx={{ flex: 1, minWidth: 0 }}>
                          <Stack direction="row" spacing={1} alignItems="center">
                            <Checkbox
                              checked={selected}
                              onChange={(_event) => setVariantQuantities((current) => {
                                const currentQuantity = current[variant.id] ?? 0
                                return {
                                  ...current,
                                  [variant.id]: currentQuantity > 0 ? 0 : 1
                                }
                              })}
                            />
                            <Box sx={{ minWidth: 0 }}>
                              <Typography level="title-sm">{variant.name}</Typography>
                              <Typography level="body-xs" textColor="text.tertiary">
                                {tr('orders.order-dialog.plate-groups', { count: variant.items.length })} · {tr('orders.order-dialog.copies-per-selection', { count: countTemplateVariantCopies(variant) })}
                              </Typography>
                            </Box>
                          </Stack>
                        </Box>
                        <FormControl sx={{ width: { xs: '100%', sm: 120 } }}>
                          <FormLabel>{tr('orders.item-editor.qty')}</FormLabel>
                          <Input
                            type="number"
                            disabled={!selected}
                            value={selected ? String(quantity) : ''}
                            onChange={(event) => setVariantQuantities((current) => ({
                              ...current,
                              [variant.id]: Math.max(0, Math.trunc(Number(event.target.value) || 0))
                            }))}
                          />
                        </FormControl>
                      </Stack>
                    </Sheet>
                  )
                })}
              </Stack>
            </DialogSection>
          )}

          {selectedTemplatePrints.length > 0 && (
            <DialogSection
              title={tr('orders.order-dialog.color-mapping')}
              description={tr('orders.order-dialog.color-mapping-description')}
            >
              <Stack spacing={1}>
                {isFilamentMappingLoading && (
                  <Typography level="body-sm" textColor="text.tertiary">
                    {tr('orders.order-dialog.loading-materials')}
                  </Typography>
                )}

                {!isFilamentMappingLoading && filamentMappingError && (
                  <Alert color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
                    {filamentMappingError.message}
                  </Alert>
                )}

                {!isFilamentMappingLoading && !filamentMappingError && selectedTemplatePrintFilaments.length === 0 && (
                  <Typography level="body-sm" textColor="text.tertiary">
                    {tr('orders.order-dialog.no-filament-metadata')}
                  </Typography>
                )}

                {!isFilamentMappingLoading && !filamentMappingError && selectedTemplatePrintFilaments.map((templatePrint) => (
                  <Sheet key={templatePrint.item.id} variant="outlined" sx={{ p: 1.25, borderRadius: 'md' }}>
                    <Stack spacing={1.25} sx={{ minWidth: 0 }}>
                      <Box sx={{ minWidth: 0 }}>
                        {templatePrint.item.libraryFileId ? (
                          <LibraryPlatePreview
                            fileId={templatePrint.item.libraryFileId}
                            plate={templatePrint.plateInfo}
                            size={56}
                            subtitleFallback={tr('orders.order-dialog.copies', { count: templatePrint.item.quantity * templatePrint.variantQuantity })}
                            noWrap={false}
                          />
                        ) : (
                          <Stack spacing={0.25}>
                            <Typography level="title-sm">{formatLibraryFileName(templatePrint.item.libraryFileName)}</Typography>
                            <Typography level="body-xs" textColor="text.tertiary">{tr('library.plate.number', { number: templatePrint.item.plate })}</Typography>
                          </Stack>
                        )}
                        <Typography level="body-xs" textColor="text.tertiary" sx={{ mt: 0.75 }}>
                          {templatePrint.variantName} · {tr('orders.order-dialog.copies', { count: templatePrint.item.quantity * templatePrint.variantQuantity })}
                        </Typography>
                      </Box>

                      <Box
                        sx={{
                          display: 'grid',
                          gap: 1,
                          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))',
                          minWidth: 0
                        }}
                      >
                        {Array.from({ length: templatePrint.variantQuantity }, (_unused, variantCopyIndex) => {
                          const copyKey = buildTemplatePrintVariantCopyKey(templatePrint.item.id, variantCopyIndex)

                          return (
                            <Stack key={copyKey} spacing={0.75} sx={{ minWidth: 0 }}>
                              {templatePrint.variantQuantity > 1 && (
                                <Typography level="body-xs" textColor="text.tertiary">
                                  {tr('orders.order-dialog.copy-numbered', { number: variantCopyIndex + 1 })}
                                </Typography>
                              )}

                              {templatePrint.projectFilaments.map((sourceFilament) => {
                                const selectedFilament = printFilamentOverrides[copyKey]?.find((filament) => filament.id === sourceFilament.id)
                                  ?? sourceFilament
                                const selectedColorLabel = formatProjectFilamentColorLabel(selectedFilament) ?? selectedFilament.color?.toUpperCase() ?? tr('orders.order-dialog.choose-color')
                                const hasCustomColor = (selectedFilament.color ?? null) !== (sourceFilament.color ?? null)

                                return (
                                  <Sheet key={`${copyKey}-${sourceFilament.id}`} variant="soft" sx={{ px: 1, py: 0.75, borderRadius: 'md' }}>
                                    <Stack direction="row" spacing={1} alignItems="center" justifyContent="space-between" sx={{ minWidth: 0 }}>
                                      <OverflowTooltipText
                                        level="body-xs"
                                        textColor="text.tertiary"
                                        noWrap
                                        sx={{ flex: '1 1 0', minWidth: 0 }}
                                        text={sourceFilament.filamentName?.trim() || sourceFilament.filamentType?.trim() || tr('orders.filament.numbered', { id: sourceFilament.id })}
                                      />
                                      <Button
                                        size="sm"
                                        variant={hasCustomColor ? 'soft' : 'outlined'}
                                        color={hasCustomColor ? 'primary' : 'neutral'}
                                        onClick={() => setColorPickerTarget({
                                          templatePrintId: templatePrint.item.id,
                                          variantCopyIndex,
                                          filamentId: sourceFilament.id
                                        })}
                                        sx={{ minWidth: { xs: 116, sm: 140 }, justifyContent: 'flex-start', flexShrink: 0 }}
                                        startDecorator={(
                                          <Box
                                            sx={{
                                              width: 14,
                                              height: 14,
                                              borderRadius: '50%',
                                              backgroundColor: selectedFilament.color ?? 'var(--joy-palette-neutral-700)',
                                              border: '1px solid var(--joy-palette-neutral-700)'
                                            }}
                                          />
                                        )}
                                      >
                                        {selectedColorLabel}
                                      </Button>
                                    </Stack>
                                  </Sheet>
                                )
                              })}
                            </Stack>
                          )
                        })}
                      </Box>
                    </Stack>
                  </Sheet>
                ))}
              </Stack>
            </DialogSection>
          )}

          {error && <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>{error}</Alert>}
          </Stack>
        </ScrollableDialogBody>

        <Stack direction="row" spacing={1} justifyContent="flex-end" sx={{ pt: 1 }}>
          <Button variant="plain" onClick={onClose}>{tr('common.cancel')}</Button>
          <Button
            loading={save.isPending}
            disabled={
              !name.trim()
              || (requiresVariantSelection && selectedVariants.length === 0)
              || isFilamentMappingLoading
              || filamentMappingError != null
            }
            onClick={() => save.mutate({
              templateId,
              name,
              notes: notes || null,
              printFilamentOverrides: selectedOrderPrintFilamentOverrides.length > 0
                ? selectedOrderPrintFilamentOverrides
                : undefined,
              variants: selectedVariants.length > 0 ? selectedVariants : undefined
            })}
          >
            {tr('orders.cards.create-order')}
          </Button>
        </Stack>
      </ScrollableModalDialog>
      </Modal>

      {activeColorPickerTarget && (
        <OrderColorPickerModal
          templatePrint={activeColorPickerTarget.templatePrint}
          variantCopyIndex={activeColorPickerTarget.variantCopyIndex}
          sourceFilament={activeColorPickerTarget.sourceFilament}
          selectedFilament={activeColorPickerTarget.selectedFilament}
          onClose={() => setColorPickerTarget(null)}
          onPick={(hex) => setPrintFilamentOverrides((current) => ({
            ...current,
            [activeColorPickerTarget.copyKey]: updateProjectFilamentDraft(
              current[activeColorPickerTarget.copyKey] ?? activeColorPickerTarget.templatePrint.projectFilaments,
              activeColorPickerTarget.sourceFilament.id,
              (filament) => ({
                ...filament,
                color: hex
              })
            )
          }))}
          onReset={() => {
            setPrintFilamentOverrides((current) => ({
              ...current,
              [activeColorPickerTarget.copyKey]: updateProjectFilamentDraft(
                current[activeColorPickerTarget.copyKey] ?? activeColorPickerTarget.templatePrint.projectFilaments,
                activeColorPickerTarget.sourceFilament.id,
                () => normalizeProjectFilamentDraft(activeColorPickerTarget.sourceFilament)
              )
            }))
            setColorPickerTarget(null)
          }}
        />
      )}
    </>
  )
}

export function OrderColorPickerModal({
  templatePrint,
  variantCopyIndex,
  sourceFilament,
  selectedFilament,
  onClose,
  onPick,
  onReset
}: {
  templatePrint: SelectedTemplatePrintWithFilaments
  variantCopyIndex: number
  sourceFilament: ThreeMfProjectFilament
  selectedFilament: ThreeMfProjectFilament
  onClose: () => void
  onPick: (hex: string) => void
  onReset: () => void
}) {
  const { tr } = useTr()
  const swatches = resolveProjectFilamentColorOptions(selectedFilament).swatches
  const selectedHex = toColorPickerValue(selectedFilament.color)
  const sourceColorLabel = formatProjectFilamentColorLabel(sourceFilament) ?? sourceFilament.color?.toUpperCase() ?? tr('orders.order-dialog.unspecified')
  const selectedColorLabel = formatProjectFilamentColorLabel(selectedFilament) ?? selectedFilament.color?.toUpperCase() ?? tr('orders.order-dialog.choose-color')

  return (
    <Modal open onClose={onClose}>
      <ScrollableModalDialog sx={{ width: { xs: '100%', sm: 420 } }}>
        <ModalClose />
        <Typography level="h4">{tr('orders.order-dialog.choose-color')}</Typography>
        <Typography level="body-sm" textColor="text.tertiary">
          {templatePrint.item.libraryFileName} · {tr('library.plate.number', { number: templatePrint.item.plate })}
          {templatePrint.variantQuantity > 1 ? ` · ${tr('orders.order-dialog.copy-numbered', { number: variantCopyIndex + 1 })}` : ''}
        </Typography>

        <ScrollableDialogBody sx={{ mt: 1.5, p: 0 }}>
          <Stack spacing={1.25}>
            <Sheet variant="soft" sx={{ p: 1.25, borderRadius: 'md' }}>
              <Stack spacing={0.75}>
                <Typography level="body-xs" textColor="text.tertiary">
                  {sourceFilament.filamentName?.trim() || sourceFilament.filamentType?.trim() || tr('orders.filament.numbered', { id: sourceFilament.id })}
                </Typography>
                <Stack direction="row" spacing={1} alignItems="center" sx={{ minWidth: 0 }}>
                  <Stack direction="row" spacing={0.75} alignItems="center" sx={{ flex: '1 1 0', minWidth: 0 }}>
                    <Box
                      sx={{
                        width: 18,
                        height: 18,
                        borderRadius: '50%',
                        backgroundColor: sourceFilament.color ?? 'var(--joy-palette-neutral-700)',
                        border: '1px solid var(--joy-palette-neutral-700)',
                        flexShrink: 0
                      }}
                    />
                    <Typography level="body-sm" noWrap>{sourceColorLabel}</Typography>
                  </Stack>
                  <Typography level="body-xs" textColor="text.tertiary">{tr('orders.order-dialog.color-to')}</Typography>
                  <Stack direction="row" spacing={0.75} alignItems="center" sx={{ flex: '1 1 0', minWidth: 0, justifyContent: 'flex-end' }}>
                    <Box
                      sx={{
                        width: 18,
                        height: 18,
                        borderRadius: '50%',
                        backgroundColor: selectedFilament.color ?? 'var(--joy-palette-neutral-700)',
                        border: '1px solid var(--joy-palette-neutral-700)',
                        flexShrink: 0
                      }}
                    />
                    <Typography level="body-sm" noWrap>{selectedColorLabel}</Typography>
                  </Stack>
                </Stack>
              </Stack>
            </Sheet>

            <Stack direction="row" spacing={1} alignItems="center">
              <Input
                size="sm"
                type="color"
                value={selectedHex}
                onChange={(event) => onPick(event.target.value)}
                sx={{ width: 56, '--Input-paddingInline': '0.25rem' }}
              />
              <Input
                size="sm"
                value={selectedFilament.color ?? ''}
                placeholder="#RRGGBB"
                onChange={(event) => onPick(event.target.value)}
                sx={{ flex: 1 }}
              />
            </Stack>

            <ColorSwatchPicker
              title={describeProjectFilamentColorOptions(selectedFilament)}
              swatches={filamentColorSwatchesForDisplay(swatches)}
              selectedHex={selectedHex}
              onPick={onPick}
            />
          </Stack>
        </ScrollableDialogBody>

        <Stack direction="row" spacing={1} justifyContent="space-between" sx={{ pt: 1 }}>
          <Button variant="plain" color="neutral" onClick={onReset}>{tr('orders.order-dialog.use-model-color')}</Button>
          <Stack direction="row" spacing={1}>
            <Button variant="plain" onClick={onClose}>{tr('common.done')}</Button>
          </Stack>
        </Stack>
      </ScrollableModalDialog>
    </Modal>
  )
}
