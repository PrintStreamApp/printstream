/** The small "?" that lists what the keys and held modifiers do in the 3MF project editor. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Box, Dropdown, IconButton, Menu, MenuButton, Stack, Typography } from '@mui/joy'
import HelpOutlineRoundedIcon from '@mui/icons-material/HelpOutlineRounded'
import { useTr } from '../../localization/i18n'
import { CONTEXT_MENU_POPPER_MODIFIERS } from './contextMenuChrome'
import { EDITOR_POPUP_Z_INDEX } from './editorLayers'

interface Shortcut {
  keys: string[]
  description: string
}

/** A single keyboard-key chip, styled like markdown `code`/`<kbd>`. */
function KeyCap({ children }: { children: ReactNode }) {
  return (
    <Box
      component="kbd"
      sx={{
        display: 'inline-flex',
        alignItems: 'center',
        px: 0.5,
        minWidth: '1.4em',
        justifyContent: 'center',
        borderRadius: 'xs',
        border: '1px solid',
        borderColor: 'neutral.outlinedBorder',
        borderBottomWidth: 2,
        bgcolor: 'background.level1',
        fontFamily: 'code',
        fontSize: '0.7rem',
        lineHeight: 1.7,
        whiteSpace: 'nowrap'
      }}
    >
      {children}
    </Box>
  )
}

/** The shortcuts by what the user is doing, in the order of the tools. */
function useShortcutGroups(): Array<{ title: string; shortcuts: Shortcut[] }> {
  const { tr } = useTr()
  return [
    {
      title: tr('editor.shortcuts.group-tools'),
      shortcuts: [
        { keys: ['M', 'R', 'S'], description: tr('editor.shortcuts.transform-tools') },
        { keys: ['F'], description: tr('editor.shortcuts.place-on-face') },
        { keys: ['C'], description: tr('editor.shortcuts.cut') },
        { keys: ['A'], description: tr('editor.shortcuts.arrange-all') },
        { keys: ['Shift', 'A'], description: tr('editor.shortcuts.arrange-plate') },
        { keys: ['Shift', 'R'], description: tr('editor.shortcuts.auto-orient') },
        { keys: ['1-9'], description: tr('editor.shortcuts.set-material') }
      ]
    },
    {
      title: tr('editor.shortcuts.group-move'),
      shortcuts: [
        { keys: ['↑↓←→'], description: tr('editor.shortcuts.move-10') },
        { keys: ['Shift', '↑↓←→'], description: tr('editor.shortcuts.move-1') },
        { keys: ['Ctrl/Cmd', '↑↓←→'], description: tr('editor.shortcuts.move-tenth') },
        { keys: ['[', ']'], description: tr('editor.shortcuts.rotate-about-z') }
      ]
    },
    {
      title: tr('editor.shortcuts.group-drag'),
      shortcuts: [
        { keys: ['R'], description: tr('editor.shortcuts.rotate-steps') },
        { keys: ['S', 'Shift'], description: tr('editor.shortcuts.scale-steps') },
        { keys: ['S', 'Ctrl/Cmd'], description: tr('editor.shortcuts.scale-one-side') }
      ]
    },
    {
      title: tr('editor.shortcuts.group-edit'),
      shortcuts: [
        { keys: ['Ctrl/Cmd', 'A'], description: tr('editor.shortcuts.select-all') },
        { keys: ['Ctrl/Cmd', 'C', 'X', 'V'], description: tr('editor.shortcuts.clipboard') },
        { keys: ['Ctrl/Cmd', 'D'], description: tr('editor.shortcuts.duplicate') },
        { keys: ['Ctrl/Cmd', 'K'], description: tr('editor.shortcuts.clone') },
        { keys: ['Del'], description: tr('editor.shortcuts.remove') }
      ]
    }
  ]
}

export function KeyboardHelpButton() {
  const { tr } = useTr()
  const groups = useShortcutGroups()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLButtonElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)

  // The list has no entry to focus, so it would not notice Escape or a press outside by itself. Both
  // are caught before the editor sees them: that Escape is for the list, not for the open tool.
  useEffect(() => {
    if (!open) return undefined
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setOpen(false)
    }
    const onPointerDown = ({ target }: PointerEvent) => {
      const isInside = target instanceof Node && (listRef.current?.contains(target) || rootRef.current?.contains(target))
      if (!isInside) setOpen(false)
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [open])

  // Click-driven popup (not a hover Tooltip) so it also opens on touch devices.
  return (
    <Dropdown open={open} onOpenChange={(_event, next) => setOpen(next)}>
      <MenuButton
        ref={rootRef}
        slots={{ root: IconButton }}
        slotProps={{ root: { size: 'sm', variant: 'soft', color: 'neutral', 'aria-label': tr('editor.shortcuts.title') } }}
      >
        <HelpOutlineRoundedIcon />
      </MenuButton>
      <Menu
        ref={listRef}
        placement="bottom-start"
        // The list is longer than a phone has room for below the button, so it may cover it.
        modifiers={CONTEXT_MENU_POPPER_MODIFIERS}
        sx={{ zIndex: EDITOR_POPUP_Z_INDEX, p: 1.25, width: 'min(340px, calc(100vw - 16px))', maxHeight: 'min(80dvh, 640px)', overflow: 'auto' }}
      >
        <Typography level="title-sm" sx={{ mb: 0.75 }}>{tr('editor.shortcuts.title')}</Typography>
        <Stack spacing={1}>
          {groups.map((group) => (
            <Stack key={group.title} spacing={0.5}>
              <Typography level="body-xs" textColor="text.tertiary">{group.title}</Typography>
              {group.shortcuts.map((shortcut) => (
                <Stack key={shortcut.description} direction="row" spacing={0.75} alignItems="center">
                  <Stack direction="row" spacing={0.25} sx={{ flexShrink: 0 }}>
                    {shortcut.keys.map((key) => <KeyCap key={key}>{key}</KeyCap>)}
                  </Stack>
                  <Typography level="body-xs">{shortcut.description}</Typography>
                </Stack>
              ))}
            </Stack>
          ))}
        </Stack>
      </Menu>
    </Dropdown>
  )
}
