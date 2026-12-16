/**
 * Requests to a server that a workspace chose: an ntfy topic, a single sign-on provider.
 *
 * Where such a server may be depends on who runs PrintStream:
 * - **Self-hosted:** the operator's own LAN or overlay network is a normal place for it, so only
 *   addresses that are never right (see `outbound-url-guard.ts`) are refused, and a hostname may
 *   resolve to anything. A Debian host, for one, maps its own name to a loopback address.
 * - **Hosted service:** there is no LAN to reach, so only public addresses are allowed, both as
 *   written and as resolved.
 *
 * Requests use this module's own connection pools rather than `fetch`'s default one.
 */
import dns from 'node:dns/promises'
import { isIP } from 'node:net'
import { text } from '@printstream/shared'
import { Agent, type Dispatcher } from 'undici'
import { isSelfHostedDeployment } from './deployment-mode.js'
import { createAddressCheckedAgent, guardedFetch, isBlockedAddressFailure } from './guarded-fetch.js'
import { badRequest } from './http-error.js'
import { classifyIpAddress } from './ip-address-class.js'
import { assertSafeOutboundUrl, isLocalhostName } from './outbound-url-guard.js'

const isNotPublic = (address: string): boolean => classifyIpAddress(address) !== 'public'

const selfHostedAgent: Dispatcher = new Agent()
const hostedAgent: Dispatcher = createAddressCheckedAgent(isNotPublic)

const notPublicError = () => badRequest(text('error.destination.not-public'))

/** Refuse a URL that is not an acceptable destination as written. Throws a 400 with a clear reason. */
export function assertWorkspaceDestination(url: string): void {
  if (!isSelfHostedDeployment() && URL.canParse(url)) {
    const host = hostOf(new URL(url))
    if (isLocalhostName(host) || (isIP(host) !== 0 && isNotPublic(host))) throw notPublicError()
  }

  try {
    assertSafeOutboundUrl(url, { allowHttp: true })
  } catch (error) {
    throw badRequest(error instanceof Error ? error.message : text('validation.request-invalid'))
  }
}

/**
 * The fuller check for the moment someone saves a destination: on the hosted service it also looks
 * the hostname up, so a name that leads to a private network is refused while they are still there
 * to fix it. A name that does not resolve is accepted; it may exist later, and every request is
 * checked again when it is made.
 */
export async function assertWorkspaceDestinationResolves(url: string): Promise<void> {
  assertWorkspaceDestination(url)
  const host = hostOf(new URL(url))
  if (isSelfHostedDeployment() || isIP(host) !== 0) return

  const addresses = await dns.lookup(host, { all: true }).catch(() => [])
  if (addresses.some((entry) => isNotPublic(entry.address))) throw notPublicError()
}

/**
 * `fetch` a destination a workspace chose, applying the rules above to the first request, to every
 * redirect, and on the hosted service to the address each hostname resolves to. A refusal throws the
 * same 400 as {@link assertWorkspaceDestination}.
 */
export async function fetchWorkspaceDestination(url: string, init: Omit<RequestInit, 'redirect'> = {}): Promise<Response> {
  try {
    return await guardedFetch(url, init, {
      assertUrlAllowed: assertWorkspaceDestination,
      dispatcher: isSelfHostedDeployment() ? selfHostedAgent : hostedAgent
    })
  } catch (error) {
    throw isBlockedAddressFailure(error) ? notPublicError() : error
  }
}

/** The URL's host as a bare name or address: no IPv6 brackets, no trailing dot. */
function hostOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
}
