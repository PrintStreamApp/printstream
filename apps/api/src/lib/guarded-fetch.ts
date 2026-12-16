/**
 * `fetch` for URLs a user supplied, with the caller's destination policy applied to every request
 * that actually leaves the server: the first one, and each redirect hop.
 *
 * Two parts, normally used together:
 * - {@link guardedFetch} follows redirects itself so each next URL passes the caller's check first.
 * - {@link createAddressCheckedAgent} applies an address policy while connecting, so the address that
 *   was checked is the address the socket uses.
 *
 * The policy stays with the caller: `workspace-destination.ts` depends on who runs the server, while
 * remote imports accept only the public internet.
 */
import { lookup as dnsLookup, type LookupAddress } from 'node:dns'
import type { LookupFunction } from 'node:net'
import { Agent, type Dispatcher } from 'undici'

const DEFAULT_MAX_REDIRECTS = 5

/** A hostname resolved to an address its caller does not allow. Thrown as the `cause` of a failed `fetch`. */
export class BlockedAddressError extends Error {
  constructor() {
    super('The destination address is not allowed.')
    this.name = 'BlockedAddressError'
  }
}

/** A response kept redirecting past the caller's limit. */
export class TooManyRedirectsError extends Error {
  constructor() {
    super('The destination redirected too many times.')
    this.name = 'TooManyRedirectsError'
  }
}

/** Whether a failed `fetch` was refused by a {@link createAddressCheckedAgent} policy. */
export function isBlockedAddressFailure(error: unknown): boolean {
  return error instanceof BlockedAddressError
    || (error instanceof Error && error.cause instanceof BlockedAddressError)
}

export interface GuardedFetchOptions {
  /** Throws when a URL is not an acceptable destination. Called before every request. */
  assertUrlAllowed: (url: string) => void | Promise<void>
  /** Connection pool to use, normally from {@link createAddressCheckedAgent}. */
  dispatcher?: Dispatcher
  maxRedirects?: number
}

/**
 * Fetch `url`, checking it and every redirect target with `assertUrlAllowed`.
 *
 * A redirect that would turn the request into a different one is not followed: for anything but GET,
 * only 307 and 308 keep the method and body, so a 301, 302 or 303 is returned as it came for the
 * caller to report.
 */
export async function guardedFetch(
  url: string,
  init: Omit<RequestInit, 'redirect'>,
  options: GuardedFetchOptions
): Promise<Response> {
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS
  const requestInit: RequestInit & { dispatcher?: Dispatcher } = {
    ...init,
    redirect: 'manual',
    ...(options.dispatcher ? { dispatcher: options.dispatcher } : {})
  }
  let currentUrl = url

  for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount += 1) {
    await options.assertUrlAllowed(currentUrl)
    const response = await fetch(currentUrl, requestInit)

    const location = response.headers.get('location')
    if (!location || !isFollowableRedirect(response.status, init.method)) return response

    // The redirect's own body is never read, so release its connection.
    await response.body?.cancel().catch(() => undefined)
    currentUrl = new URL(location, currentUrl).toString()
  }
  throw new TooManyRedirectsError()
}

function isFollowableRedirect(status: number, method = 'GET'): boolean {
  if (status === 307 || status === 308) return true
  return method.toUpperCase() === 'GET' && (status === 301 || status === 302 || status === 303)
}

/**
 * A connection pool that refuses a hostname when any address it resolves to is blocked, using the
 * same answer it then connects with. A literal address in a URL is never resolved, so the URL check
 * must cover those.
 *
 * @param isBlockedAddress The caller's policy for one resolved address.
 * @param resolve Name resolution, replaceable in tests.
 */
export function createAddressCheckedAgent(
  isBlockedAddress: (address: string) => boolean,
  resolve: typeof dnsLookup = dnsLookup
): Agent {
  const lookup: LookupFunction = (hostname, options, callback) => {
    resolve(hostname, { ...options, all: true }, (error, addresses: LookupAddress[]) => {
      if (error) {
        callback(error, [])
        return
      }
      const [first] = addresses
      if (!first || addresses.some((entry) => isBlockedAddress(entry.address))) {
        callback(new BlockedAddressError(), [])
        return
      }
      if (options.all) callback(null, addresses)
      else callback(null, first.address, first.family)
    })
  }
  return new Agent({ connect: { lookup } })
}
