/**
 * Shared directory-toolbar controls reused across every browse surface (library,
 * jobs, printers, slicing profiles, plugin directories, etc.).
 *
 * `DirectoryPrimaryToolbar` is the primary row: search, optional select-all,
 * sort, grouping, filters, and page-size. When the row can't fit its controls
 * side by side (narrow viewport, phone, or `compactControls`),
 * sort/grouping/filters collapse into a single combined "options" dropdown.
 * The combined control's label gives way to its icon when it would truncate, and
 * a search end decorator can offer a compact form for when the placeholder would
 * (both measured with `useCompactFit`, so English keeps its labels where they fit).
 * The individual menus (`DirectoryFiltersMenu`,
 * `DirectoryGroupingMenu`, `DirectorySortMenu`, `DirectoryPageSizeMenu`) are also
 * exported for surfaces that compose their own layout.
 */
import { TagPicker } from './tags/TagPicker'
import type { TagFilter } from '../hooks/useTagFilter'
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown'
import CategoryRoundedIcon from '@mui/icons-material/CategoryRounded'
import CheckBoxOutlineBlankRoundedIcon from '@mui/icons-material/CheckBoxOutlineBlankRounded'
import CheckBoxRoundedIcon from '@mui/icons-material/CheckBoxRounded'
import FormatListNumberedRoundedIcon from '@mui/icons-material/FormatListNumberedRounded'
import IndeterminateCheckBoxRoundedIcon from '@mui/icons-material/IndeterminateCheckBoxRounded'
import PushPinOutlinedIcon from '@mui/icons-material/PushPinOutlined'
import PushPinRoundedIcon from '@mui/icons-material/PushPinRounded'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'
import SortRoundedIcon from '@mui/icons-material/SortRounded'
import TuneRoundedIcon from '@mui/icons-material/TuneRounded'
import {
  Box,
  Button,
  Divider,
  Dropdown,
  IconButton,
  Input,
  ListDivider,
  Menu,
  MenuButton,
  MenuItem,
  Option,
  Select,
  Stack,
  Tooltip,
  Typography
} from '@mui/joy'
import React, { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  type DirectorySortDirection,
  type DirectorySortOption,
  type DirectoryViewMode
} from './DirectoryControls'
import { ViewModeToggle } from './ViewModeToggle'
import { useMobileViewport } from './useMobileViewport'
import { useLocalStorageState } from '../hooks/useLocalStorageState'
import { hasNoTruncatedProbe, truncationProbeProps, useCompactFit } from '../hooks/useCompactFit'
import { directoryToolbarPinnedKeys } from '../lib/storageKeys'
import { useTr } from '../localization/i18n'

/**
 * Pin state persists per toolbar surface (like sort/grouping/page size), keyed by
 * the caller's `pinStorageKey`. Without a key it falls back to one shared flag.
 */
function parsePinned(raw: string): boolean | null {
  return raw === 'true' ? true : raw === 'false' ? false : null
}

type PageSizeOption<T extends string | number> = {
  value: T
  label: string
}

/**
 * Toolbar control sizing. The sort/grouping/filters/page-size controls are all
 * the same kind of dropdown button (leading icon + current value + chevron) and
 * the same compact size, bounded by a sensible min/max rather than stretched,
 * so the row reads as one consistent set.
 */
const TOOLBAR_CONTROL_SX = { minWidth: 130, maxWidth: 220 } as const
/** Content-width sizing for compact containers (modals) where the fixed min-width would wrap the row. */
const TOOLBAR_CONTROL_COMPACT_SX = { minWidth: 0, maxWidth: 200 } as const

/**
 * Truncating value label inside a toolbar dropdown button (value left, chevron right).
 *
 * `hiddenWhen` is a `useCompactFit` selector: given one, the label is that fit's truncation probe
 * and disappears while the compact form is shown, leaving the button's icon and chevron (its
 * aria-label still names it). Labels without it truncate as before.
 */
function ToolbarButtonLabel({ children, hiddenWhen }: { children: ReactNode, hiddenWhen?: string }) {
  return (
    <Box
      component="span"
      {...(hiddenWhen ? truncationProbeProps : null)}
      sx={{
        flex: 1,
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        textAlign: 'left',
        ...(hiddenWhen ? { [hiddenWhen]: { display: 'none' } } : null)
      }}
    >
      {children}
    </Box>
  )
}

/**
 * Whether `text`, set in `element`'s font, fits within `element`'s width. Measures with an
 * off-screen span because an input reports no overflow for its placeholder. Without layout (a
 * test DOM) the span measures 0 and the text counts as fitting.
 */
