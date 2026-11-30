import { isApiErrorCode } from '@printstream/shared'

export interface ErrorToastMeta {
  suppressGlobalErrorToast?: boolean
}

/**
 * The passive sign-in and permission refusals, by error code. The English is the fallback for an
 * older server that sends no code; matching the shown text would stop working once it is translated.
 */
const PASSIVE_AUTH_QUERY_ERRORS: ReadonlyArray<{ code: string; english: string }> = [
  { code: 'error.auth.authentication-required', english: 'Authentication required.' },
  { code: 'error.auth.permission-required', english: 'You do not have permission to perform this action.' }
]

export function shouldSuppressGlobalErrorToast(meta: unknown): boolean {
  if (!meta || typeof meta !== 'object') {
    return false
  }

  return (meta as ErrorToastMeta).suppressGlobalErrorToast === true
}

/** Whether a failed background query was only refused for sign-in or permission, which the screen already shows. */
export function shouldSuppressPassiveAuthQueryError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return PASSIVE_AUTH_QUERY_ERRORS.some(({ code, english }) => {
    if (isApiErrorCode(error, code, english)) return true
    // An error with no response body (thrown before or outside a request) is still matched by its
    // English text.
    return !('payload' in error) && error.message === english
  })
}