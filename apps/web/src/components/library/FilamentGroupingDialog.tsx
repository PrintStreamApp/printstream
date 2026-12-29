/**
 * Two-nozzle filament grouping for the slice settings surface.
 *
 * Filament saving hands the grouping to the slicer, which works it out from the real order the
 * materials are printed in, as BambuStudio does by default. The other automatic modes are solved
 * here, because the slicer cannot be told what is loaded in the printer, and Custom edits the same
 * assignment map directly. Whatever is solved or edited here persists through the existing
 * material-to-toolhead contract used by save and slice.
 */
import { useMemo, useState } from 'react'
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  DialogActions,
  ModalClose,
  Stack,
  Typography
} from '@mui/joy'
import SwapHorizRoundedIcon from '@mui/icons-material/SwapHorizRounded'
import {
  solveFilamentGrouping,
  type FilamentGroupingMode
} from '@printstream/shared'
import { HelperText } from '../HelperText'
import { BackAwareModal } from '../BackAwareModal'
import { ScrollableDialogBody, ScrollableModalDialog } from '../ScrollableDialog'
import { filamentPrintsOnToolhead, findUnprintableGrouping, type GroupingToolhead } from '../../lib/filamentGroupingRules'
import type { GroupingFilament, GroupingFilamentConfigs } from './useGroupingFilamentConfigs'
import { useTr } from '../../localization/i18n'

/** A translator, as `useTr` returns. */
type Translate = ReturnType<typeof useTr>['tr']

type GroupingChoice = FilamentGroupingMode | 'custom'

interface FilamentGroupingDialogProps {
  open: boolean
  filaments: GroupingFilament[]
  toolheads: [GroupingToolhead, GroupingToolhead]
  /** The nozzle each material is on now; empty while the slicer does the grouping. */
  initialAssignments: Record<number, string>
  /** Whether the current grouping is the user's own, which opens the dialog on Custom. */
  groupedByHand: boolean
  /** What each material's profile allows, resolved by the host so its check before slicing agrees. */
  profiles: GroupingFilamentConfigs
  flushVolumes: number[][] | null
  qualityAvailable: boolean
  matchAvailable: boolean
  onClose: () => void
  /** Null hands the grouping to the slicer; a map is a grouping to keep. */
  onApply: (assignments: Record<number, string> | null) => void
}

