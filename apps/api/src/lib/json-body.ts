/**
 * JSON request bodies: how large one may be, and how much it may hold.
 *
 * The standard limits fit every ordinary request. The few routes that carry a whole project or
 * preset get more, once the request is known to come from someone who may use the workspace.
 *
 * Both the bytes and the number of values are limited; see `json-limits.ts` in the shared package.
 */
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express'
import { exceedsJsonLimits, text, type JsonLimits } from '@printstream/shared'
import { authUsesExplicitPermissions } from './auth-context.js'
import { badRequest, HttpError } from './http-error.js'

interface JsonBodyLimits extends JsonLimits {
  maxBytes: number
}

/**
 * Every route not listed below. The largest ordinary bodies are lists of ids for a bulk action: at
 * about 30 bytes an id, the byte limit allows roughly 35,000 of them.
 */
export const STANDARD_JSON_LIMITS: JsonBodyLimits = {
  maxBytes: 1024 * 1024,
  maxArrayItems: 50_000,
  maxObjectEntries: 50_000,
  maxContainers: 10_000
}

/**
 * A project edit or an imported preset. Triangle paint is the large part of an edit: one short
 * object entry for each painted triangle, so entries stay above what the byte limit can hold.
 */
export const LARGE_JSON_LIMITS: JsonBodyLimits = {
  maxBytes: 4 * 1024 * 1024,
  maxArrayItems: 100_000,
  maxObjectEntries: 400_000,
  maxContainers: 25_000
}

/** The routes that carry a whole project edit or preset. */
const LARGE_JSON_ROUTES = new Set([
  '/api/editor/save',
  '/api/editor/export-3mf',
  '/api/slicing/jobs',
  '/api/slicing/profiles'
])

/**
 * The exact bytes received, for a webhook that verifies a signature over them. Set by both parsers.
 */
export type RequestWithRawBody = Request & { rawBody?: Buffer }

/** A JSON parser that refuses a body over the limits before parsing it. */
function createJsonParser(limits: JsonBodyLimits): RequestHandler {
  const parse = express.json({
    limit: limits.maxBytes,
    verify: (request, _response, buffer, encoding) => {
      // The count reads UTF-8, which is what JSON is. Anything else is refused, not miscounted.
      if (encoding.toLowerCase() !== 'utf-8') throw new HttpError(415, text('validation.request-invalid'))
      if (exceedsJsonLimits(buffer, limits)) throw new HttpError(413, text('error.request.too-large'))
      ;(request as RequestWithRawBody).rawBody = buffer
    }
  })

  return (request, response, next) => {
    parse(request, response, (error?: unknown) => { next(error === undefined ? undefined : jsonBodyError(error)) })
  }
}

/** The response error for a body the parser refused, instead of a generic server error. */
function jsonBodyError(error: unknown): unknown {
  if (error instanceof HttpError) return error
  const { type } = error as { type?: unknown }
  if (type === 'entity.too.large') return new HttpError(413, text('error.request.too-large'))
  if (type === 'entity.parse.failed') return badRequest(text('validation.request-invalid'))
  return error
}

const parseStandard = createJsonParser(STANDARD_JSON_LIMITS)
const parseLarge = createJsonParser(LARGE_JSON_LIMITS)

function isLargeJsonRoute(request: Request): boolean {
  return request.method === 'POST' && LARGE_JSON_ROUTES.has(request.path)
}

/** Parses the body of every route except those {@link parseLargeJsonBody} handles. */
export function parseJsonBody(request: Request, response: Response, next: NextFunction): void {
  if (isLargeJsonRoute(request)) next()
  else parseStandard(request, response, next)
}

/**
 * Parses the body of the routes that may carry a large one. Mount after the auth context: a visitor
 * who has not signed in gets the standard limits, unless the install is open and needs no sign-in.
 */
export function parseLargeJsonBody(request: Request, response: Response, next: NextFunction): void {
  if (!isLargeJsonRoute(request)) next()
  else if (request.auth.actor.type === 'anonymous' && authUsesExplicitPermissions(request.auth)) parseStandard(request, response, next)
  else parseLarge(request, response, next)
}
