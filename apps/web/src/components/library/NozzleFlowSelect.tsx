/**
 * The nozzle flow a slice is for. It offers what the printer, nozzle size and slicer have, and is shown
 * as plain text wherever there is nothing to choose: one flow, a flow the printer reports, or a rack.
 * A printer with two nozzles gets one for each (`nozzleFlowFields`), named by the nozzle it is for.
 */
import { FormControl, FormLabel, Option, Select, Typography } from '@mui/joy'
import type { PrinterNozzleFlow } from '@printstream/shared'
import { canPickNozzleFlow } from '../../lib/nozzleFlowOptions'
import { tr, useTr } from '../../localization/i18n'

const FLOW_LABELS: Record<PrinterNozzleFlow, () => string> = {
  'standard': () => tr('library.slice.nozzle-flow-standard'),
  'high': () => tr('library.slice.nozzle-flow-high'),
  'tpu-high': () => tr('library.slice.nozzle-flow-tpu-high'),
  'tpu-285': () => tr('library.slice.nozzle-flow-tpu-285'),
  'e3d-high': () => tr('library.slice.nozzle-flow-e3d-high')
}

interface NozzleFlowSelectProps {
  /** What is sliced at: one flow, or the two of a printer with nothing to pick, left one first. */
  flows: readonly PrinterNozzleFlow[]
  options: readonly PrinterNozzleFlow[]
  /** The nozzle this is for, when the printer has another with a choice of its own. */
  nozzleLabel?: string | null
  gridArea?: string
  /** The hotends in a nozzle rack decide, so no flow is named. */
  hotendsDecide: boolean
  /** Nothing to pick: the printer says which flow is fitted. */
  fixed: boolean
  onPick: (flow: PrinterNozzleFlow) => void
}

export function NozzleFlowSelect({ flows, options, nozzleLabel, gridArea = 'nozzleFlow', hotendsDecide, fixed, onPick }: NozzleFlowSelectProps) {
  const { tr } = useTr()
  const current = hotendsDecide
    ? tr('library.slice.nozzle-flow-hotends')
    : [...new Set(flows)].map((flow) => FLOW_LABELS[flow]()).join(' / ')
  const canPick = !hotendsDecide && flows.length === 1 && canPickNozzleFlow({ flow: flows[0]!, options, fixed })

  return (
    <FormControl sx={{ gridArea, minWidth: 0 }}>
      <FormLabel>{nozzleLabel ?? tr('library.slice.nozzle-flow')}</FormLabel>
      {canPick ? (
        <Select<PrinterNozzleFlow>
          value={flows[0]!}
          renderValue={() => current}
          // A flow's name is wrapped rather than cut on a phone.
          slotProps={{ button: { sx: { whiteSpace: 'normal', textAlign: 'start' } } }}
          onChange={(_event, value) => { if (value) onPick(value) }}
        >
          {options.map((flow) => <Option key={flow} value={flow}>{FLOW_LABELS[flow]()}</Option>)}
        </Select>
      ) : (
        // As tall as the selects beside it, so the row keeps its line.
        <Typography level="body-md" sx={{ minHeight: 'var(--joy-controlHeight, 2.25rem)', display: 'flex', alignItems: 'center' }}>{current}</Typography>
      )}
    </FormControl>
  )
}
