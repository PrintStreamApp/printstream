/**
 * Constant tables and small notice helpers extracted from
 * `pages/PrintersView.tsx`.
 *
 * Owns the printers-dashboard module-level constants shared by the view and
 * its sub-components: localStorage preference keys, typed empty collections,
 * history pagination/sort options, the printer-settings label/description/
 * section tables, and the public-demo notices. These carry no React state;
 * keep new pure constant tables here rather than re-growing the view.
 */
import {
  type Printer,
  type PrinterCardContentSettings,
  type PrinterControllableLightNode,
  type PrinterModel,
  type PrinterPrintOptionKey,
  type PrinterSelectableAirductMode,
  type PrinterView,
  type PrintJob
} from '@printstream/shared'
import { toast } from './toast'
import { tr } from '../localization/i18n'

export const SUCCESS_COLOR = 'var(--joy-palette-success-500)'
export const FAILED_COLOR = 'var(--joy-palette-danger-500)'
export const CANCELLED_COLOR = 'var(--joy-palette-neutral-500)'
// Manually added usage (user-entered stats adjustments) in breakdown charts.
export const MANUAL_COLOR = 'var(--joy-palette-warning-500)'

export const DUAL_NOZZLE_PRINTER_MODELS: PrinterModel[] = ['X2D', 'H2D', 'H2DPRO', 'H2C']

export const EMPTY_PRINTERS: Printer[] = []
export const EMPTY_PRINT_JOBS: PrintJob[] = []
export const EMPTY_PRINTER_VIEWS: PrinterView[] = []
export const HISTORY_PAGE_SIZE_OPTIONS = [10, 25, 50] as const

/** History sort options, labelled in the current language. */
export function historySortOptions(): Array<{ value: 'date'; label: string }> {
  return [{ value: 'date', label: tr('printer.history.sort-date') }]
}

export const OVERVIEW_VIEW_OPTION_VALUE = '__overview__'
export const NEW_VIEW_OPTION_VALUE = '__new__'
/** The public-demo printer notice in the current language. */
export function publicDemoPrinterMutationNotice(): string {
  return tr('printer.demo.printer-mutation-notice')
}

/** The public-demo upload notice in the current language. */
export function publicDemoFileUploadNotice(): string {
  return tr('printer.demo.file-upload-notice')
}

export const DEMO_TEMP_UPLOAD_MAX_BYTES = 15 * 1024 * 1024
export const DISPATCHED_START_WARNING_TIMEOUT_MS = 60_000

export function showDemoPrinterMutationNotice(action: 'add' | 'edit' | 'delete'): void {
  const notice = publicDemoPrinterMutationNotice()
  const message = action === 'add'
    ? tr('printer.demo.adding-disabled', { notice })
    : action === 'edit'
      ? tr('printer.demo.editing-disabled', { notice })
      : tr('printer.demo.deleting-disabled', { notice })
  toast.info(message)
}

export function showDemoFileUploadNotice(): void {
  toast.info(publicDemoFileUploadNotice())
}

/**
 * Starting card-content settings for the single-printer view, used as the
 * default of an overridable workspace preference (the "Edit view" dialog), not
 * a hardcoded, non-editable layout. The single-printer card favors the
 * full-width camera over the thumbnail snapshot, so `fullWidthSnapshot` is on
 * and `cameraThumbnail` is off by default; every other block is shown.
 */
export const DEFAULT_SINGLE_PRINTER_CARD_CONTENT_SETTINGS: PrinterCardContentSettings = {
  nozzleTemperatures: true,
  bedTemperature: true,
  chamberTemperature: true,
  printSpeed: true,
  printStatus: true,
  hmsErrors: true,
  doorState: true,
  ductState: true,
  modelThumbnail: true,
  cameraThumbnail: false,
  fullWidthSnapshot: true,
  amsCards: true,
  footerControls: true
}

/** The print options in each section of the printer-settings dialog, in display order. */
const PRINTER_SETTINGS_SECTION_OPTIONS: Array<{ title: () => string; options: PrinterPrintOptionKey[] }> = [
  {
    title: () => tr('printer.settings.section-ai-monitoring'),
    options: [
      'aiMonitoring',
      'spaghettiDetection',
      'purgeChutePileupDetection',
      'nozzleClumpingDetection',
      'airPrintingDetection',
      'foreignObjectDetection',
      'printedPartDisplacementDetection'
    ]
  },
  {
    title: () => tr('printer.settings.section-protection'),
    options: [
      'firstLayerInspection',
      'buildPlateTypeDetection',
      'buildPlateAlignmentDetection',
      'autoRecovery',
      'filamentTangleDetection',
      'sensorAirPrintingDetection',
      'idleHeatingProtection',
      'promptSound'
    ]
  },
  {
    title: () => tr('printer.settings.section-camera-storage'),
    options: ['printStatusSnapshot', 'cameraAutoRecord', 'storeSentFilesOnExternalStorage']
  }
]

