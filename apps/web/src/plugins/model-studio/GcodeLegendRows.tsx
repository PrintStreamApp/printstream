/**
 * The rows the G-code preview's legend is made of: a compact row, the details table, and an indented
 * detail line.
 *
 * A row whose lines can be switched off is a button (BambuStudio's legend works the same way): its
 * swatch empties and its text dims while they are hidden. Presentational only: `GcodeToolpathPanel`
 * decides what the rows say and `PreviewView` keeps what is hidden.
 */
import { Box, Stack, Tooltip, Typography } from '@mui/joy'
import type { ReactNode } from 'react'
import { useTr } from '../../localization/i18n'

/** Makes a legend row switch its lines on and off. */
export interface LegendRowToggle {
  hidden: boolean
  onToggle: () => void
}

/** The coloured square naming a row's colour in the scene; only its outline while the lines are hidden. */
function LegendSwatch({ color, hidden = false }: { color: string; hidden?: boolean }) {
  return (
    <Box
      sx={{
        width: 10,
        height: 10,
        borderRadius: '2px',
        flexShrink: 0,
        boxSizing: 'border-box',
        bgcolor: hidden ? 'transparent' : color,
        border: hidden ? `1.5px solid ${color}` : undefined
      }}
    />
  )
}

/**
 * The swatch, name and optional value of one row, as a button when the row can be switched off.
 *
 * The button reaches a little past the text on both sides, so its hover background reads as a row
 * without moving the swatches out of line with the rest of the panel.
 */
export function LegendRow({ color, label, value, toggle }: { color: string; label: string; value?: string; toggle?: LegendRowToggle }) {
  const { tr } = useTr()
  const hidden = toggle?.hidden ?? false
  const content = (
    <>
      <Stack direction="row" spacing={0.75} alignItems="center" sx={{ minWidth: 0 }}>
        <LegendSwatch color={color} hidden={hidden} />
        <Typography level="body-xs" textColor={hidden ? 'neutral.500' : 'neutral.300'} noWrap>{label}</Typography>
      </Stack>
      {value ? (
        <Typography level="body-xs" textColor={hidden ? 'neutral.500' : 'neutral.100'} sx={{ whiteSpace: 'nowrap' }}>{value}</Typography>
      ) : null}
    </>
  )
  const layout = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1, minWidth: 0 }
  if (!toggle) return <Box sx={layout}>{content}</Box>

  // `describeChild`: without it the tooltip's text would replace the row's own as the button's name.
  return (
    <Tooltip title={hidden ? tr('editor.preview.toolpath.line.show') : tr('editor.preview.toolpath.line.hide')} placement="right" enterDelay={600} describeChild>
      <Box
        component="button"
        type="button"
        aria-pressed={!hidden}
        onClick={toggle.onToggle}
        sx={{
          ...layout,
          appearance: 'none',
          border: 0,
          bgcolor: 'transparent',
          font: 'inherit',
          textAlign: 'left',
          cursor: 'pointer',
          mx: -0.5,
          px: 0.5,
          py: 0,
          // The panel is a column that shrinks its rows before it scrolls.
          flexShrink: 0,
          // A finger needs more height than the text has; a mouse keeps the compact list.
          '@media (pointer: coarse)': { minHeight: 30 },
          borderRadius: 'xs',
          '&:hover': { bgcolor: 'rgba(255, 255, 255, 0.1)' },
          '&:focus-visible': { outline: '2px solid var(--joy-palette-focusVisible)', outlineOffset: 1 }
        }}
      >
        {content}
      </Box>
    </Tooltip>
  )
}

/** One row of the details table: its swatch and name, then a value per column (null leaves it blank). */
export interface LegendTableRow {
  key: string | number
  color: string
  label: string
  values: Array<string | null>
  toggle?: LegendRowToggle
}

/**
 * The legend's detailed form: the same rows as a table with a heading per figure.
 *
 * A CSS grid rather than a `Table`, so the name column takes what the numbers leave and truncates
 * instead of pushing the panel wider than a phone.
 */
export function LegendTable({ columns, rows }: { columns: string[]; rows: LegendTableRow[] }) {
  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: `minmax(0, 1fr) repeat(${columns.length}, auto)`,
        columnGap: 1,
        rowGap: 0.25,
        alignItems: 'center'
      }}
    >
      <span />
      {columns.map((column) => (
        <Typography key={column} level="body-xs" textColor="neutral.400" textAlign="right">{column}</Typography>
      ))}
      {rows.map((row) => [
        <LegendRow key={`${row.key}-label`} color={row.color} label={row.label} toggle={row.toggle} />,
        ...row.values.map((value, index) => (
          <Typography
            key={`${row.key}-${index}`}
            level="body-xs"
            textColor={row.toggle?.hidden ? 'neutral.500' : 'neutral.100'}
            textAlign="right"
            sx={{ whiteSpace: 'nowrap' }}
          >
            {value ?? ''}
          </Typography>
        ))
      ])}
    </Box>
  )
}

/** A plain name and value line, indented under the row it details. */
export function DetailLine({ label, value }: { label: string; value: ReactNode }) {
  return (
    <Stack direction="row" justifyContent="space-between" spacing={1} sx={{ pl: 2.25 }}>
      <Typography level="body-xs" textColor="neutral.400" noWrap>{label}</Typography>
      <Typography level="body-xs" textColor="neutral.200" sx={{ whiteSpace: 'nowrap' }}>{value}</Typography>
    </Stack>
  )
}
