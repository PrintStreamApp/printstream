/**
 * Bambu Lab firmware version source.
 *
 * Two upstream pages give complementary information:
 *
 * - The official wiki release-history pages always list the very latest
 *   firmware version per model and tend to be updated first. They do
 *   not, however, publish download URLs.
 * - The bambulab.com firmware-download pages embed a Next.js
 *   `__NEXT_DATA__` payload containing per-version download URLs and
 *   release notes, but typically lag the wiki by a day or two.
 *
 * This module merges the two: the wiki is the source of truth for the
 * "latest version" pointer, while the download page is queried
 * separately to obtain a download URL for any specific version the
 * user wants to install.
 *
 * Pages are fetched through the printer's bridge when it can (see
 * `lib/bambu-firmware-relay.ts`), with a plain HTTPS request because Bambu's
 * Cloudflare edge was seen to challenge Node's `fetch` (see
 * `packages/bridge-runtime/src/bambu-firmware-page.ts`). All upstream calls are best-effort and aggressively cached
 * (1h TTL, shared by every workspace because the pages are public):
 * PrintStream is not Bambu Lab's customer, so we should never hammer their
 * site even when many printers ask for updates at once. A failed refresh
 * keeps serving the last good list and is not retried for a few minutes.
 */
import type { BambuFirmwarePageRequest } from '@printstream/shared'
import {
  fetchBambuFirmwarePageRouted,
  type BambuFirmwareRoute
} from '../../lib/bambu-firmware-relay.js'

const CACHE_TTL_MS = 60 * 60 * 1000
/** How long a failed refresh waits before Bambu is asked again. */
const FAILURE_RETRY_MS = 5 * 60 * 1000

/** Map of printstream `PrinterModel` enum members to bambulab.com API keys. */
const MODEL_TO_API_KEY: Record<string, string> = {
  X1C: 'x1',
  X1E: 'x1e',
  P1S: 'p1',
  P1P: 'p1',
  A1: 'a1',
  A1mini: 'a1-mini',
  H2D: 'h2d'
}

const API_KEY_TO_WIKI_PATH: Record<string, string> = {
  x1: '/en/x1/manual/X1-X1C-firmware-release-history',
  x1e: '/en/x1/manual/X1E-firmware-release-history',
  p1: '/en/p1/manual/p1p-firmware-release-history',
  a1: '/en/a1/manual/a1-firmware-release-history',
  'a1-mini': '/en/a1-mini/manual/a1-mini-firmware-release-history',
  h2d: '/en/h2d/manual/h2d-firmware-release-history'
}

export interface FirmwareVersion {
  version: string
  /** Empty string when the version is announced on the wiki but not yet on the download page. */
  downloadUrl: string
  releaseNotes: string | null
  releaseTime: string | null
}

interface CacheEntry<T> {
  value: T
  expiresAt: number
}

export interface FirmwareSourceLogger {
  info(message: string, meta?: unknown): void
  warn(message: string, meta?: unknown): void
}

/**
 * Where a lookup may reach Bambu from. Lookups take no abort signal: a refresh is
 * shared and cached, and the page timeouts bound it.
 */
export interface FirmwareLookupOptions {
  /** The printer's bridge, preferred for the page fetch; null fetches directly. */
  bridgeId?: string | null
}

type WikiVersion = { version: string; releaseDate: string | null }

/** One page's parse: the versions found, or why the page could not be used. */
type PageParse<T> = { ok: true; value: T } | { ok: false; reason: string }

/** Resolve a `Printer.model` value to the bambulab.com API key, or `null`. */
export function resolveApiKey(model: string | null | undefined): string | null {
  if (!model) return null
  return MODEL_TO_API_KEY[model] ?? null
}

/**
 * Compare two dotted-quad firmware version strings.
 *
 * Returns 1 if `a > b`, -1 if `a < b`, and 0 when equal or unparseable.
 * Missing components are treated as 0 so `01.08.05` and `01.08.05.00`
 * compare equal.
 */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  if (!pa || !pb) return 0
  for (let i = 0; i < 4; i += 1) {
    const av = pa[i] ?? 0
    const bv = pb[i] ?? 0
    if (av > bv) return 1
    if (av < bv) return -1
  }
  return 0
}

function parseVersion(value: string): number[] | null {
  if (typeof value !== 'string') return null
  const parts = value.trim().split('.')
  if (parts.length === 0) return null
  const out: number[] = []
  for (const part of parts) {
    const n = Number.parseInt(part, 10)
    if (!Number.isFinite(n)) return null
    out.push(n)
  }
  while (out.length < 4) out.push(0)
  return out
}