function textFitsElement(text: string, element: HTMLElement): boolean {
  const style = getComputedStyle(element)
  const probe = document.createElement('span')
  probe.textContent = text
  probe.style.position = 'absolute'
  probe.style.visibility = 'hidden'
  probe.style.whiteSpace = 'pre'
  probe.style.font = style.font
  probe.style.fontFamily = style.fontFamily
  probe.style.fontSize = style.fontSize
  probe.style.fontWeight = style.fontWeight
  probe.style.letterSpacing = style.letterSpacing
  document.body.appendChild(probe)
  const textWidth = probe.getBoundingClientRect().width
  probe.remove()
  return textWidth <= element.clientWidth + 1
}

/** Selectors a search end decorator uses to render its full and compact forms (see `searchEndDecorator`). */
export type SearchEndDecoratorFit = {
  /** Selector for styles applied while the placeholder would not fit beside the full decorator. */
  whenCompact: string
  /** Selector for styles applied while it does. */
  whenFull: string
}

/**
 * Shared outside-pointer close for the toolbar dropdown panels. Joy's Menu
 * dismisses on focus-out, which never fires when a panel holds non-focusable
 * regions (the filters form), so add an explicit outside-pointer close. The
 * disablePortal listboxes inside a panel render within the menu, so option
 * clicks count as inside and keep the panel open.
 */
function useToolbarDropdownClose(
  open: boolean,
  setOpen: (open: boolean) => void,
  buttonRef: React.RefObject<HTMLButtonElement>,
  menuRef: React.RefObject<HTMLDivElement>
) {
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (buttonRef.current?.contains(target) || menuRef.current?.contains(target)) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [open, setOpen, buttonRef, menuRef])
}

/**
 * The shared shell for every primary-toolbar dropdown control (sort, grouping,
 * filters, page size). An outlined neutral button shows a leading icon, the
 * current value, and a chevron, styled to read like the native printers
 * "View:" select, and opens an anchored panel. `variant="list"` is a plain
 * options menu; `variant="panel"` is a wider padded surface (the filters form),
 * which is allowed to overflow so nested `Select` listboxes are not clipped.
 *
 * Exported beyond this module for the 3MF editor's parameter-table column picker, which needs the
 * same control: a second implementation would drift on the z-index rule below, which is the
 * non-obvious part (the panel has to surface above a modal dialog).
 */
