/** Lazy host for previewing a public slice that remains entirely in the browser. */
import { lazy } from 'react'
import { LazyDialogBoundary } from '../../components/LazyDialogBoundary'
import type { InMemoryGcodePreviewSource } from './lib/inMemoryGcodePreview'
import { useTr } from '../../localization/i18n'

const PreviewView = lazy(() => import('./PreviewView').then((module) => ({ default: module.PreviewView })))

export function PublicGcodePreview({ source, plateIndex, onClose }: {
  source: InMemoryGcodePreviewSource
  plateIndex?: number
  onClose: () => void
}) {
  const { tr } = useTr()
  return (
    <LazyDialogBoundary variant="preview" name="G-code preview" pendingLabel={tr('editor.preview.lazy.opening-gcode-preview')} failureTitle={tr('editor.preview.lazy.failed-gcode-preview')} onClose={onClose}>
      <PreviewView inMemoryGcode={source} previewPlateIndex={plateIndex} onPreviewClose={onClose} />
    </LazyDialogBoundary>
  )
}
