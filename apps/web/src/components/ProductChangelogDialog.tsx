/**
 * Read-only release history opened from the app version in the shell footer.
 * The catalogue is compiled into the web build so cloud and self-hosted distributions describe
 * exactly the version they are running without relying on an API or external release service.
 */
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import {
  Button,
  DialogActions,
  DialogTitle,
  ModalClose
} from '@mui/joy'
import { BackAwareModal } from './BackAwareModal'
import { ReleaseHistory } from './ReleaseHistory'
import { ScrollableDialogBody, ScrollableModalDialog } from './ScrollableDialog'
import { useTr } from '../localization/i18n'
import { productReleases } from '../lib/productChangelog'

export function ProductChangelogDialog({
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
        <DialogTitle>{tr('changelog.product.title')}</DialogTitle>
        <ScrollableDialogBody>
          <ReleaseHistory
            releases={productReleases}
            currentVersion={currentVersion}
            emptyText={tr('changelog.product.empty')}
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