export function ToolbarMenuButton({
  icon,
  label,
  ariaLabel,
  disabled = false,
  variant = 'list',
  widthSx = TOOLBAR_CONTROL_SX,
  children
}: {
  icon: ReactNode
  label: ReactNode
  ariaLabel: string
  disabled?: boolean
  variant?: 'list' | 'panel'
  /** Width sizing for the trigger button (defaults to the standard control sizing). */
  widthSx?: typeof TOOLBAR_CONTROL_SX | typeof TOOLBAR_CONTROL_COMPACT_SX
  /** Panel content. Receives `close` so option clicks can dismiss the menu. */
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  useToolbarDropdownClose(open, setOpen, buttonRef, menuRef)

  // zIndex tooltip: the panel must surface above a modal dialog (the print picker);
  // the default popup z-index sits below modal.
  const menuSx = variant === 'panel'
    ? { p: 1.5, minWidth: 260, maxWidth: 'min(340px, 92vw)', overflow: 'visible', maxHeight: 'none', zIndex: (theme: { zIndex: { tooltip: number } }) => theme.zIndex.tooltip }
    : { minWidth: TOOLBAR_CONTROL_SX.minWidth, maxHeight: 'min(60vh, 420px)', overflow: 'auto', zIndex: (theme: { zIndex: { tooltip: number } }) => theme.zIndex.tooltip }

  return (
    <Dropdown open={open} onOpenChange={(_event, isOpen) => setOpen(isOpen)}>
      <MenuButton
        ref={buttonRef}
        slots={{ root: Button }}
        slotProps={{ root: {
          size: 'sm',
          variant: 'outlined',
          color: 'neutral',
          'aria-label': ariaLabel,
          startDecorator: icon,
          endDecorator: <ArrowDropDownIcon />,
          disabled,
          sx: widthSx
        } }}
      >
        <ToolbarButtonLabel>{label}</ToolbarButtonLabel>
      </MenuButton>
      <Menu ref={menuRef} placement="bottom-start" sx={menuSx}>
        {children(() => setOpen(false))}
      </Menu>
    </Dropdown>
  )
}

/**
 * A single-select option row for the list menus (sort, grouping, page size). The
 * current value is shown with Joy's `selected` highlight only, no checkmark.
 * Checkmarks are reserved for multi-select dropdowns (see {@link MultiSelectOption}),
 * where they signal that more than one value can be picked.
 */
function ToolbarOptionItem({
  selected,
  onClick,
  children
}: {
  selected: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <MenuItem selected={selected} onClick={onClick}>
      {children}
    </MenuItem>
  )
}

/** Grouping config for the toolbar (rendered as a button on desktop, a section on mobile). */
export type DirectoryGroupingConfig<G extends string> = {
  value: G
  options: ReadonlyArray<DirectoryGroupOption<G>>
  onChange: (value: G) => void
}

/** Filters config for the toolbar (a dropdown button on desktop, a section on mobile). */
export type DirectoryFiltersConfig = {
  activeCount?: number
  onClear?: () => void
  clearDisabled?: boolean
  disabled?: boolean
  /** The filter controls. `Select`s should set `slotProps={{ listbox: { disablePortal: true } }}`. */
  children: ReactNode
}

/** Optional selection-mode and select-all control for directories that support bulk actions. */
export type DirectorySelectionConfig = {
  active: boolean
  checked: boolean
  indeterminate?: boolean
  disabled?: boolean
  onActivate: () => void
  onChange: (selected: boolean) => void
  ariaLabel?: string
}

/**
 * Enters selection mode without selecting anything, then becomes the master
 * checkbox button once row checkboxes are visible.
 */
export function DirectorySelectionButton({
  selection,
  iconOnly
}: {
  selection: DirectorySelectionConfig
  iconOnly: boolean
}) {
  const { tr } = useTr()
  let label = tr('directory.toolbar.select')
  let icon = <CheckBoxOutlineBlankRoundedIcon />

  if (selection.active) {
    label = selection.checked ? tr('directory.toolbar.clear-all') : tr('directory.toolbar.select-all')
    if (selection.indeterminate) {
      icon = <IndeterminateCheckBoxRoundedIcon />
    } else if (selection.checked) {
      icon = <CheckBoxRoundedIcon />
    }
  }

  const handleClick = () => {
    if (!selection.active) {
      selection.onActivate()
      return
    }

    selection.onChange(!selection.checked)
  }

  if (iconOnly) {
    return (
      <Tooltip title={label}>
        <Button
          size="sm"
          variant="outlined"
          color="neutral"
          disabled={selection.disabled}
          aria-label={selection.ariaLabel ?? label}
          onClick={handleClick}
          sx={{ minWidth: 32, width: 32, px: 0, flexShrink: 0 }}
        >
          {icon}
        </Button>
      </Tooltip>
    )
  }

  return (
    <Button
      size="sm"
      variant="outlined"
      color="neutral"
      startDecorator={icon}
      disabled={selection.disabled}
      aria-label={selection.ariaLabel ?? (selection.active ? tr('directory.toolbar.select-all-results') : tr('directory.toolbar.select-results'))}
      onClick={handleClick}
      sx={{ flexShrink: 0 }}
    >
      {label}
    </Button>
  )
}

/** A `top` value for the pinned toolbar: one length, or a responsive record of them. */
export type ModalSafeStickyTop = number | string | Record<string, number | string>

export function DirectoryPrimaryToolbar<TSort extends string, TPageSize extends string | number, TGroup extends string = string>({
  searchValue,
  onSearchChange,
  searchPlaceholder,
  searchAriaLabel,
  searchEndDecorator,
  selection,
  filters: baseFilters,
  tagFilter,
  grouping,
  pageSizeValue,
  pageSizeOptions,
  onPageSizeChange,
  pageSizeAriaLabel,
  pageSizeRenderValue,
  sortValue,
  sortOptions,
  onSortValueChange,
  sortDirection,
  onSortDirectionChange,
  sortAriaLabel,
  viewMode,
  onViewModeChange,
  disableIconModeOnMobile = false,
  compactControls = false,
  pinnable = true,
  pinStorageKey,
  stickyTop,
  stickySurface
}: {
  searchValue: string
  onSearchChange: (value: string) => void
  searchPlaceholder: string
  searchAriaLabel: string
  /**
   * Offset the pinned toolbar sticks at, within ITS scroll container. Defaults to sitting below
   * the page's sticky tab nav, which is only correct on a page. A toolbar rendered inside its
   * own scroller (a dialog body) must pass its own offset, with the page value it pins ~86px
   * down from the top of that scroller, floating in the middle of the content.
   */
  stickyTop?: ModalSafeStickyTop
  /**
   * Solid background for the pinned toolbar. The default (blur only) is tuned for the page's
   * atmospheric gradient, where a fill reads as a dark band, but on a flat surface like a
   * dialog the blur is too weak and the scrolling rows show through the controls.
   */
  stickySurface?: string
  /**
   * Optional control rendered at the right end of the search field (e.g. a scope toggle). Pass a
   * function to get a compact form as well: it receives `useCompactFit` selectors, and the toolbar
   * switches to the compact form only while the placeholder would be truncated beside the full one
   * (a long translation, a phone). The function renders BOTH forms and hides one with the selectors.
   */
  searchEndDecorator?: ReactNode | ((fit: SearchEndDecoratorFit) => ReactNode)
  /** Opt-in selection button for directories whose result rows support selection. */
  selection?: DirectorySelectionConfig
  filters?: DirectoryFiltersConfig
  tagFilter?: TagFilter
  grouping?: DirectoryGroupingConfig<TGroup>
  pageSizeValue: TPageSize
  pageSizeOptions: ReadonlyArray<PageSizeOption<TPageSize>>
  onPageSizeChange: (value: TPageSize) => void
  pageSizeAriaLabel: string
  pageSizeRenderValue: (value: TPageSize) => string
  /**
   * Sort is optional AS A GROUP, like `filters` and `grouping`.
   *
   * A directory whose listing has nothing to order by (the slicing-presets
   * panel, whose rows come back in one fixed order) previously had to satisfy
   * these anyway, and did it with a one-option list and two no-op handlers, a
   * control the operator can open and change that does nothing at all. Omit
   * them and the sort button is not rendered.
   */
  sortValue?: TSort
  sortOptions?: ReadonlyArray<DirectorySortOption<TSort>>
  onSortValueChange?: (value: TSort) => void
  sortDirection?: DirectorySortDirection
  onSortDirectionChange?: (direction: DirectorySortDirection) => void
  sortAriaLabel?: string
  viewMode?: DirectoryViewMode
  onViewModeChange?: (mode: DirectoryViewMode) => void
  disableIconModeOnMobile?: boolean
  /**
   * Force the compact (phone-style) layout regardless of viewport: sort/grouping/
   * filters collapse into one combined dropdown and page size shows just the
   * number. Use inside a narrow container (e.g. a modal) so the second row fits on
   * one line instead of wrapping.
   */
  compactControls?: boolean
  /**
   * Show the pin control and allow the toolbar to stick while scrolling. Defaults
   * to true for page toolbars; pass false inside a modal/dialog, where the
   * page-oriented sticky offset would misplace it.
   */
  pinnable?: boolean
  /** Namespaces the persisted pin state so each view remembers its own pin (e.g. "library", "jobs.history"). */
  pinStorageKey?: string
}) {
  const { tr } = useTr()
  const filters: DirectoryFiltersConfig | undefined = tagFilter ? {
    ...baseFilters,
    activeCount: (baseFilters?.activeCount ?? 0) + Number(tagFilter.value.length > 0),
    disabled: false,
    clearDisabled: !tagFilter.value.length && (baseFilters?.clearDisabled ?? true),
    onClear: () => { baseFilters?.onClear?.(); tagFilter.clear() },
    children: <><TagPicker tags={tagFilter.tags} value={tagFilter.value} onChange={tagFilter.onChange} disabled={tagFilter.isPending} />{tagFilter.isError && <Typography color="danger" level="body-sm">{tr('directory.toolbar.tags-load-failed')}</Typography>}{baseFilters?.children}</>
  } : baseFilters
  const isMobile = useMobileViewport()
  const [pinned, setPinned] = useLocalStorageState<boolean>(
    directoryToolbarPinnedKeys.at(pinStorageKey ?? 'default'),
    false,
    parsePinned,
    String
  )
  const isPinned = pinnable && pinned
  const showViewModeToggle = viewMode != null && onViewModeChange != null && (!disableIconModeOnMobile || !isMobile)
  // Present only when the caller gave a real one to offer.
  const sortConfig = sortValue != null && sortOptions != null && onSortValueChange != null
    && sortDirection != null && onSortDirectionChange != null
    ? {
        value: sortValue,
        options: sortOptions,
        onChange: onSortValueChange,
        direction: sortDirection,
        onDirectionChange: onSortDirectionChange,
        ariaLabel: sortAriaLabel ?? tr('directory.toolbar.sort')
      }
    : null

  // Sort + grouping + filters collapse into one combined dropdown only when the row
  // is too narrow to show them as separate buttons (e.g. a tight modal); when there
  // is room they break back out. We measure the row's available width and compare it
  // against the width the separate controls need. Before the first measurement we
  // fall back to the caller's hint (mobile / compactControls) to avoid a flash.
  // This stays an estimate rather than a `useFittedLevel` ladder: combined and separate are
  // different components, not two styles of one, so the separate form cannot be measured while
  // the combined one is on screen. The row element comes from `controlsFit` below.
  const [rowWidth, setRowWidth] = useState<number | null>(null)

  // The search field's end decorator gets the same treatment against the placeholder: it switches
  // to its compact form only while the placeholder would truncate beside the full one. Only a
  // decorator that offers a compact form (a function) is measured at all.
  const searchDecoratorHasCompactForm = typeof searchEndDecorator === 'function'
  const searchFit = useCompactFit<HTMLDivElement>(searchPlaceholder, {
    enabled: searchDecoratorHasCompactForm,
    fits: (root) => {
      const input = root.querySelector('input')
      return input == null || textFitsElement(searchPlaceholder, input)
    }
  })
  const resolvedSearchEndDecorator = typeof searchEndDecorator === 'function'
    ? searchEndDecorator({ whenCompact: searchFit.whenCompact, whenFull: searchFit.whenFull })
    : searchEndDecorator

  const dropdownControlCount = (sortConfig != null ? 1 : 0) + (grouping != null ? 1 : 0) + (filters != null ? 1 : 0) + 1 /* page size */
  const controlCount = dropdownControlCount + (showViewModeToggle ? 1 : 0) + (selection ? 1 : 0)
  // Estimated width the separate controls need on one row (dropdowns ~150, view-mode
  // toggle ~84, 8px gaps, plus a small buffer so labels don't truncate).
  const selectionControlWidth = selection ? (isMobile ? 32 : 100) : 0
  const widthForSeparate = dropdownControlCount * 150 + (showViewModeToggle ? 84 : 0) + selectionControlWidth + 8 * Math.max(0, controlCount - 1) + 16
  const fitsSeparate = rowWidth == null ? !(isMobile || compactControls) : rowWidth >= widthForSeparate
  const combineControls = !fitsSeparate && (grouping != null || filters != null)
  // When combined the row is intentionally compact: stay on one line and shorten the
  // page-size label to just the number.
  const compact = combineControls

  // The combined control's label ("Sort & filter") gives way to its icon when it would truncate:
  // a half-word label reads worse than an icon whose aria-label names it. Measured, not keyed to a
  // breakpoint, so a label that fits (English on most phones) keeps showing.
  // The signature includes whether the controls are combined: that switch changes what has to fit
  // without changing the row's width, so the resize observer alone would miss it.
  const controlsFit = useCompactFit<HTMLDivElement>(
    `${tr('directory.toolbar.sort-and-filter')}|${combineControls}`,
    { fits: hasNoTruncatedProbe }
  )

  const rowElement = controlsFit.element
  useLayoutEffect(() => {
    if (!rowElement) return
    const measure = () => setRowWidth(rowElement.getBoundingClientRect().width)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(rowElement)
    return () => observer.disconnect()
  }, [rowElement])

  return (
    <Stack
      spacing={1}
      sx={isPinned
        ? {
            // Stick below the page's sticky tab nav (desktop) / safe-area inset (mobile).
            // No background colour, a solid/translucent fill reads as a dark band over the
            // page's atmospheric gradient. Just a backdrop blur: the smooth gradient is
            // virtually unchanged at rest (no visible band), while content scrolling
            // underneath is frosted rather than overlapping the controls sharply. The
            // controls are children, so they stay crisp on top of the blurred backdrop.
            position: 'sticky',
            top: stickyTop ?? { xs: 'calc(var(--app-top-inset, 0px) + 8px)', sm: 'calc(var(--app-top-inset, 0px) + 86px)' },
            zIndex: 19,
            ...(stickySurface ? { bgcolor: stickySurface } : null),
            backdropFilter: 'blur(14px) saturate(1.2)',
            WebkitBackdropFilter: 'blur(14px) saturate(1.2)'
          }
        : undefined}
    >
      {/* Row 1: search, full width. */}
      <Input
        {...(searchDecoratorHasCompactForm ? { ref: searchFit.ref, ...searchFit.fitProps } : null)}
        size="sm"
        value={searchValue}
        onChange={(event) => onSearchChange(event.target.value)}
        placeholder={searchPlaceholder}
        startDecorator={<SearchRoundedIcon />}
        endDecorator={resolvedSearchEndDecorator}
        slotProps={{ input: { 'aria-label': searchAriaLabel } }}
        sx={{ minWidth: 0 }}
      />

      {/* Row 2: sort, grouping, filters on the left; page size, view mode, then the
          pin toggle anchored to the right end. On phones sort/grouping/filters
          collapse into one combined dropdown. In compact mode the row stays on one
          line (nowrap) so a fit-content container (e.g. the print dialog) grows to
          fit it instead of wrapping the controls. */}
      <Box ref={controlsFit.ref} {...controlsFit.fitProps} sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: compact ? 'nowrap' : 'wrap', minWidth: 0 }}>
        {selection && (
          <DirectorySelectionButton selection={selection} iconOnly={isMobile} />
        )}
        {combineControls ? (
          <DirectoryControlsMenu
            sort={sortConfig}
            grouping={grouping}
            filters={filters}
            pinning={pinnable && isMobile ? { pinned, onChange: setPinned } : undefined}
            labelHiddenWhen={controlsFit.whenCompact}
            iconOnly={controlsFit.compact}
          />
        ) : (
          <>
            {sortConfig ? <DirectorySortMenu {...sortConfig} /> : null}
            {grouping && (
              <DirectoryGroupingMenu value={grouping.value} options={grouping.options} onChange={grouping.onChange} />
            )}
            {filters && (
              <DirectoryFiltersMenu activeCount={filters.activeCount} onClear={filters.onClear} clearDisabled={filters.clearDisabled} disabled={filters.disabled}>
                {filters.children}
              </DirectoryFiltersMenu>
            )}
          </>
        )}
        <Box sx={{ ml: 'auto', display: 'flex', gap: 1, alignItems: 'center', flexShrink: 0 }}>
          <DirectoryPageSizeMenu
            value={pageSizeValue}
            options={pageSizeOptions}
            onChange={onPageSizeChange}
            ariaLabel={pageSizeAriaLabel}
            renderValue={pageSizeRenderValue}
            compact={compact}
          />
          {showViewModeToggle && viewMode && onViewModeChange && (
            <ViewModeToggle viewMode={viewMode} onViewModeChange={onViewModeChange} />
          )}
          {pinnable && !(combineControls && isMobile) && (
            <Tooltip title={pinned ? tr('directory.toolbar.unpin') : tr('directory.toolbar.pin-tooltip')}>
              <IconButton
                size="sm"
                variant={pinned ? 'soft' : 'plain'}
                color={pinned ? 'primary' : 'neutral'}
                aria-label={pinned ? tr('directory.toolbar.unpin') : tr('directory.toolbar.pin')}
                aria-pressed={pinned}
                onClick={() => setPinned(!pinned)}
                sx={{ flexShrink: 0 }}
              >
                {pinned ? <PushPinRoundedIcon /> : <PushPinOutlinedIcon />}
              </IconButton>
            </Tooltip>
          )}
        </Box>
      </Box>
    </Stack>
  )
}