export class FirmwareSource {
  private wikiVersionsCache = new Map<string, CacheEntry<WikiVersion[]>>()
  private downloadVersionsCache = new Map<string, CacheEntry<FirmwareVersion[]>>()
  /** In-flight refreshes, so concurrent lookups for one model share a single fetch. */
  private inFlight = new Map<string, Promise<unknown>>()

  constructor(private readonly logger: FirmwareSourceLogger) {}

  /**
   * Get all known versions for a printer model, newest first. The list
   * is the union of wiki versions (always present, may lack a download
   * URL) and download-page versions (always have URLs).
   */
  async listVersions(model: string | null | undefined, options: FirmwareLookupOptions = {}): Promise<FirmwareVersion[]> {
    const apiKey = resolveApiKey(model)
    if (!apiKey) return []

    const [wiki, download] = await Promise.all([
      this.fetchWikiVersions(apiKey, options),
      this.fetchDownloadVersions(apiKey, options)
    ])

    const byVersion = new Map<string, FirmwareVersion>()
    for (const entry of download) {
      if (entry.version) byVersion.set(entry.version, entry)
    }

    const merged: FirmwareVersion[] = []
    const seen = new Set<string>()
    for (const w of wiki) {
      if (seen.has(w.version)) continue
      seen.add(w.version)
      const fromDownload = byVersion.get(w.version)
      if (fromDownload) {
        merged.push(fromDownload)
      } else {
        merged.push({
          version: w.version,
          downloadUrl: '',
          releaseNotes: null,
          releaseTime: w.releaseDate
        })
      }
    }
    for (const entry of download) {
      if (!entry.version || seen.has(entry.version)) continue
      seen.add(entry.version)
      merged.push(entry)
    }

    merged.sort((a, b) => compareVersions(b.version, a.version))
    return merged
  }

  /** Latest version for a model, or `null` if the model is unknown / lookup failed. */
  async latestVersion(model: string | null | undefined, options: FirmwareLookupOptions = {}): Promise<FirmwareVersion | null> {
    const versions = await this.listVersions(model, options)
    return versions[0] ?? null
  }

  /** Look up a specific version's record (with download URL when available). */
  async findVersion(model: string | null | undefined, version: string, options: FirmwareLookupOptions = {}): Promise<FirmwareVersion | null> {
    const versions = await this.listVersions(model, options)
    return versions.find((entry) => entry.version === version) ?? null
  }

  // --- internal helpers -------------------------------------------------

  private async fetchWikiVersions(apiKey: string, options: FirmwareLookupOptions): Promise<WikiVersion[]> {
    const wikiPath = API_KEY_TO_WIKI_PATH[apiKey]
    if (!wikiPath) return []
    return await this.refreshCached(
      this.wikiVersionsCache,
      `wiki:${apiKey}`,
      `wiki firmware page ${apiKey}`,
      { page: 'releaseHistory', wikiPath },
      parseWikiVersions,
      options
    )
  }

  private async fetchDownloadVersions(apiKey: string, options: FirmwareLookupOptions): Promise<FirmwareVersion[]> {
    return await this.refreshCached(
      this.downloadVersionsCache,
      `download:${apiKey}`,
      `firmware-download page ${apiKey}`,
      { page: 'downloads', modelKey: apiKey },
      (html) => parseDownloadVersions(html, apiKey),
      options
    )
  }

  /**
   * Returns the cached value for `key` while it is fresh; otherwise fetches and
   * parses the page once (shared by concurrent callers). A failed fetch or parse
   * is logged with its route and status, keeps serving the last good value (or
   * an empty list if there never was one), and is not retried for a few minutes.
   */
  private async refreshCached<T>(
    cache: Map<string, CacheEntry<T[]>>,
    key: string,
    label: string,
    request: BambuFirmwarePageRequest,
    parse: (html: string) => PageParse<T[]>,
    options: FirmwareLookupOptions
  ): Promise<T[]> {
    const cached = cache.get(key)
    if (cached && cached.expiresAt > Date.now()) return cached.value

    const pending = this.inFlight.get(key) as Promise<T[]> | undefined
    if (pending) return await pending

    const refresh = (async (): Promise<T[]> => {
      const { outcome, route } = await this.fetchAndParse(request, parse, options)
      if (outcome.ok) {
        cache.set(key, { value: outcome.value, expiresAt: Date.now() + CACHE_TTL_MS })
        return outcome.value
      }

      const fallback = cached?.value ?? []
      this.logger.warn(`${label}: ${outcome.reason} via ${route}${cached ? '; keeping the last good list' : ''}`)
      cache.set(key, { value: fallback, expiresAt: Date.now() + FAILURE_RETRY_MS })
      return fallback
    })()

    this.inFlight.set(key, refresh)
    try {
      return await refresh
    } finally {
      this.inFlight.delete(key)
    }
  }

