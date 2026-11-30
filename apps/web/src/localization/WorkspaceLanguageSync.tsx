/**
 * Keeps the shown language on the workspace's language (`GeneralSettings.language`, or the
 * browser's preferences for "Use system language"), for everyone in the workspace.
 *
 * A change reloads the app, because many screens cache text they computed and only a fresh start
 * switches every one of them. When the tab has work a reload would lose (`appBusy`: an open
 * dialog, an upload, unsaved edits), it asks first; "Later" leaves the switch to the next start.
 * Where the browser cannot remember the language across a reload (storage blocked), the language
 * switches in place instead, so the app never reloads in a loop. Inside the installed apps, the
 * host is told the shown language too (`syncNativeLocale`), so its menus and dialogs match.
 */
import { useEffect, useRef, useState } from 'react'
import TranslateRoundedIcon from '@mui/icons-material/TranslateRounded'
import { localeNames, type Locale } from '@printstream/shared'
import { ConfirmActionDialog } from '../components/ConfirmActionDialog'
import { isAppBusy } from '../lib/appBusy'
import { syncNativeLocale } from '../native/nativeLocale'
import { applyLocale, currentDisplayLocale, noteWorkspaceLanguage, useTr } from './i18n'

export interface WorkspaceLanguageSyncProps {
  /** The workspace's language; `undefined` until its settings load (nothing to do yet). */
  workspaceLanguage: Locale | null | undefined
  /** Reloads the page; replaced in tests. */
  reload?: () => void
}

/**
 * The default reload. Module-level so its identity never changes: the effect below lists `reload`,
 * and a function made per render would rerun it on every render, reopening the question (or
 * reloading) right after "Later".
 */
function reloadPage(): void {
  window.location.reload()
}

/** No declined language yet; distinct from `null`, which is a real choice ("Use system language"). */
const NOTHING_DECLINED = Symbol('nothing declined')

export function WorkspaceLanguageSync({ workspaceLanguage, reload = reloadPage }: WorkspaceLanguageSyncProps) {
  const { tr } = useTr()
  const [pending, setPending] = useState<Locale | null>(null)
  // The workspace language whose switch the user put off with "Later". It holds until the workspace
  // language changes again, so a later render (or a caller passing a new `reload`) never asks twice.
  const declined = useRef<Locale | null | typeof NOTHING_DECLINED>(NOTHING_DECLINED)

  useEffect(() => {
    if (workspaceLanguage === undefined) return
    if (declined.current !== NOTHING_DECLINED && declined.current !== workspaceLanguage) declined.current = NOTHING_DECLINED
    const { changed, next, remembered } = noteWorkspaceLanguage(workspaceLanguage)
    if (!changed) {
      setPending(null)
      // The installed apps' own text follows the language shown here.
      void syncNativeLocale(currentDisplayLocale(), workspaceLanguage)
      return
    }
    if (!remembered) {
      void applyLocale(next).then(() => syncNativeLocale(next, workspaceLanguage))
      return
    }
    // "Later" for this language: the switch waits for the next start.
    if (declined.current === workspaceLanguage) return
    if (isAppBusy()) {
      setPending(next)
      return
    }
    reload()
  }, [workspaceLanguage, reload])

  /** "Later": closes the question and remembers it was put off for this workspace language. */
  const putOff = () => {
    if (workspaceLanguage !== undefined) declined.current = workspaceLanguage
    setPending(null)
  }

  return (
    <ConfirmActionDialog
      open={pending !== null}
      title={tr('settings.language.switch-title')}
      description={tr('settings.language.switch-description', { language: pending ? localeNames[pending] : '' })}
      confirmLabel={tr('settings.language.switch-now')}
      cancelLabel={tr('settings.language.switch-later')}
      color="primary"
      confirmDecorator={<TranslateRoundedIcon />}
      onClose={putOff}
      onConfirm={reload}
    />
  )
}