type DirectorySortConfig<T extends string> = {
  value: T
  options: ReadonlyArray<DirectorySortOption<T>>
  onChange: (value: T) => void
  direction: DirectorySortDirection
  onDirectionChange: (direction: DirectorySortDirection) => void
  ariaLabel: string
}

/**
 * Combined sort + grouping + filters dropdown used on phones, where the three
 * separate buttons would not fit. One button opens a panel with a Sort section
 * (field + direction), an optional Group section, and an optional Filters section
 * (the same filter controls, plus Clear).
 */
function DirectoryControlsMenu<TSort extends string, TGroup extends string>({
  sort,
  grouping,
  filters,
  pinning,
  labelHiddenWhen,
  iconOnly = false
}: {
  /** Absent when the directory has nothing to order by. */
  sort?: DirectorySortConfig<TSort> | null
  grouping?: DirectoryGroupingConfig<TGroup>
  filters?: DirectoryFiltersConfig
  pinning?: { pinned: boolean, onChange: (pinned: boolean) => void }
  /** The toolbar's `useCompactFit` selector: the label hides (icon and chevron stay) while it holds. */
  labelHiddenWhen?: string
  /** True while the label is hidden: the button then names itself in a tooltip. */
  iconOnly?: boolean
}) {
  const { tr } = useTr()
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  useToolbarDropdownClose(open, setOpen, buttonRef, menuRef)

  return (
    <Dropdown open={open} onOpenChange={(_event, isOpen) => setOpen(isOpen)}>
      {/* Always wrapped so the button is not remounted when the label hides; Joy shows nothing for
          an empty title, and the button's own aria-label wins over the one a title adds. */}
      <Tooltip title={iconOnly && !open ? tr('directory.toolbar.sort-and-filter') : ''} variant="soft">
        <MenuButton
          ref={buttonRef}
          // A direct prop, not a root slot prop, so it outranks the label the Tooltip would add.
          aria-label={tr('directory.toolbar.sort-group-filter-label')}
          slots={{ root: Button }}
          slotProps={{ root: {
            size: 'sm',
            variant: 'outlined',
            color: 'neutral',
            startDecorator: <TuneRoundedIcon />,
            endDecorator: <ArrowDropDownIcon />,
            // Icon-only, the control drops the shared minimum width so the space it frees goes to
            // the row instead of an empty button.
            sx: labelHiddenWhen
              ? { ...TOOLBAR_CONTROL_SX, [labelHiddenWhen]: { minWidth: 0, '--Button-gap': '0px' } }
              : TOOLBAR_CONTROL_SX
          } }}
        >
          <ToolbarButtonLabel hiddenWhen={labelHiddenWhen}>{tr('directory.toolbar.sort-and-filter')}</ToolbarButtonLabel>
        </MenuButton>
      </Tooltip>
      <Menu
        ref={menuRef}
        placement="bottom-start"
        sx={{ p: 1.5, minWidth: 260, maxWidth: 'min(340px, 92vw)', overflow: 'visible', maxHeight: 'none', zIndex: (theme) => theme.zIndex.tooltip }}
      >
        <Stack spacing={1.25} sx={{ minWidth: 0 }}>
          {sort && (
            <Stack spacing={0.5}>
              <Typography level="title-sm">{tr('directory.toolbar.sort')}</Typography>
              <Stack direction="row" spacing={1}>
                <Select<TSort>
                  size="sm"
                  value={sort.value}
                  onChange={(_event, value) => value && sort.onChange(value)}
                  slotProps={{ listbox: { disablePortal: true } }}
                  sx={{ flex: 1, minWidth: 0 }}
                >
                  {sort.options.map((option) => <Option key={option.value} value={option.value}>{option.label}</Option>)}
                </Select>
                <Tooltip title={sort.direction === 'asc' ? tr('directory.toolbar.ascending') : tr('directory.toolbar.descending')}>
                  <IconButton
                    size="sm"
                    variant="outlined"
                    color="neutral"
                    aria-label={sort.direction === 'asc' ? tr('directory.toolbar.sort-ascending-label') : tr('directory.toolbar.sort-descending-label')}
                    onClick={() => sort.onDirectionChange(sort.direction === 'asc' ? 'desc' : 'asc')}
                  >
                    <SortRoundedIcon style={{ transform: sort.direction === 'asc' ? 'scaleY(-1)' : undefined }} />
                  </IconButton>
                </Tooltip>
              </Stack>
            </Stack>
          )}
          {grouping && (
            <>
              <ListDivider sx={{ my: 0.25 }} />
              <Stack spacing={0.5}>
                <Typography level="title-sm">{tr('directory.toolbar.group')}</Typography>
                <Select<TGroup>
                  size="sm"
                  value={grouping.value}
                  onChange={(_event, value) => value && grouping.onChange(value)}
                  slotProps={{ listbox: { disablePortal: true } }}
                >
                  {grouping.options.map((option) => <Option key={option.value} value={option.value}>{option.label}</Option>)}
                </Select>
              </Stack>
            </>
          )}
          {filters && (
            <>
              <ListDivider sx={{ my: 0.25 }} />
              <Stack spacing={1}>
                <Typography level="title-sm">{tr('directory.toolbar.filters')}</Typography>
                {filters.children}
                {filters.onClear && (
                  <Button size="sm" variant="plain" color="neutral" onClick={filters.onClear} disabled={filters.clearDisabled} sx={{ alignSelf: 'flex-end' }}>
                    {tr('directory.toolbar.clear-filters')}
                  </Button>
                )}
              </Stack>
            </>
          )}
          {pinning && (
            <>
              <ListDivider sx={{ my: 0.25 }} />
              <Button
                size="sm"
                variant="plain"
                color="neutral"
                startDecorator={pinning.pinned ? <PushPinRoundedIcon /> : <PushPinOutlinedIcon />}
                onClick={() => {
                  pinning.onChange(!pinning.pinned)
                  setOpen(false)
                }}
                sx={{ justifyContent: 'flex-start' }}
              >
                {pinning.pinned ? tr('directory.toolbar.unpin') : tr('directory.toolbar.pin')}
              </Button>
            </>
          )}
        </Stack>
      </Menu>
    </Dropdown>
  )
}

