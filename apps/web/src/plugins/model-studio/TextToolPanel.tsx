/**
 * BambuStudio's Text gizmo: type text, pick a face and size, and add it to the selected model as a
 * part that joins, cuts, or modifies.
 *
 * Presentational. It owns the form and reports a complete {@link TextToolValue} on every change;
 * the editor owns the geometry, the staging and the scene.
 *
 * **The text already exists while this is open.** BambuStudio creates it the moment the tool is
 * activated, centred on the host, and selects it; the panel then edits a LIVE part. There is no Add
 * button for that reason -- it would imply the model had not changed yet, when the thing being
 * described is already on it and already draggable.
 *
 * **Operation maps onto our existing part subtypes**, so text needs no concept of its own: Join is
 * a normal part, Cut is a negative volume, Modifier is a parameter modifier. That is why text can
 * ride the added-part seam the primitives already use.
 *
 * **Surface mode is the default**, as it is in BambuStudio: text follows the surface it sits on, so
 * text placed in a bore wraps around it rather than hovering flat above the rim.
 *
 * **Controls appear when they have something to act on.** Line spacing needs a second line, and
 * alignment is offered with it (or when a reopened text already names an edge). Letter rotation
 * sits behind Advanced, as it does in BambuStudio, because most text never needs it.
 */
import {
  Alert, Button, Checkbox, FormControl, FormLabel, IconButton, Option, Select, Slider, Stack, Textarea,
  ToggleButtonGroup, Typography
} from '@mui/joy'
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded'
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded'
import FormatAlignCenterRoundedIcon from '@mui/icons-material/FormatAlignCenterRounded'
import FormatAlignLeftRoundedIcon from '@mui/icons-material/FormatAlignLeftRounded'
import FormatAlignRightRoundedIcon from '@mui/icons-material/FormatAlignRightRounded'
import TextFieldsRoundedIcon from '@mui/icons-material/TextFieldsRounded'
import UploadFileRoundedIcon from '@mui/icons-material/UploadFileRounded'
import type { Font } from 'opentype.js'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { TEXT_INFO_LIMITS, type TextHorizontalAlign, type TextSurfaceType } from '@printstream/shared/three-mf'
import type { SceneEditPartSubtype } from '@printstream/shared'
import { textLineCount, type TextToolValue } from './lib/textToolValue'
import type { TextToolUpdate } from './useTextEditSteps'
import { EditorToolPanelFrame } from './EditorToolPanelFrame'
import { BUNDLED_FAMILIES, hasBundledCut, loadBundledFont, parsedFont, textFaceFor, type TextFontFace } from './lib/textFonts'
import { lineGapLimits, missingCharacters } from './lib/textLayout'
import { ClampedNumberField } from '../../components/ClampedNumberField'
import { tr, useTr } from '../../localization/i18n'

/** Left, centre and right, in the order they are drawn. */
function textAlignments(): ReadonlyArray<{ value: TextHorizontalAlign; label: string; icon: ReactNode }> {
  return [
    { value: 'left', label: tr('editor.text.align-left'), icon: <FormatAlignLeftRoundedIcon /> },
    { value: 'center', label: tr('editor.text.align-center'), icon: <FormatAlignCenterRoundedIcon /> },
    { value: 'right', label: tr('editor.text.align-right'), icon: <FormatAlignRightRoundedIcon /> }
  ]
}

/** A millimetre value as the two decimals the panel shows, so a converted gap is not 2.001953125. */
function toHundredths(value: number): number {
  return Math.round(value * 100) / 100
}

/**
 * The parsed font the form names, or null until it is loaded.
 *
 * The editor is already loading it for the geometry, and it is cached once it arrives.
 */
function useFormFont(value: TextToolValue, userFaces: readonly TextFontFace[]): Font | null {
  const { family, bold, italic } = value
  const [font, setFont] = useState<Font | null>(null)

  useEffect(() => {
    let cancelled = false
    const face = textFaceFor(family, bold, italic, userFaces)

    /** Resolve the face's font, from this session's cache when it is already there. */
    const load = async (): Promise<void> => {
      const loaded = face ? parsedFont(face.id) ?? await loadBundledFont(face) : null
      if (!cancelled) setFont(loaded)
    }
    // A font that fails to load is reported by the editor's own rebuild.
    void load().catch(() => { if (!cancelled) setFont(null) })

    return () => { cancelled = true }
  }, [family, bold, italic, userFaces])

  return font
}

/**
 * The line spacing the current font and size allow, in mm. The range follows the font's own line
 * height; with no font yet it is BambuStudio's own fallback.
 */
