/**
 * In-flight engine installs, so a caller never holds a request open for one.
 *
 * An engine is 220-470 MB compressed and unpacks to over a gigabyte. On a fast
 * link that is seconds; on a slow one it is many minutes. Either way a
 * synchronous request is the wrong shape, it ties the outcome to a socket
 * staying up, and a wedged download becomes a caller waiting on a timeout long
 * enough that they assume the app is broken.
 *
 * So `POST /engines/:id/install` starts the work and answers immediately, and
 * this is where the answer to "how is it going" lives. Same shape as slicing
 * jobs, which solved this already.
 *
 * Deliberately in memory. A restart loses the record, which is correct: the
 * install died with the process, and the manifest, written only on success,
 * is the durable truth about what is actually installed.
 */
import { renderText, text, type LocalizedText } from '@printstream/shared'
import { sliceFailureBody } from '../slice-failure.js'

export type EngineInstallState = 'installing' | 'failed'

export interface EngineInstallStatus {
  state: EngineInstallState
  /** 0-1 while downloading; absent for phases with no measurable total. */
  fraction?: number
  /** English, for logs and older clients. */
  label: string
  /** `label` as catalog text, so the web shows it in the reader's language. */
  labelText: LocalizedText
  /** English failure reason. */
  error?: string
  /** The failure reason as catalog text, when PrintStream worded it. */
  errorText?: LocalizedText
  startedAt: number
}

const inFlight = new Map<string, EngineInstallStatus>()

export function beginInstall(id: string): void {
  const labelText = text('slicer.engine-install.starting')
  inFlight.set(id, { state: 'installing', label: renderText('en-US', labelText), labelText, startedAt: Date.now() })
}

/** Records the install's current step, worded as catalog text, and its 0-1 progress when known. */
export function reportInstall(id: string, labelText: LocalizedText, fraction?: number): void {
  const current = inFlight.get(id)
  if (!current || current.state !== 'installing') return
  inFlight.set(id, { ...current, label: renderText('en-US', labelText), labelText, fraction })
}

/** Clears the record: the manifest now says what happened. */
export function finishInstall(id: string): void {
  inFlight.delete(id)
}

/**
 * Kept, not cleared, so the UI can say WHY rather than silently reverting to
 * "not installed", which reads as the click having done nothing.
 */
export function failInstall(id: string, error: unknown): void {
  const current = inFlight.get(id)
  const labelText = text('slicer.engine-install.failed')
  inFlight.set(id, {
    state: 'failed',
    label: renderText('en-US', labelText),
    labelText,
    ...installFailureReason(error),
    startedAt: current?.startedAt ?? Date.now()
  })
}

/**
 * Why an install failed: PrintStream's own refusal as English and catalog text, another error's
 * English alone (a download or filesystem error from elsewhere), or the generic failure.
 */
function installFailureReason(error: unknown): { error: string; errorText?: LocalizedText } {
  if (typeof error === 'string' && error) return { error }
  return sliceFailureBody(error, text('slicer.engine-install.failed'))
}

/**
 * The in-flight install as the health payload carries it: the step's English and catalog text and
 * its progress, so whoever is waiting to slice sees it in their language.
 */
export function installHealthSummary(status: EngineInstallStatus): Pick<EngineInstallStatus, 'state' | 'label' | 'labelText' | 'fraction'> {
  return { state: status.state, label: status.label, labelText: status.labelText, fraction: status.fraction }
}

export function installStatus(id: string): EngineInstallStatus | null {
  return inFlight.get(id) ?? null
}

/**
 * Whatever install is in flight, for callers that do not know an engine id.
 *
 * The health payload needs this: someone waiting to slice on a fresh container
 * is waiting on "the engine", and asking them to know which one is asking them
 * to know something only the catalogue does. At most one install runs at a
 * time, so the first entry is the answer.
 */
export function anyInstallStatus(): (EngineInstallStatus & { id: string }) | null {
  for (const [id, status] of inFlight) {
    if (status.state === 'installing') return { ...status, id }
  }
  return null
}

/** Whether an install is already running, so a second click does not start one. */
export function isInstalling(id: string): boolean {
  return inFlight.get(id)?.state === 'installing'
}