/** Offers automatic or manual two-nozzle grouping within what each material's profile allows. */
export function FilamentGroupingDialog({
  open,
  filaments,
  toolheads,
  initialAssignments,
  groupedByHand,
  profiles,
  flushVolumes,
  qualityAvailable,
  matchAvailable,
  onClose,
  onApply
}: FilamentGroupingDialogProps): JSX.Element {
  const { tr } = useTr()
  const [mode, setMode] = useState<GroupingChoice>(groupedByHand ? 'custom' : 'saving')
  const [assignments, setAssignments] = useState<Record<number, string>>(initialAssignments)
  const { configs, loading, error } = profiles

  // A material tied to a loaded spool can only print on the nozzle that spool feeds, which the
  // slicer cannot be told. Saving is then solved here, as the other automatic modes are.
  const slicerGroups = mode === 'saving' && !filaments.some((filament) => filament.spoolToolheadId)

  /** Solve one automatic mode here, within what each material's profile allows. */
  const solutions = useMemo(() => {
    if (loading || error) {
      return null
    }

    const solve = (solverMode: FilamentGroupingMode) => solveFilamentGrouping({
      mode: solverMode,
      toolheadIds: [toolheads[0].id, toolheads[1].id],
      filaments: filaments.map((filament) => ({
        id: filament.id,
        compatibleToolheadIds: toolheads
          .filter((toolhead) => filamentPrintsOnToolhead(configs[filament.id], toolhead))
          .map((toolhead) => toolhead.id),
        loadedToolheadId: filament.loadedToolheadId,
        qualityPenaltyByToolheadId: Object.fromEntries(toolheads.map((toolhead) => [
          toolhead.id,
          toolhead.preferSupport === filament.supportOnly ? 0 : 100
        ]))
      })),
      flushVolumes
    })

    return { saving: solve('saving'), match: solve('match'), quality: solve('quality') }
  }, [configs, error, filaments, flushVolumes, loading, toolheads])

  const automatic = mode === 'custom' || slicerGroups ? null : solutions?.[mode] ?? null

  // Custom never shows a material without a nozzle: one that has none yet (the slicer was doing
  // the grouping) starts where the filament-saving estimate puts it.
  const customAssignments = useMemo(() => Object.fromEntries(filaments.map((filament) => [
    filament.id,
    assignments[filament.id] ?? solutions?.saving?.assignments[filament.id] ?? toolheads[0].id
  ])), [assignments, filaments, solutions, toolheads])

  const displayedAssignments = mode === 'custom' ? customAssignments : automatic?.assignments ?? customAssignments
  const automaticModeFailed = mode !== 'custom' && !slicerGroups && !automatic
  // Custom starts from the grouping in use, which may already hold a material on a nozzle that
  // cannot print it. It must be fixed here rather than found by a failed slice.
  const unprintable = mode === 'custom' ? findUnprintableGrouping(filaments, customAssignments, configs, toolheads) : []
  const invalid = !slicerGroups && (automaticModeFailed || unprintable.length > 0)

  const selectMode = (next: GroupingChoice) => {
    if (next === 'custom') {
      setAssignments(displayedAssignments)
    }

    setMode(next)
  }

  const move = (filamentId: number, toolheadId: string) => {
    const config = configs[filamentId]
    const toolhead = toolheads.find((candidate) => candidate.id === toolheadId)

    if (!toolhead || !filamentPrintsOnToolhead(config, toolhead)) {
      return
    }

    setAssignments((current) => ({ ...current, [filamentId]: toolheadId }))
  }

  return (
    <BackAwareModal open={open} onClose={onClose}>
      <ScrollableModalDialog sx={{ width: '100%', maxWidth: 720 }}>
        <ModalClose />
        <Typography level="h4">{tr('library.materials.filament-grouping')}</Typography>
        <ScrollableDialogBody sx={{ mt: 1.5, px: 0 }}>
          <Stack spacing={1.5}>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={0.75}>
              <ModeButton
                selected={mode === 'saving'}
                onClick={() => selectMode('saving')}
                label={tr('library.materials.grouping-saving')}
                detail={tr('library.materials.grouping-saving-detail')}
              />
              {matchAvailable && (
                <ModeButton
                  selected={mode === 'match'}
                  onClick={() => selectMode('match')}
                  label={tr('library.materials.grouping-convenience')}
                  detail={tr('library.materials.grouping-convenience-detail')}
                />
              )}
              {qualityAvailable && (
                <ModeButton
                  selected={mode === 'quality'}
                  onClick={() => selectMode('quality')}
                  label={tr('library.materials.grouping-quality')}
                  detail={tr('library.materials.grouping-quality-detail')}
                />
              )}
              <ModeButton
                selected={mode === 'custom'}
                onClick={() => selectMode('custom')}
                label={tr('library.materials.grouping-custom')}
                detail={tr('library.materials.grouping-custom-detail')}
              />
            </Stack>

            {loading && (
              <Stack direction="row" spacing={1} alignItems="center">
                <CircularProgress size="sm" />
                <Typography level="body-sm">{tr('library.materials.grouping-checking')}</Typography>
              </Stack>
            )}
            {error && (
              <Alert color="danger" variant="soft">
                {error}
              </Alert>
            )}
            {!loading && !error && automaticModeFailed && (
              <Alert color="danger" variant="soft">{tr('library.materials.grouping-unprintable')}</Alert>
            )}
            {unprintable.length > 0 && (
              <Alert color="danger" variant="soft">
                <Stack spacing={0.25}>
                  {unprintable.map((issue) => (
                    <span key={issue.filamentId}>
                      {tr('library.materials.grouping-cannot-print', { nozzle: issue.toolheadLabel, material: issue.filamentLabel })}
                    </span>
                  ))}
                </Stack>
              </Alert>
            )}
            {slicerGroups && (
              <HelperText>{tr('library.materials.grouping-automatic-note')}</HelperText>
            )}

            {!slicerGroups && <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
              {toolheads.map((toolhead) => (
                <Box
                  key={toolhead.id}
                  sx={{
                    flex: 1,
                    border: '1px solid',
                    borderColor: 'divider',
                    borderRadius: 'sm',
                    p: 1
                  }}
                >
                  <Typography level="title-sm" sx={{ mb: 0.75 }}>{toolhead.label}</Typography>
                  <Stack spacing={0.5}>
                    {filaments.filter((filament) => displayedAssignments[filament.id] === toolhead.id).map((filament) => {
                      const other = toolheads.find((candidate) => candidate.id !== toolhead.id)!
                      const canMove = mode === 'custom' && filamentPrintsOnToolhead(configs[filament.id], other)
                      return (
                        <Button
                          key={filament.id}
                          type="button"
                          size="sm"
                          variant="soft"
                          color="neutral"
                          disabled={!canMove}
                          onClick={() => move(filament.id, other.id)}
                          startDecorator={(
                            <Box
                              sx={{
                                width: 13,
                                height: 13,
                                borderRadius: '50%',
                                bgcolor: filament.color,
                                border: '1px solid',
                                borderColor: 'divider'
                              }}
                            />
                          )}
                          endDecorator={canMove ? <SwapHorizRoundedIcon /> : undefined}
                          sx={{ justifyContent: 'flex-start' }}
                        >
                          {filament.label}
                        </Button>
                      )
                    })}
                    {!filaments.some((filament) => displayedAssignments[filament.id] === toolhead.id) && (
                      <Typography level="body-xs" textColor="text.tertiary">{tr('library.materials.grouping-no-materials')}</Typography>
                    )}
                  </Stack>
                </Box>
              ))}
            </Stack>}

            {automatic && (
              <Typography level="body-xs" textColor="text.tertiary">
                {describeAutomaticGrouping(tr, automatic, mode)}
              </Typography>
            )}
          </Stack>
        </ScrollableDialogBody>
        <DialogActions>
          <Button type="button" variant="plain" color="neutral" onClick={onClose}>{tr('common.cancel')}</Button>
          <Button
            type="button"
            disabled={loading || Boolean(error) || invalid}
            onClick={() => onApply(slicerGroups ? null : displayedAssignments)}
          >
            {tr('common.apply')}
          </Button>
        </DialogActions>
      </ScrollableModalDialog>
    </BackAwareModal>
  )
}

/** Summarizes whether the solver searched exhaustively and the impact of Convenience mode. */
function describeAutomaticGrouping(
  tr: Translate,
  result: NonNullable<ReturnType<typeof solveFilamentGrouping>>,
  mode: GroupingChoice
): string {
  const searchDescription = result.exhaustive
    ? tr('library.materials.grouping-exhaustive')
    : tr('library.materials.grouping-bounded')

  if (mode !== 'match') {
    return searchDescription
  }

  return tr('library.materials.grouping-moved', { search: searchDescription, count: result.movedCount })
}

interface ModeButtonProps {
  selected: boolean
  onClick: () => void
  label: string
  detail: string
}

/** One strategy selector with a concise explanation of its optimization goal. */
function ModeButton({ selected, onClick, label, detail }: ModeButtonProps) {
  return (
    <Button
      type="button"
      variant={selected ? 'solid' : 'soft'}
      color={selected ? 'primary' : 'neutral'}
      onClick={onClick}
      sx={{ flex: 1 }}
    >
      <Stack>
        <span>{label}</span>
        <Typography level="body-xs" textColor="inherit">{detail}</Typography>
      </Stack>
    </Button>
  )
}
