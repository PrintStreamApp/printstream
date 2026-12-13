/**
 * Contracts for reaching Bambu Lab's firmware pages and files from a bridge.
 *
 * The firmware-updates plugin needs two things from Bambu: the public release pages
 * (the wiki history and the firmware-download page) and the firmware package itself.
 * Both are fetched from the printer's own bridge when it can, so the traffic leaves
 * from each household's connection rather than one shared cloud server IP. The
 * package also goes straight from Bambu's CDN to the bridge and on to the printer:
 * an H2D package is about 1.5 GB, far too large to pass through the server.
 *
 * The page fetch is a closed set, not a URL relay: the bridge builds every page URL
 * itself from a page kind and a constrained path or model key, so it cannot be used
 * as a proxy into the LAN it sits on. The package URL is scraped data, so the bridge
 * accepts it only over https on Bambu's own hosts and follows redirects only within
 * them.
 *
 * The bridge deploys separately and lags the API, so it interprets nothing: it hands
 * back the status and the raw page text, and the API parses it. The page fetch itself
 * is Node-only and lives in `packages/bridge-runtime/src/bambu-firmware-page.ts`.
 */
import { z } from 'zod'
import { printerSchema } from './printer-contracts.js'

/** Bridge RPC method names for the firmware relay. */
export const BRIDGE_FIRMWARE_RPC_METHODS = {
  /** Fetches one Bambu firmware page and returns its raw text. */
  page: 'firmware.page',
  /** Downloads a firmware package into the bridge's firmware cache. */
  download: 'firmware.download',
  /** Copies a cached firmware package onto a printer's storage. */
  upload: 'firmware.upload'
} as const

/**
 * Error prefix the bridge uses when a package it was asked to copy is no longer in
 * its cache (another printer's copy finished and removed it). The API downloads
 * again once on this error rather than failing the staging.
 */
export const FIRMWARE_PACKAGE_NOT_CACHED_ERROR_PREFIX = 'Firmware package is not in the bridge cache:'

/** Whether a bridge RPC error is {@link FIRMWARE_PACKAGE_NOT_CACHED_ERROR_PREFIX}. */
export function isFirmwarePackageNotCachedError(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith(FIRMWARE_PACKAGE_NOT_CACHED_ERROR_PREFIX)
}

/** How the firmware plugin introduces itself to Bambu's pages and CDN. */
export const BAMBU_FIRMWARE_USER_AGENT = 'Mozilla/5.0 (PrintStream firmware-updates plugin)'

/** Hosts (and their subdomains) a firmware package may be downloaded from. */
export const BAMBU_FIRMWARE_FILE_HOSTS: readonly string[] = ['bblmw.com', 'bambulab.com']

/** Hosts (and their subdomains) a firmware page fetch may land on after redirects. */
export const BAMBU_FIRMWARE_PAGE_HOSTS: readonly string[] = ['bambulab.com']

/**
 * The most page text a relay returns. The H2D download page measured 912 KB in
 * December 2026; the cap leaves room for growth while bounding one RPC message.
 */
export const BAMBU_FIRMWARE_PAGE_TEXT_LIMIT = 4 * 1024 * 1024

const WIKI_BASE = 'https://wiki.bambulab.com'
const DOWNLOAD_PAGE_BASE = 'https://bambulab.com/en/support/firmware-download'
/** Bambu's edge can be slow under challenge; well below the bridge RPC timeout. */
export const BAMBU_FIRMWARE_PAGE_TIMEOUT_MS = 30_000

/**
 * A wiki release-history path, e.g. `/en/h2d/manual/h2d-firmware-release-history`.
 * Constrained rather than enumerated so a new printer model needs an API change only.
 */
const wikiReleaseHistoryPathSchema = z
  .string()
  .regex(/^\/en\/[a-z0-9-]{1,40}\/manual\/[A-Za-z0-9-]{1,120}-firmware-release-history$/)

/** A bambulab.com firmware-download model key, e.g. `h2d` or `a1-mini`. */
const firmwareModelKeySchema = z.string().regex(/^[a-z0-9-]{1,32}$/)

export const bambuFirmwarePageRequestSchema = z.discriminatedUnion('page', [
  z.object({ page: z.literal('releaseHistory'), wikiPath: wikiReleaseHistoryPathSchema }),
  z.object({ page: z.literal('downloads'), modelKey: firmwareModelKeySchema })
])

export type BambuFirmwarePageRequest = z.infer<typeof bambuFirmwarePageRequestSchema>

export const bambuFirmwarePageResultSchema = z.object({
  status: z.number().int(),
  /** The response body as text, cut at {@link BAMBU_FIRMWARE_PAGE_TEXT_LIMIT}. */
  body: z.string().max(BAMBU_FIRMWARE_PAGE_TEXT_LIMIT),
  truncated: z.boolean()
})

export type BambuFirmwarePageResult = z.infer<typeof bambuFirmwarePageResultSchema>

/**
 * A firmware package's file name, taken from its URL. Kept to a plain basename so
 * it is safe as a cache file name on the bridge and as a printer storage path.
 */
export const firmwareFileNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/)

export const bridgeFirmwareDownloadParamsSchema = z.object({
  url: z.string().min(1).max(2048)
})

export type BridgeFirmwareDownloadParams = z.infer<typeof bridgeFirmwareDownloadParamsSchema>

export const bridgeFirmwareDownloadResultSchema = z.object({
  fileName: firmwareFileNameSchema,
  sizeBytes: z.number().int().nonnegative()
})

export type BridgeFirmwareDownloadResult = z.infer<typeof bridgeFirmwareDownloadResultSchema>

export const bridgeFirmwareUploadParamsSchema = z.object({
  printer: printerSchema,
  fileName: firmwareFileNameSchema,
  remotePath: z.string().min(1)
})

export type BridgeFirmwareUploadParams = z.infer<typeof bridgeFirmwareUploadParamsSchema>

export const bridgeFirmwareUploadResultSchema = z.object({
  path: z.string().min(1),
  sizeBytes: z.number().int().nonnegative()
})

export type BridgeFirmwareUploadResult = z.infer<typeof bridgeFirmwareUploadResultSchema>

/** Builds the URL for a firmware page request; the only way a page URL is formed. */
export function bambuFirmwarePageUrl(request: BambuFirmwarePageRequest): string {
  switch (request.page) {
    case 'releaseHistory':
      return `${WIKI_BASE}${request.wikiPath}`
    case 'downloads':
      return `${DOWNLOAD_PAGE_BASE}/${request.modelKey}`
  }
}

/** The file name a firmware package is cached and staged under, from its URL. */
export function firmwareFileNameFromUrl(url: URL): string {
  const segments = url.pathname.split('/').filter(Boolean)
  const name = decodeURIComponent(segments[segments.length - 1] ?? '')
  return firmwareFileNameSchema.parse(name)
}
