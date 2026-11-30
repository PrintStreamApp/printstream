/**
 * Fills `printer.amsSlot.calibration` with the PrintStream alternative to printer profiles.
 * Works for any filament (the primary case is custom, non-Bambu
 * spools that ship without a tuned pressure advance). Launches the PA tower wizard for the slot.
 */
import { Button } from '@mui/joy'
import ScienceRoundedIcon from '@mui/icons-material/ScienceRounded'
import { DialogSection } from '../../components/DialogSection'
import { openSlotCalibration } from './slotCalibrationStore'
import { RichText } from '../../localization/RichText'
import { useTr } from '../../localization/i18n'

export function AmsSlotCalibrateAction(props: Record<string, unknown>) {
  const { tr } = useTr()
  const printerId = typeof props.printerId === 'string' ? props.printerId : null
  const amsId = typeof props.amsId === 'number' ? props.amsId : null
  const slotId = typeof props.slotId === 'number' ? props.slotId : null
  if (printerId == null || amsId == null || slotId == null) return null
  const filamentType = typeof props.filamentType === 'string' ? props.filamentType : null
  const label = typeof props.label === 'string' ? props.label : undefined

  return (
    <DialogSection
      title={tr('calibration.slot-action.title')}
      description={
        <RichText
          i18nKey="calibration.slot-action.description"
          tags={{ icon: () => <ScienceRoundedIcon titleAccess={tr('calibration.view.title')} fontSize="inherit" /> }}
        />
      }
    >
      <Button
        size="sm"
        variant="soft"
        color="primary"
        startDecorator={<ScienceRoundedIcon />}
        fullWidth
        onClick={() => openSlotCalibration({ printerId, amsId, slotId, filamentType, label })}
      >
        {tr('calibration.slot-action.button')}
      </Button>
    </DialogSection>
  )
}
