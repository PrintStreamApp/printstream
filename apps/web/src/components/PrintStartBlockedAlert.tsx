/**
 * Says which chosen printer is changing filament or moving its nozzle rack, so that nothing can be
 * printed on it yet. Shared by the library print dialog, the printer-storage print dialog and the
 * queue's start dialog, each of which keeps its start button off while there is an entry. It goes away
 * by itself when the printer is done. Renders nothing when there is nothing to say.
 */
import { Alert, Stack, Typography } from '@mui/joy'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import type { PrintStartBlock } from '../lib/printStartBlocks'
import { useTr } from '../localization/i18n'

export function PrintStartBlockedAlert({ blocks }: { blocks: readonly PrintStartBlock[] }) {
  const { trText } = useTr()
  if (blocks.length === 0) return null

  return (
    <Alert color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
      <Stack spacing={1} sx={{ width: '100%' }}>
        {blocks.map((block) => (
          <Stack key={block.printerId} spacing={0.25}>
            <Typography level="body-sm" fontWeight="lg">{block.printerName}</Typography>
            <Typography level="body-xs">{trText(block.reason)}</Typography>
          </Stack>
        ))}
      </Stack>
    </Alert>
  )
}
