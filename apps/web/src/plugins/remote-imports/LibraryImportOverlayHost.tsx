/** Persistent menu owner; load the import UI only after a user chooses a source. */
import { lazy } from 'react'
import { LazyDialogBoundary } from '../../components/LazyDialogBoundary'
import { closeLibraryImport, useLibraryImportLaunch } from './importLaunchStore'
import { useTr } from '../../localization/i18n'

const LibraryImportSession = lazy(async () => {
  const module = await import('./LibraryImportSession')
  return { default: module.LibraryImportSession }
})

export function LibraryImportOverlayHost() {
  const { tr } = useTr()
  const launch = useLibraryImportLaunch()
  return launch ? (
    <LazyDialogBoundary name="model import" pendingLabel={tr('remote-imports.lazy.opening-model-import')} failureTitle={tr('remote-imports.lazy.failed-model-import')} onClose={closeLibraryImport}>
      <LibraryImportSession launch={launch} />
    </LazyDialogBoundary>
  ) : null
}