  /** Fetches one page through the preferred route and parses it, never throwing. */
  private async fetchAndParse<T>(
    request: BambuFirmwarePageRequest,
    parse: (html: string) => PageParse<T>,
    options: FirmwareLookupOptions
  ): Promise<{ outcome: PageParse<T>; route: BambuFirmwareRoute }> {
    // A bridge failure falls back to a direct fetch, so anything thrown came from the direct path.
    let route: BambuFirmwareRoute = 'direct'
    try {
      // No caller signal: the refresh is shared by concurrent callers and its
      // result is cached, so one caller cancelling must not fail it for the others
      // (or cache the cancellation). The page timeouts bound it instead.
      const fetched = await fetchBambuFirmwarePageRouted(request, {
        bridgeId: options.bridgeId ?? null,
        logger: this.logger
      })
      route = fetched.route
      if (fetched.result.status < 200 || fetched.result.status >= 300) {
        const challenge = isChallengePage(fetched.result.body) ? ' (Cloudflare challenge)' : ''
        return { outcome: { ok: false, reason: `HTTP ${fetched.result.status}${challenge}` }, route }
      }
      return { outcome: parse(fetched.result.body), route }
    } catch (error) {
      return { outcome: { ok: false, reason: `fetch failed (${(error as Error).message})` }, route }
    }
  }
}

/** Whether a page body is Cloudflare's interstitial rather than Bambu's page. */
function isChallengePage(body: string): boolean {
  return body.includes('Just a moment...') || body.includes('challenges.cloudflare.com')
}

/**
 * Reads release versions from a wiki release-history page. An empty list is a
 * valid parse (a page without matching headings), not a failure.
 */
function parseWikiVersions(html: string): PageParse<WikiVersion[]> {
  const seen = new Set<string>()
  const out: WikiVersion[] = []

  // Primary: heading-anchor ids, e.g. id="h-01030000-20260303" or id="h-0102000020260409".
  const anchorRe = /id="h-(\d{2})(\d{2})(\d{2})(\d{2})-?(\d{8})"/g
  for (const match of html.matchAll(anchorRe)) {
    const version = `${match[1]}.${match[2]}.${match[3]}.${match[4]}`
    if (seen.has(version)) continue
    seen.add(version)
    out.push({ version, releaseDate: match[5] ?? null })
  }

  // Fallback: heading text "XX.XX.XX.XX (YYYYMMDD)" with ASCII or full-width parens.
  if (out.length === 0) {
    const textRe = /(\d{2}\.\d{2}\.\d{2}\.\d{2})\s*[(\uff08](\d{8})[)\uff09]/g
    for (const match of html.matchAll(textRe)) {
      const version = match[1]!
      if (seen.has(version)) continue
      seen.add(version)
      out.push({ version, releaseDate: match[2] ?? null })
    }
  }

  // A page that loads but lists nothing (a layout change) must not replace the last good list.
  if (out.length === 0) return { ok: false, reason: 'page listed no versions' }
  return { ok: true, value: out }
}

type NextDataPrinterMap = Record<string, { versions?: Array<Record<string, unknown>> }>

/** Reads downloadable versions from a firmware-download page's `__NEXT_DATA__` payload. */
function parseDownloadVersions(html: string, apiKey: string): PageParse<FirmwareVersion[]> {
  const nextDataMatch = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/)
  const nextDataJson = nextDataMatch?.[1]
  if (!nextDataJson) return { ok: false, reason: 'page did not include __NEXT_DATA__' }

  let data: { props?: { pageProps?: { printerMap?: NextDataPrinterMap } }; pageProps?: { printerMap?: NextDataPrinterMap } }
  try {
    data = JSON.parse(nextDataJson) as typeof data
  } catch {
    return { ok: false, reason: '__NEXT_DATA__ was not valid JSON' }
  }

  const versions = data.props?.pageProps?.printerMap?.[apiKey]?.versions
    ?? data.pageProps?.printerMap?.[apiKey]?.versions
    ?? []
  const out: FirmwareVersion[] = []
  for (const v of versions) {
    const version = typeof v.version === 'string' ? v.version : ''
    if (!version) continue
    out.push({
      version,
      downloadUrl: typeof v.url === 'string' ? v.url : '',
      releaseNotes: typeof v.release_notes_en === 'string' ? v.release_notes_en : null,
      releaseTime: typeof v.release_time === 'string' ? v.release_time : null
    })
  }
  return { ok: true, value: out }
}
