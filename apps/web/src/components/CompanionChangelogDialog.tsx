/** Read-only release history for installed PrintStream companion apps. */
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import {
  Button,
  DialogActions,
  DialogTitle,
  ModalClose
} from '@mui/joy'
import { companionReleases } from '../lib/companionChangelog'
import { BackAwareModal } from './BackAwareModal'
import { ReleaseHistory } from './ReleaseHistory'
import { ScrollableDialogBody, ScrollableModalDialog } from './ScrollableDialog'
import { useTr } from '../localization/i18n'

export function CompanionChangelogDialog({
  currentVersion,
  onClose
}: {
  currentVersion: string
  onClose: () => void
}) {
  const { tr } = useTr()
  return (
    <BackAwareModal open onClose={onClose}>
      <ScrollableModalDialog sx={{ maxWidth: 600 }}>
        <ModalClose />
        <DialogTitle>{tr('changelog.companion.title')}</DialogTitle>
        <ScrollableDialogBody>
          <ReleaseHistory
            releases={companionReleases}
            currentVersion={currentVersion}
            emptyText={tr('changelog.companion.empty')}
          />
        </ScrollableDialogBody>
        <DialogActions>
          <Button
            autoFocus
            variant="plain"
            color="neutral"
            startDecorator={<CloseRoundedIcon />}
            onClick={onClose}
          >
            {tr('common.close')}
          </Button>
        </DialogActions>
      </ScrollableModalDialog>
    </BackAwareModal>
  )
}