/**
 * Filters as a dropdown button matching the other toolbar controls (a leading
 * tune icon, an active-count in the label, and a chevron). Opens a small panel
 * holding the filter controls plus an optional Clear action. This is the
 * **standard** directory-filters affordance: pass the structured `filters`
 * config to {@link DirectoryPrimaryToolbar}, or render this directly. Filter
 * `Select`s passed as children should set
 * `slotProps={{ listbox: { disablePortal: true } }}` so opening one doesn't
 * dismiss the panel (a portaled listbox reads as an outside click).
 */
export function DirectoryFiltersMenu({
  activeCount = 0,
  disabled = false,
  onClear,
  clearDisabled = false,
  children
}: {
  activeCount?: number
  disabled?: boolean
  onClear?: () => void
  clearDisabled?: boolean
  children: ReactNode
}) {
  const { tr } = useTr()
  return (
    <ToolbarMenuButton
      icon={<TuneRoundedIcon />}
      label={activeCount > 0 ? tr('directory.toolbar.filters-count', { count: activeCount }) : tr('directory.toolbar.filters')}
      ariaLabel={tr('directory.toolbar.filters')}
      disabled={disabled}
      variant="panel"
    >
      {() => (
        <Stack spacing={1.25} sx={{ minWidth: 0 }}>
          {children}
          {onClear && (
            <>
              <Divider sx={{ my: 0.25 }} />
              <Button
                size="sm"
                variant="plain"
                color="neutral"
                onClick={onClear}
                disabled={clearDisabled}
                sx={{ alignSelf: 'flex-end' }}
              >
                {tr('directory.toolbar.clear-filters')}
              </Button>
            </>
          )}
        </Stack>
      )}
    </ToolbarMenuButton>
  )
}