function lineSpacingLimitsFor(font: Font | null, fontSize: number): { min: number; max: number } {
  const limits = font ? lineGapLimits(font, fontSize) : TEXT_INFO_LIMITS.lineGap
  // Rounded inward, so a limit the field shows is one it accepts.
  return { min: Math.ceil(limits.min * 100) / 100, max: Math.floor(limits.max * 100) / 100 }
}

/** Studio's Join / Cut / Modifier, as the part subtypes they already are here. */
function textOperations(): ReadonlyArray<{ value: SceneEditPartSubtype; label: string; hint: string }> {
  return [
    { value: 'normal_part', label: tr('editor.text.operation-join'), hint: tr('editor.text.operation-join-hint') },
    { value: 'negative_part', label: tr('editor.text.operation-cut'), hint: tr('editor.text.operation-cut-hint') },
    { value: 'modifier_part', label: tr('editor.text.operation-modifier'), hint: tr('editor.text.operation-modifier-hint') }
  ]
}

/**
 * The placement modes we OFFER. Studio's `TextInfo::TextType` has a fourth, `surfaceChar`, which is
 * deliberately absent: see the tool's development notes. The type keeps it, because `surface_type` is a
 * persisted index and files (ours and Studio's) carry it.
 */
function surfaceModes(): ReadonlyArray<{ value: TextSurfaceType; label: string; hint: string }> {
  return [
    { value: 'horizontal', label: tr('editor.text.surface-flat'), hint: tr('editor.text.surface-flat-hint') },
    { value: 'surface', label: tr('editor.text.surface-follow'), hint: tr('editor.text.surface-follow-hint') },
    { value: 'surfaceHorizontal', label: tr('editor.text.surface-upright'), hint: tr('editor.text.surface-upright-hint') }
  ]
}

export interface TextToolPanelProps {
  value: TextToolValue
  /**
   * Whether this text has a model to sit on. False when nothing was selected, which makes the text
   * its own top-level object -- and a separate object has no surface to follow, so the surface modes
   * are not offered rather than being offered and doing nothing.
   */
  hasHost: boolean
  /**
   * Largest side of the print volume, mm. Size, thickness and sink depth stop there, as they do in
   * BambuStudio; absent means the volume is not known and the shared ceiling applies.
   */
  maxExtent?: number
  families: readonly string[]
  /** Faces the user loaded this session, offered alongside the bundled families. */
  userFaces: readonly TextFontFace[]
  busy: boolean
  /** Takes a function of the newest settings: two settings can change before the next render. */
  onChange: (update: TextToolUpdate) => void
  onLoadFontFile: (file: File) => void
  /** Delete the text part being edited and leave the tool. */
  onRemove: () => void
  onClose: () => void
}

