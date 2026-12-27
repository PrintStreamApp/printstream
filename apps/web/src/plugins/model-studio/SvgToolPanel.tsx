/**
 * The SVG tool's panel: pick artwork, size it in millimetres, and add it.
 *
 * Sibling of {@link TextToolPanel}, and deliberately the same chrome, because they are the same
 * gesture with a different 2D source. The differences are only what SVG genuinely needs: a file to
 * read, a width in mm (artwork has no font size), and a height READOUT, since the aspect comes from
 * the file rather than from anything the user can set.
 *
 * Unlike the text tool this one commits on an explicit Add rather than live-editing what it has
 * already placed: artwork has no equivalent of typing another letter, so there is nothing to
 * rebuild on each keystroke. Once on a model the artwork stays open here: it can be dragged over the
 * surface, and the panel's button updates it.
 *
 * A saved part CARRIES what it was made from (`@printstream/shared/three-mf` `svg-shape.ts`: a
 * `<printstream_svg/>` naming a `3D/<name>.svg` archive entry, plus BambuStudio's own
 * `<BambuStudioShape/>` when the import produced one part), and opening the tool on such a part
 * REOPENS it: the record fills this panel and the artwork is re-read from that archive entry.
 *
 * Committing then replaces every piece of the artwork still in the project, not just the mark that
 * happened to be selected, because width and thickness describe the whole drawing. That is why the
 * commit button counts what it is about to change instead of saying "Update", and why the file
 * button offers to REPLACE the artwork rather than to choose another one.
 *
 * The file never leaves the tab: it is read here and extruded in `lib/svgGeometry.ts`, like every
 * other model the editor opens.
 */
import { Button, Checkbox, FormControl, FormLabel, Option, Select, Stack, Typography } from '@mui/joy'
import ImageRoundedIcon from '@mui/icons-material/ImageRounded'
import { EditorToolPanelFrame } from './EditorToolPanelFrame'
import { ADDED_PART_DISPLAY_LABELS, ADDED_PART_SUBTYPES } from './lib/addedParts'
import { useTr } from '../../localization/i18n'
import { ClampedNumberField } from '../../components/ClampedNumberField'
import { SVG_WIDTH_LIMITS, type SvgToolValue } from './lib/svgToolValue'

export interface SvgToolPanelProps {
  value: SvgToolValue
  /** Takes a function of the newest settings: two settings can change before the next render. */
  onChange: (update: (current: SvgToolValue) => SvgToolValue) => void
  /** The chosen file's name, or null when nothing has been picked yet. */
  fileName: string | null
  /** Height the artwork will occupy at the current width, mm. Zero when nothing is loaded. */
  heightMm: number
  /** True once artwork with at least one FILLED outline is loaded. */
  hasArtwork: boolean
  /**
   * Set when a file was read but had nothing fillable in it, so the panel can say why. Also carries
   * a notice about artwork that did load but will not match the file (a clip path left unapplied).
   */
  emptyReason: string | null
  busy: boolean
  /** Whether it is, or will be, on another model rather than an object of its own. */
  hasHost: boolean
  /** True when the artwork has a shape spanning the whole of it, so the toggle is worth offering. */
  hasBackground: boolean
  /**
   * Height over width of the artwork's coloured regions, or null when no path has a plain colour.
   * Non-null is what makes the colour-region option worth offering; the ratio feeds the height
   * readout, since regions are measured without the stroke widths the ordinary import includes.
   */
  colorRegionAspect?: number | null
  onChooseFile: () => void
  onAdd: () => void
  onClose: () => void
  /**
   * How many parts a commit will REPLACE, when the tool was opened on artwork already in the
   * project. Zero means this is a fresh import.
   *
   * The count is the honest part of the label: the panel's width and thickness describe the whole
   * artwork, not the one mark that happened to be selected, so committing re-extrudes every piece
   * still in the project. Saying "Update" alone would hide that a click changes several rows.
   */
  replacingParts?: number
}