export type DirectoryGroupOption<T extends string> = {
  value: T
  label: string
}

/**
 * Grouping as a dropdown button (leading category icon + current group). The
 * panel lists the group options with a check on the active one.
 */
export function DirectoryGroupingMenu<T extends string>({
  value,
  options,
  onChange
}: {
  value: T
  options: ReadonlyArray<DirectoryGroupOption<T>>
  onChange: (value: T) => void
}) {
  const { tr } = useTr()
  const current = options.find((option) => option.value === value)
  return (
    <ToolbarMenuButton icon={<CategoryRoundedIcon />} label={current?.label ?? tr('directory.toolbar.group')} ariaLabel={tr('directory.toolbar.grouping-label')}>
      {(close) => options.map((option) => (
        <ToolbarOptionItem
          key={option.value}
          selected={option.value === value}
          onClick={() => { onChange(option.value); close() }}
        >
          {option.label}
        </ToolbarOptionItem>
      ))}
    </ToolbarMenuButton>
  )
}

/**
 * Sort as a single dropdown button (leading sort icon that mirrors the
 * direction + current field). The panel lists the sort fields, then a divider
 * and Ascending/Descending, so field and direction both live inside the one
 * control. Picking a field closes the menu; toggling direction keeps it open.
 */
export function DirectorySortMenu<T extends string>({
  value,
  options,
  onChange,
  direction,
  onDirectionChange,
  ariaLabel
}: {
  value: T
  options: ReadonlyArray<DirectorySortOption<T>>
  onChange: (value: T) => void
  direction: DirectorySortDirection
  onDirectionChange: (direction: DirectorySortDirection) => void
  ariaLabel: string
}) {
  const { tr } = useTr()
  const current = options.find((option) => option.value === value)
  return (
    <ToolbarMenuButton
      icon={<SortRoundedIcon style={{ transform: direction === 'asc' ? 'scaleY(-1)' : undefined }} />}
      label={current?.label ?? tr('directory.toolbar.sort')}
      ariaLabel={ariaLabel}
    >
      {(close) => (
        <>
          {options.map((option) => (
            <ToolbarOptionItem
              key={option.value}
              selected={option.value === value}
              onClick={() => { onChange(option.value); close() }}
            >
              {option.label}
            </ToolbarOptionItem>
          ))}
          <ListDivider />
          <ToolbarOptionItem selected={direction === 'asc'} onClick={() => onDirectionChange('asc')}>
            {tr('directory.toolbar.ascending')}
          </ToolbarOptionItem>
          <ToolbarOptionItem selected={direction === 'desc'} onClick={() => onDirectionChange('desc')}>
            {tr('directory.toolbar.descending')}
          </ToolbarOptionItem>
        </>
      )}
    </ToolbarMenuButton>
  )
}