export function TextToolPanel({
  value, hasHost, maxExtent, families, userFaces, busy, onChange, onLoadFontFile, onRemove, onClose
}: TextToolPanelProps) {
  const { tr } = useTr()
  const filePicker = useRef<HTMLInputElement | null>(null)
  // Open from the start for a text that already turns its letters, so the setting is not hidden.
  const [advancedOpen, setAdvancedOpen] = useState(Boolean(value.charRotation))
  const font = useFormFont(value, userFaces)
  const lineSpacingLimits = lineSpacingLimitsFor(font, value.fontSize)
  const missing = font ? missingCharacters(font, value.text) : []

  const multiLine = textLineCount(value.text) > 1
  const alignment = value.horizontalAlign ?? 'center'
  const letterRotation = value.charRotation ?? 0
  /** A field's own floor, up to the print volume when it is known. */
  const upToVolume = (limits: { min: number; max: number }): { min: number; max: number } => ({
    min: limits.min,
    max: maxExtent && maxExtent > limits.min ? maxExtent : limits.max
  })
  const set = <K extends keyof TextToolValue>(key: K, next: TextToolValue[K]): void =>
    onChange((current) => ({ ...current, [key]: next }))

  const userFamily = userFaces.some((face) => face.family === value.family)
  // A text from another computer, or from a font file loaded before the page was reopened.
  const fontUnavailable = textFaceFor(value.family, value.bold, value.italic, userFaces) === null
  const substituteFamily = BUNDLED_FAMILIES[0]!
  // A user-loaded file is one cut; there is no bold/italic sibling to switch to.
  const boldAvailable = userFamily ? false : hasBundledCut(value.family, true, value.italic)
  const italicAvailable = userFamily ? false : hasBundledCut(value.family, value.bold, true)

  return (
    <EditorToolPanelFrame
      title={tr('editor.text.title')}
      icon={<TextFieldsRoundedIcon />}
      width={300}
    >
      <Typography level="body-xs" textColor="text.tertiary">
        {hasHost
          ? tr('editor.text.on-model-hint')
          : tr('editor.text.own-model-hint')}
      </Typography>

      {/* Enter starts a new line, as in BambuStudio; Ctrl or Cmd with Enter leaves the field. */}
      <Textarea
        size="sm"
        autoFocus
        minRows={1}
        maxRows={4}
        value={value.text}
        onChange={(event) => set('text', event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault()
            event.currentTarget.blur()
          }
        }}
        placeholder={tr('editor.text.placeholder')}
        slotProps={{ textarea: { 'aria-label': tr('editor.text.title') } }}
      />

      <FormControl size="sm">
        <FormLabel>{tr('editor.text.font')}</FormLabel>
        <Select
          size="sm"
          value={value.family}
          onChange={(_event, next) => { if (next) set('family', next) }}
        >
          {fontUnavailable && (
            <Option value={value.family} disabled>
              {tr('editor.text.font-unavailable-option', { family: value.family })}
            </Option>
          )}
          {families.map((family) => <Option key={family} value={family}>{family}</Option>)}
          {userFaces.map((face) => <Option key={face.id} value={face.family}>{face.family}</Option>)}
        </Select>
      </FormControl>

      <Stack direction="row" spacing={1} alignItems="center">
        <Checkbox
          size="sm" label={tr('editor.text.bold')} checked={value.bold} disabled={!boldAvailable}
          onChange={(event) => set('bold', event.target.checked)}
        />
        <Checkbox
          size="sm" label={tr('editor.text.italic')} checked={value.italic} disabled={!italicAvailable}
          onChange={(event) => set('italic', event.target.checked)}
        />
        <Button
          size="sm" variant="plain" startDecorator={<UploadFileRoundedIcon />}
          onClick={() => filePicker.current?.click()}
          sx={{ ml: 'auto' }}
        >
          {tr('editor.text.font-file')}
        </Button>
        <input
          ref={filePicker}
          type="file"
          accept=".ttf,.otf,.woff,font/ttf,font/otf,font/woff"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0]
            // Cleared so picking the SAME file twice still fires a change event.
            event.target.value = ''
            if (file) onLoadFontFile(file)
          }}
        />
      </Stack>

      {fontUnavailable && (
        <Alert size="sm" color="warning" variant="soft" sx={{ flexDirection: 'column', alignItems: 'flex-start', gap: 1 }}>
          <Typography level="body-xs">{tr('editor.text.font-unavailable', { family: value.family })}</Typography>
          <Button size="sm" variant="outlined" color="warning" onClick={() => set('family', substituteFamily)}>
            {tr('editor.text.use-font', { family: substituteFamily })}
          </Button>
        </Alert>
      )}
      {missing.length > 0 && (
        <Alert size="sm" color="warning" variant="soft">
          <Typography level="body-xs">
            {tr('editor.text.missing-characters', { family: value.family, characters: missing.join(' ') })}
          </Typography>
        </Alert>
      )}
      {!fontUnavailable && ((!boldAvailable && value.bold) || (!italicAvailable && value.italic)) ? (
        <Alert size="sm" color="neutral" variant="soft">
          <Typography level="body-xs">
            {!boldAvailable && value.bold ? tr('editor.text.no-bold-cut') : tr('editor.text.no-italic-cut')}
          </Typography>
        </Alert>
      ) : null}

      <ClampedNumberField
        label={tr('editor.text.size')} value={value.fontSize} limits={upToVolume(TEXT_INFO_LIMITS.fontSize)}
        onChange={(next) => set('fontSize', next)}
      />
      <ClampedNumberField
        label={tr('editor.text.thickness')} value={value.thickness}
        limits={upToVolume(TEXT_INFO_LIMITS.thickness)}
        onChange={(next) => set('thickness', next)}
      />
      <ClampedNumberField
        label={tr('editor.text.letter-spacing')} value={value.textGap} limits={TEXT_INFO_LIMITS.textGap}
        onChange={(next) => set('textGap', next)}
      />
      {multiLine && (
        <ClampedNumberField
          label={tr('editor.text.line-spacing')} value={toHundredths(value.lineGap ?? 0)}
          limits={lineSpacingLimits}
          onChange={(next) => set('lineGap', next)}
        />
      )}
      {/* Offered with a second line, and kept for a single line that already names an edge so it can
          be seen and put back. */}
      {(multiLine || alignment !== 'center') && (
        <FormControl size="sm">
          <FormLabel>{tr('editor.text.alignment')}</FormLabel>
          <ToggleButtonGroup
            size="sm"
            value={alignment}
            onChange={(_event, next) => { if (next) set('horizontalAlign', next) }}
          >
            {textAlignments().map((entry) => (
              <IconButton key={entry.value} value={entry.value} title={entry.label} aria-label={entry.label} sx={{ flex: 1 }}>
                {entry.icon}
              </IconButton>
            ))}
          </ToggleButtonGroup>
        </FormControl>
      )}
      {/* For every operation, as in BambuStudio: it deepens a Cut. Text standing on its own has no
          surface to sink into. */}
      {hasHost && (
        <ClampedNumberField
          label={tr('editor.text.sink')} value={value.embeddedDepth}
          limits={upToVolume(TEXT_INFO_LIMITS.embeddedDepth)}
          onChange={(next) => set('embeddedDepth', next)}
        />
      )}

      <Stack spacing={0.5}>
        <Typography level="body-xs" textColor="text.tertiary">{tr('editor.text.angle-value', { angle: value.rotateAngle })}</Typography>
        <Slider
          size="sm" min={TEXT_INFO_LIMITS.rotateAngle.min} max={TEXT_INFO_LIMITS.rotateAngle.max} step={1}
          value={value.rotateAngle}
          onChange={(_event, next) => set('rotateAngle', next as number)}
          aria-label={tr('editor.text.angle')}
        />
      </Stack>

      {/* Both of these describe the text's relationship to a HOST. Standing on its own it has
          neither a surface to follow nor anything to join or cut, so the pair is replaced by the one
          line that explains why. */}
      {hasHost ? (
        <>
          <FormControl size="sm">
            <FormLabel>{tr('editor.text.placement')}</FormLabel>
            <Select
              size="sm"
              value={value.surfaceMode}
              onChange={(_event, next) => { if (next) set('surfaceMode', next) }}
            >
              {surfaceModes().map((mode) => <Option key={mode.value} value={mode.value}>{mode.label}</Option>)}
            </Select>
            <Typography level="body-xs" textColor="text.tertiary" sx={{ mt: 0.5 }}>
              {surfaceModes().find((mode) => mode.value === value.surfaceMode)?.hint}
            </Typography>
          </FormControl>

          <FormControl size="sm">
            <FormLabel>{tr('editor.text.operation')}</FormLabel>
            <Select
              size="sm"
              value={value.operation}
              onChange={(_event, next) => { if (next) set('operation', next) }}
            >
              {textOperations().map((operation) => (
                <Option key={operation.value} value={operation.value}>{operation.label}</Option>
              ))}
            </Select>
            <Typography level="body-xs" textColor="text.tertiary" sx={{ mt: 0.5 }}>
              {textOperations().find((operation) => operation.value === value.operation)?.hint}
            </Typography>
          </FormControl>
        </>
      ) : (
        <Typography level="body-xs" textColor="text.tertiary">
          {tr('editor.text.own-model-flat')}
        </Typography>
      )}

      <Button
        size="sm" variant="plain" color="neutral"
        startDecorator={advancedOpen ? <ExpandMoreRoundedIcon /> : <ChevronRightRoundedIcon />}
        aria-expanded={advancedOpen}
        onClick={() => setAdvancedOpen((open) => !open)}
        sx={{ alignSelf: 'flex-start', px: 0.5 }}
      >
        {tr('printer.material.advanced')}
      </Button>
      {advancedOpen && (
        <Stack spacing={0.5}>
          <Typography level="body-xs" textColor="text.tertiary">
            {tr('editor.text.letter-rotation-value', { angle: letterRotation })}
          </Typography>
          <Slider
            size="sm" min={TEXT_INFO_LIMITS.charRotation.min} max={TEXT_INFO_LIMITS.charRotation.max} step={1}
            value={letterRotation}
            onChange={(_event, next) => set('charRotation', next as number)}
            aria-label={tr('editor.text.letter-rotation')}
          />
          <Typography level="body-xs" textColor="text.tertiary">{tr('editor.text.letter-rotation-hint')}</Typography>
        </Stack>
      )}

      <Stack direction="row" spacing={0.75} justifyContent="space-between">
        <Button size="sm" variant="plain" color="danger" onClick={onRemove}>{tr('common.remove')}</Button>
        <Button size="sm" loading={busy} onClick={onClose}>{tr('common.done')}</Button>
      </Stack>
    </EditorToolPanelFrame>
  )
}

