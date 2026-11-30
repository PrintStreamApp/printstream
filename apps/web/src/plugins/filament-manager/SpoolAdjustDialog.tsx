/**
 * Quick "adjust remaining" dialog, a weigh-in or refill that sets an absolute
 * remaining gram value and appends a manual ledger entry. Handy for non-Bambu
 * spools whose remaining is tracked from print consumption and occasionally
 * needs a correction.
 */
import { useEffect, useState } from 'react'
import { Alert, Box, Button, DialogContent, DialogTitle, FormControl, FormLabel, Input, ModalClose, ModalDialog, Typography } from '@mui/joy'
import { extractErrorMessage, type FilamentSpool } from '@printstream/shared'
import { BackAwareModal as Modal } from '../../components/BackAwareModal'
import { spoolTitle } from './filters'
import { useSpoolMutations } from './api'
import { useTr } from '../../localization/i18n'

export function SpoolAdjustDialog({ spool, onClose }: { spool: FilamentSpool | null; onClose: () => void }) {
  const { tr } = useTr()
  const { adjust } = useSpoolMutations()
  const [grams, setGrams] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (spool) {
      setGrams(String(Math.round(spool.remainingGrams)))
      setError(null)
    }
  }, [spool])

  const submit = async () => {
    if (!spool) return
    setError(null)
    const value = Number(grams)
    if (Number.isNaN(value) || value < 0) {
      setError(tr('spools.adjust.invalid'))
      return
    }
    try {
      await adjust.mutateAsync({ id: spool.id, input: { remainingGrams: value, note: 'Manual adjustment' } })
      onClose()
    } catch (caught) {
      setError(extractErrorMessage(caught, tr('spools.adjust.failed')))
    }
  }

  return (
    <Modal open={spool != null} onClose={() => { if (!adjust.isPending) onClose() }}>
      <ModalDialog variant="outlined" sx={{ width: { xs: '100%', sm: 420 }, maxWidth: '100%' }}>
        <ModalClose disabled={adjust.isPending} />
        <DialogTitle>{tr('spools.actions.adjust-remaining')}</DialogTitle>
        <DialogContent>
          {spool && <Typography level="body-sm" textColor="text.tertiary" sx={{ mb: 1 }}>{spoolTitle(spool)}</Typography>}
          {error && <Alert color="danger" variant="soft" sx={{ mb: 1 }}>{error}</Alert>}
          <FormControl>
            <FormLabel>{tr('spools.adjust.remaining')}</FormLabel>
            <Input type="number" autoFocus value={grams} onChange={(e) => setGrams(e.target.value)} />
          </FormControl>
        </DialogContent>
        <Box sx={{ display: 'flex', gap: 1, justifyContent: 'flex-end' }}>
          <Button variant="plain" color="neutral" onClick={onClose} disabled={adjust.isPending}>{tr('common.cancel')}</Button>
          <Button color="primary" loading={adjust.isPending} onClick={() => void submit()}>{tr('common.save')}</Button>
        </Box>
      </ModalDialog>
    </Modal>
  )
}
