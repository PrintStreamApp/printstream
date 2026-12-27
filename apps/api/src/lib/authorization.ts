/**
 * Request-level authorization helpers.
 *
 * These guards intentionally become active only once auth is enabled for the
 * request. That lets the codebase start annotating privileged routes now
 * without breaking today's unauthenticated installs.
 */
import type { NextFunction, Request, Response } from 'express'
import { AUTH_PROVIDERS_MANAGE_PERMISSION, renderText, resolvePermissionScope, text, type PermissionScope } from '@printstream/shared'
import { noteRequestAuditPermission } from './audit-logs.js'
import { authUsesExplicitPermissions, requestHasPermission } from './auth-context.js'
import { forbidden, unauthorized } from './http-error.js'

/** The 401 every guard throws, as catalog text. */
export const AUTHENTICATION_REQUIRED_TEXT = text('error.auth.authentication-required')
/** The 403 every guard throws, as catalog text. */
export const PERMISSION_REQUIRED_TEXT = text('error.auth.permission-required')
/** {@link AUTHENTICATION_REQUIRED_TEXT} in English, for channels that carry plain text (the WebSocket upgrade). */
export const AUTHENTICATION_REQUIRED_MESSAGE = renderText('en-US', AUTHENTICATION_REQUIRED_TEXT)
/** {@link PERMISSION_REQUIRED_TEXT} in English, for channels that carry plain text (WebSocket replies). */
export const PERMISSION_REQUIRED_MESSAGE = renderText('en-US', PERMISSION_REQUIRED_TEXT)

export function requestIsAuthenticated(request: Request): boolean {
  return request.auth.actor.type !== 'anonymous'
}

function shouldBypassPermissionEnforcement(request: Request, permission: PermissionScope): boolean {
  if (authUsesExplicitPermissions(request.auth)) {
    return false
  }

  if (request.workspace != null) {
    return true
  }

  return request.auth.actor.type === 'anonymous'
    && resolvePermissionScope(permission) === AUTH_PROVIDERS_MANAGE_PERMISSION
}

function shouldEnforcePermission(request: Request, permission: PermissionScope): boolean {
  return !shouldBypassPermissionEnforcement(request, permission)
}

export function assertRequestPermission(request: Request, permission: PermissionScope, input: {
  unauthenticatedMessage?: string
  forbiddenMessage?: string
} = {}): void {
  noteRequestAuditPermission(request, permission)
  if (!shouldEnforcePermission(request, permission)) return
  if (!requestIsAuthenticated(request) && !request.auth.publicDemoGuest) {
    throw unauthorized(input.unauthenticatedMessage ?? AUTHENTICATION_REQUIRED_TEXT)
  }
  if (!requestHasPermission(request, permission)) {
    throw forbidden(input.forbiddenMessage ?? PERMISSION_REQUIRED_TEXT)
  }
}

/** Like {@link assertRequestPermission}, satisfied by any one of the permissions, which is the one audited. */
export function assertAnyRequestPermission(request: Request, permissions: readonly [PermissionScope, ...PermissionScope[]]): void {
  const held = permissions.find((permission) => !shouldEnforcePermission(request, permission) || requestHasPermission(request, permission))
  assertRequestPermission(request, held ?? permissions[0])
}

export function requireRequestPermission(permission: PermissionScope, input: {
  unauthenticatedMessage?: string
  forbiddenMessage?: string
} = {}) {
  return (request: Request, _response: Response, next: NextFunction): void => {
    try {
      assertRequestPermission(request, permission, input)
      next()
    } catch (error) {
      next(error)
    }
  }
}

/**
 * Middleware that requires an authenticated human user with a specific permission.
 */
export function requireAuthenticatedRequestPermission(permission: PermissionScope) {
  return (request: Request, _response: Response, next: NextFunction): void => {
    try {
      noteRequestAuditPermission(request, permission)
      if (request.auth.actor.type !== 'user') {
        throw unauthorized(AUTHENTICATION_REQUIRED_TEXT)
      }
      if (shouldEnforcePermission(request, permission) && !requestHasPermission(request, permission)) {
        throw forbidden(PERMISSION_REQUIRED_TEXT)
      }
      next()
    } catch (error) {
      next(error)
    }
  }
}

/**
 * Middleware that requires the request actor to be an authenticated user.
 */
export function requireAuthenticatedCurrentUser() {
  return (request: Request, _response: Response, next: NextFunction): void => {
    try {
      if (request.auth.actor.type !== 'user') {
        throw unauthorized(AUTHENTICATION_REQUIRED_TEXT)
      }
      next()
    } catch (error) {
      next(error)
    }
  }
}