/**
 * Page size as a dropdown button (leading list icon + "N per page"; just the
 * number on phones / in compact mode to stay narrow). The panel lists the size
 * options, highlighting the active one.
 */
export function DirectoryPageSizeMenu<T extends string | number>({
  value,
  options,
  onChange,
  ariaLabel,
  renderValue,
  compact
}: {
  value: T
  options: ReadonlyArray<PageSizeOption<T>>
  onChange: (value: T) => void
  ariaLabel: string
  renderValue: (value: T) => string
  /** Show just the number instead of the full "N per page" label. Defaults to the mobile viewport. */
  compact?: boolean
}) {
  const isMobile = useMobileViewport()
  const showNumberOnly = compact ?? isMobile
  return (
    <ToolbarMenuButton
      icon={<FormatListNumberedRoundedIcon />}
      label={showNumberOnly ? String(value) : renderValue(value)}
      ariaLabel={ariaLabel}
      widthSx={showNumberOnly ? TOOLBAR_CONTROL_COMPACT_SX : TOOLBAR_CONTROL_SX}
    >
      {(close) => options.map((option) => (
        <ToolbarOptionItem
          key={String(option.value)}
          selected={option.value === value}
          onClick={() => { onChange(option.value); close() }}
        >
          {option.label}
        </ToolbarOptionItem>
      ))}
    </ToolbarMenuButton>
  )
}