export function SvgToolPanel({
  value, onChange, fileName, heightMm, hasArtwork, emptyReason, busy, hasHost, hasBackground,
  onChooseFile, onAdd, onClose, replacingParts = 0, colorRegionAspect = null
}: SvgToolPanelProps) {
  const { tr } = useTr()
  const reediting = replacingParts > 0
  const canColorRegions = colorRegionAspect != null && !reediting
  const colorRegions = canColorRegions && value.colorRegions
  const shownHeightMm = colorRegions ? value.widthMm * colorRegionAspect : heightMm
  const set = <K extends keyof SvgToolValue>(key: K, next: SvgToolValue[K]) =>
    onChange((current) => ({ ...current, [key]: next }))

  return (
    <EditorToolPanelFrame
      title={tr('editor.svg.title')}
      icon={<ImageRoundedIcon />}
      width={300}
    >
      <Typography level="body-xs" textColor="text.tertiary">
        {reediting
          ? hasHost ? tr('editor.svg.reedit-hint') : tr('editor.svg.reedit-own-model-hint')
          : hasHost
            ? tr('editor.svg.part-hint')
            : tr('editor.svg.own-model-hint')}
      </Typography>

      <Button size="sm" variant="outlined" color="neutral" onClick={onChooseFile} loading={busy}>
        {fileName ? (reediting ? tr('editor.svg.replace-artwork') : tr('editor.svg.choose-different')) : tr('editor.svg.choose')}
      </Button>
      {fileName && (
        // It clips its own overflow, so a short panel would otherwise squeeze it to nothing.
        <Typography level="body-xs" noWrap title={fileName} sx={{ flexShrink: 0 }}>{fileName}</Typography>
      )}
      {emptyReason && (
        <Typography level="body-xs" color="warning">{emptyReason}</Typography>
      )}

      <ClampedNumberField
        label={tr('editor.svg.width')}
        value={value.widthMm}
        limits={SVG_WIDTH_LIMITS}
        step={1}
        onChange={(next) => set('widthMm', next)}
      />

      <Typography level="body-xs" textColor="text.tertiary">
        {/* The one dimension the user cannot set: it comes from the file, so show what they will get
            rather than making them work it out from the artwork's proportions. */}
        {hasArtwork ? tr('editor.svg.height', { height: shownHeightMm.toFixed(1) }) : tr('editor.svg.height-follows')}
      </Typography>

      <ClampedNumberField
        label={tr('editor.text.thickness')}
        value={value.thickness}
        limits={{ min: 0.1, max: 100 }}
        onChange={(next) => set('thickness', next)}
      />

      {canColorRegions && (
        <Checkbox
          size="sm"
          label={tr('editor.svg.color-regions')}
          checked={value.colorRegions}
          onChange={(event) => set('colorRegions', event.target.checked)}
          slotProps={{ label: { sx: { fontSize: 'sm' } } }}
        />
      )}
      {colorRegions && (
        <Typography level="body-xs" textColor="text.tertiary">{tr('editor.svg.color-regions-hint')}</Typography>
      )}

      {/* Regions bring in every coloured shape and are always printed parts, so the backdrop and
          operation choices do not apply to them. */}
      {hasBackground && !colorRegions && (
        <Checkbox
          size="sm"
          label={tr('editor.svg.include-background')}
          checked={value.includeBackground}
          onChange={(event) => set('includeBackground', event.target.checked)}
          slotProps={{ label: { sx: { fontSize: 'sm' } } }}
        />
      )}
      {hasBackground && !colorRegions && !value.includeBackground && (
        <Typography level="body-xs" textColor="text.tertiary">
          {/* Said plainly because the artwork will come in looking different from the file, and a
              silently dropped shape reads as the tool losing part of it. */}
          {tr('editor.svg.background-left-out')}
        </Typography>
      )}

      {hasHost && !colorRegions && (
        <FormControl size="sm">
          <FormLabel>{tr('editor.text.operation')}</FormLabel>
          <Select
            size="sm"
            value={value.operation}
            onChange={(_event, next) => { if (next) set('operation', next) }}
          >
            {ADDED_PART_SUBTYPES.map((subtype) => (
              <Option key={subtype} value={subtype}>{ADDED_PART_DISPLAY_LABELS[subtype]()}</Option>
            ))}
          </Select>
        </FormControl>
      )}

      <Stack direction="row" spacing={1} justifyContent="flex-end">
        <Button size="sm" variant="plain" color="neutral" onClick={onClose}>{reediting ? tr('common.done') : tr('common.cancel')}</Button>
        <Button size="sm" onClick={onAdd} disabled={!hasArtwork} loading={busy}>
          {reediting ? tr('editor.svg.update-parts', { count: replacingParts }) : tr('common.add')}
        </Button>
      </Stack>
    </EditorToolPanelFrame>
  )
}
