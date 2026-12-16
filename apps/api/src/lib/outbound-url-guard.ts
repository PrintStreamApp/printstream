/**
 * Guards for server-side outbound HTTP fetches (SSRF hardening).
 *
 * Several features fetch a URL the API itself requests on the server: the ntfy
 * topic a workspace configures, the firmware binary scraped from Bambu's download
 * page, etc. Without a guard, an operator/workspace-supplied URL can point the API
 * at loopback, link-local, or the cloud metadata endpoint (169.254.169.254) and
 * use it as a request proxy into the trust boundary.
 *
 * `assertSafeOutboundUrl` enforces, in order:
 *  1. a parseable URL with an allowed scheme (https only by default; opt into
 *     http for self-hosted services like a LAN ntfy),
 *  2. the host is not loopback / unspecified / link-local / a known metadata IP,
 *  3. when `allowedHosts` is given, the host equals or is a subdomain of one of
 *     them (used to pin firmware downloads to Bambu's CDN).
 *
 * Note on scope: general RFC-1918 private ranges are deliberately allowed, because self-hosted
 * deployments legitimately reach services on their own LAN (e.g. a self-hosted ntfy). This checks the
 * URL as written; pinning with `allowedHosts` is the strong control where the destination is known,
 * and `guarded-fetch.ts` applies a policy to redirects and resolved addresses where it is not.
 */
import { isIP } from 'node:net'
import { hostMatchesAllowList } from '@printstream/shared'
import { classifyIpAddress, type IpAddressClass } from './ip-address-class.js'

export interface OutboundUrlOptions {
  /** Allow `http:` in addition to `https:`. Default: https only. */
  allowHttp?: boolean
  /**
   * If set, the URL host must equal one of these or be a subdomain of one
   * (e.g. `['bblmw.com']` allows `public-cdn.bblmw.com`). Case-insensitive.
   */
  allowedHosts?: readonly string[]
}

/**
 * Address kinds that are never a valid target. LAN kinds (`private`, `carrier-grade`) are absent on
 * purpose: see the scope note above.
 */
const BLOCKED_ADDRESS_CLASSES: ReadonlySet<IpAddressClass> = new Set([
  'unspecified',
  'loopback',
  'link-local',
  'metadata',
  'local-translation'
])

/**
 * Validates a server-fetched URL and returns the parsed `URL`. Throws a plain
 * `Error` with a user-safe message on any violation (callers at a route boundary
 * should translate it to a 400; delivery paths should log and skip).
 */
export function assertSafeOutboundUrl(raw: string, options: OutboundUrlOptions = {}): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('Invalid URL.')
  }

  const scheme = url.protocol.toLowerCase()
  const schemeAllowed = scheme === 'https:' || (options.allowHttp === true && scheme === 'http:')
  if (!schemeAllowed) {
    throw new Error(options.allowHttp ? 'URL must use http or https.' : 'URL must use https.')
  }

  // url.hostname keeps IPv6 brackets; strip them for the IP/hostname checks.
  // A trailing dot only marks the name as fully qualified, so drop it before comparing.
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (!host) throw new Error('URL host is not allowed.')
  if (isLocalhostName(host)) throw new Error('URL host is not allowed.')
  if (isIP(host) && isBlockedOutboundAddress(host)) throw new Error('URL host is not allowed.')

  if (options.allowedHosts && !hostMatchesAllowList(host, options.allowedHosts)) {
    throw new Error('URL host is not on the allow-list.')
  }

  return url
}

/** True for `localhost` and its subdomains, which resolve to the local host by definition. */
export function isLocalhostName(host: string): boolean {
  return host === 'localhost' || host.endsWith('.localhost')
}

/** True when an IP literal belongs to a network no outbound feature should reach. */
function isBlockedOutboundAddress(host: string): boolean {
  return BLOCKED_ADDRESS_CLASSES.has(classifyIpAddress(host))
}
