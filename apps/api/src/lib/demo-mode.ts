/**
 * Helpers for public demo restrictions.
 *
 * The public demo keeps printer control interactive but blocks printer
 * inventory mutations so the seeded fleet remains stable.
 */
import {
  PRINTERS_MANAGE_PERMISSION,
  renderText,
  text,
  type LocalizedText,
  type Permission
} from '@printstream/shared'
import type { Request } from 'express'
import { forbidden } from './http-error.js'
import { requestHasPermission } from './auth-context.js'
import { isPublicDemoWorkspace } from './public-demo-policy.js'

// The public demo's refusals, as catalog text. The English `*_MESSAGE` forms are what the API's
// `error` field carries, which tests compare against.
const DEMO_PRINTER_MUTATION_TEXT = text('error.demo.printer-setup-disabled')
const DEMO_FILE_UPLOAD_TEXT = text('error.demo.file-uploads-disabled')
const DEMO_SETTINGS_MUTATION_TEXT = text('error.demo.settings-disabled')
const DEMO_AUTH_MUTATION_TEXT = text('error.demo.auth-disabled')
export const DEMO_PRINTER_MUTATION_MESSAGE = renderText('en-US', DEMO_PRINTER_MUTATION_TEXT)
export const DEMO_FILE_UPLOAD_MESSAGE = renderText('en-US', DEMO_FILE_UPLOAD_TEXT)
export const DEMO_SETTINGS_MUTATION_MESSAGE = renderText('en-US', DEMO_SETTINGS_MUTATION_TEXT)
export const DEMO_AUTH_MUTATION_MESSAGE = renderText('en-US', DEMO_AUTH_MUTATION_TEXT)
export const DEMO_PRINTER_MUTATION_BYPASS_PERMISSION = PRINTERS_MANAGE_PERMISSION

export function requestHasDemoModeRestrictions(request: Request): boolean {
  return request.auth.runtimePolicy.demoMode || isPublicDemoWorkspace(request.workspace ?? null)
}

function assertDemoModeAllowsAction(request: Request, input: {
  message: string | LocalizedText
  bypassPermission?: Permission
}): void {
  if (!requestHasDemoModeRestrictions(request)) return
  if (input.bypassPermission && requestHasPermission(request, input.bypassPermission)) return
  throw forbidden(input.message)
}

export function assertPrinterMutationsAllowed(request: Request): void {
  assertDemoModeAllowsAction(request, {
    message: DEMO_PRINTER_MUTATION_TEXT,
    bypassPermission: DEMO_PRINTER_MUTATION_BYPASS_PERMISSION
  })
}

export function assertFileUploadsAllowed(request: Request, bypassPermission?: Permission): void {
  assertDemoModeAllowsAction(request, {
    message: DEMO_FILE_UPLOAD_TEXT,
    bypassPermission
  })
}

export function assertSettingsMutationsAllowed(request: Request): void {
  if (requestHasDemoModeRestrictions(request)) {
    throw forbidden(DEMO_SETTINGS_MUTATION_TEXT)
  }
}

export function assertAuthMutationsAllowed(request: Request): void {
  if (requestHasDemoModeRestrictions(request)) {
    throw forbidden(DEMO_AUTH_MUTATION_TEXT)
  }
}

export function assertDemoModeAllowsWithPermission(request: Request, input: {
  message: string
  bypassPermission: Permission
}): void {
  if (requestHasDemoModeRestrictions(request) && !requestHasPermission(request, input.bypassPermission)) {
    throw forbidden(input.message)
  }
}