/** A print option's name in the current language. */
const PRINTER_SETTING_LABELS: Record<PrinterPrintOptionKey, () => string> = {
  aiMonitoring: () => tr('printer.settings.ai-monitoring'),
  spaghettiDetection: () => tr('printer.settings.spaghetti-detection'),
  purgeChutePileupDetection: () => tr('printer.settings.purge-chute-pileup-detection'),
  nozzleClumpingDetection: () => tr('printer.settings.nozzle-clumping-detection'),
  airPrintingDetection: () => tr('printer.settings.air-printing-detection'),
  firstLayerInspection: () => tr('printer.settings.first-layer-inspection'),
  autoRecovery: () => tr('printer.settings.auto-recovery'),
  promptSound: () => tr('printer.settings.prompt-sound'),
  filamentTangleDetection: () => tr('printer.settings.filament-tangle-detection'),
  foreignObjectDetection: () => tr('printer.settings.foreign-object-detection'),
  printedPartDisplacementDetection: () => tr('printer.settings.printed-part-displacement-detection'),
  buildPlateTypeDetection: () => tr('printer.settings.build-plate-type-detection'),
  buildPlateAlignmentDetection: () => tr('printer.settings.build-plate-alignment-detection'),
  idleHeatingProtection: () => tr('printer.settings.idle-heating-protection'),
  printStatusSnapshot: () => tr('printer.settings.print-status-snapshot'),
  storeSentFilesOnExternalStorage: () => tr('printer.settings.store-sent-files-on-external-storage'),
  cameraAutoRecord: () => tr('printer.settings.camera-auto-record'),
  sensorAirPrintingDetection: () => tr('printer.settings.sensor-air-printing-detection')
}

/** A print option's explanation in the current language. */
const PRINTER_SETTING_DESCRIPTIONS: Record<PrinterPrintOptionKey, () => string> = {
  aiMonitoring: () => tr('printer.settings.ai-monitoring-description'),
  spaghettiDetection: () => tr('printer.settings.spaghetti-detection-description'),
  purgeChutePileupDetection: () => tr('printer.settings.purge-chute-pileup-detection-description'),
  nozzleClumpingDetection: () => tr('printer.settings.nozzle-clumping-detection-description'),
  airPrintingDetection: () => tr('printer.settings.air-printing-detection-description'),
  firstLayerInspection: () => tr('printer.settings.first-layer-inspection-description'),
  autoRecovery: () => tr('printer.settings.auto-recovery-description'),
  promptSound: () => tr('printer.settings.prompt-sound-description'),
  filamentTangleDetection: () => tr('printer.settings.filament-tangle-detection-description'),
  foreignObjectDetection: () => tr('printer.settings.foreign-object-detection-description'),
  printedPartDisplacementDetection: () => tr('printer.settings.printed-part-displacement-detection-description'),
  buildPlateTypeDetection: () => tr('printer.settings.build-plate-type-detection-description'),
  buildPlateAlignmentDetection: () => tr('printer.settings.build-plate-alignment-detection-description'),
  idleHeatingProtection: () => tr('printer.settings.idle-heating-protection-description'),
  printStatusSnapshot: () => tr('printer.settings.print-status-snapshot-description'),
  storeSentFilesOnExternalStorage: () => tr('printer.settings.store-sent-files-on-external-storage-description'),
  cameraAutoRecord: () => tr('printer.settings.camera-auto-record-description'),
  sensorAirPrintingDetection: () => tr('printer.settings.sensor-air-printing-detection-description')
}

export function printerSettingsLabel(option: PrinterPrintOptionKey): string {
  return PRINTER_SETTING_LABELS[option]()
}

export function printerSettingsDescription(option: PrinterPrintOptionKey): string {
  return PRINTER_SETTING_DESCRIPTIONS[option]()
}

/** The printer-settings dialog's sections, titled in the current language. */
export function printerSettingsSections(): Array<{ title: string; options: PrinterPrintOptionKey[] }> {
  return PRINTER_SETTINGS_SECTION_OPTIONS.map((section) => ({ title: section.title(), options: section.options }))
}

export const AIR_MANAGEMENT_MODES: PrinterSelectableAirductMode[] = ['cooling', 'heating']
export const CONTROLLABLE_LIGHT_NODES: PrinterControllableLightNode[] = ['chamber', 'heatbed']
