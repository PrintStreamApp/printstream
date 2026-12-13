/**
 * Host allow-lists for outbound URLs, shared by the API and the bridge.
 *
 * Where a destination is known (a vendor's pages or CDN), pinning the host is the
 * strong control against a fetched URL being steered somewhere else: another
 * site, or a service on the fetching machine's own network. These helpers check
 * the literal host and keep redirects on the list; the API's broader outbound
 * guard (`apps/api/src/lib/outbound-url-guard.ts`) builds on the same host check.
 */

const MAX_REDIRECTS = 5

/**
 * Whether a host equals one of `allowedHosts` or is a subdomain of one.
 * Case-insensitive; a leading dot on an allowed host is ignored.
 */
export function hostMatchesAllowList(host: string, allowedHosts: readonly string[]): boolean {
  const normalized = host.toLowerCase()
  return allowedHosts.some((allowed) => {
    const base = allowed.toLowerCase().replace(/^\.+/, '')
    return normalized === base || normalized.endsWith(`.${base}`)
  })
}

/**
 * Parses `raw` and returns it only when it is https on one of `allowedHosts`.
 * Throws a plain `Error` otherwise.
 */
export function requireHttpsUrlOnHosts(raw: string, allowedHosts: readonly string[]): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('Invalid URL.')
  }
  if (url.protocol !== 'https:') throw new Error('URL must use https.')
  if (!hostMatchesAllowList(url.hostname, allowedHosts)) {
    throw new Error('URL host is not on the allow-list.')
  }
  return url
}

/**
 * Fetches `url`, following redirects only while they stay on `allowedHosts`, so a
 * redirect cannot steer the request to another host (or into the caller's LAN).
 * Returns the final response; a redirect without a location is returned as is.
 */
export async function fetchWithinAllowedHosts(
  url: URL,
  allowedHosts: readonly string[],
  init: { signal?: AbortSignal; headers?: Record<string, string> } = {}
): Promise<Response> {
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetch(current, { ...init, redirect: 'manual' })
    const location = response.headers.get('location')
    const isRedirect = response.status >= 300 && response.status < 400
    if (!isRedirect || !location) return response

    // Release the redirect body before following, then check the next hop.
    await response.body?.cancel().catch(() => undefined)
    current = requireHttpsUrlOnHosts(new URL(location, current).toString(), allowedHosts)
  }
  throw new Error('Too many redirects.')
}
