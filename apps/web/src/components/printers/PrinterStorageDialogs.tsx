/**
 * The three printer SD-storage browsers reachable from the card's actions menu, general files,
 * sliced models, and timelapses, each a {@link PrinterStorageModal} preset. Grouped out of
 * PrinterCard so the card's render tree isn't cluttered with three near-identical modal configs.
 */
import type { Printer } from '@printstream/shared'
import { PrinterStorageModal } from '../../components/PrinterStorageModal'
import { useTr } from '../../localization/i18n'

export interface PrinterStorageDialogsProps {
  printer: Printer
  canDispatchPrints: boolean
  canManagePrinter: boolean
  canDownloadPrinterStorage: boolean
  demoMode: boolean
  storageOpen: boolean
  modelsOpen: boolean
  timelapsesOpen: boolean
  onCloseStorage: () => void
  onCloseModels: () => void
  onCloseTimelapses: () => void
}

export function PrinterStorageDialogs({
  printer,
  canDispatchPrints,
  canManagePrinter,
  canDownloadPrinterStorage,
  demoMode,
  storageOpen,
  modelsOpen,
  timelapsesOpen,
  onCloseStorage,
  onCloseModels,
  onCloseTimelapses
}: PrinterStorageDialogsProps) {
  const { tr } = useTr()
  return (
    <>
      {storageOpen && (
        <PrinterStorageModal
          printer={printer}
          allowPrint={canDispatchPrints}
          allowUpload={canManagePrinter && !demoMode}
          allowDownload={canDownloadPrinterStorage}
          allowManage={canManagePrinter}
          onClose={onCloseStorage}
        />
      )}
      {modelsOpen && (
        <PrinterStorageModal
          printer={printer}
          title={tr('printer.storage.models-title', { name: printer.name })}
          description={tr('printer.storage.models-description')}
          acceptExtensions={/\.(3mf|gcode)$/i}
          previewKind="model"
          flat
          allowPrint={canDispatchPrints}
          allowDownload={canDownloadPrinterStorage}
          allowManage={canManagePrinter}
          allowUpload={false}
          onClose={onCloseModels}
        />
      )}
      {timelapsesOpen && (
        <PrinterStorageModal
          printer={printer}
          title={tr('printer.storage.timelapses-title', { name: printer.name })}
          description={tr('printer.storage.timelapses-description')}
          initialPath="/timelapse"
          acceptExtensions={/\.mp4$/i}
          previewKind="timelapse"
          flat
          allowPrint={false}
          allowDownload={canDownloadPrinterStorage}
          allowManage={canManagePrinter}
          allowUpload={false}
          onClose={onCloseTimelapses}
        />
      )}
    </>
  )
}
