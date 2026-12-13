/**
 * Fetches one of Bambu Lab's public firmware pages, for the bridge relay and the
 * API's direct fallback alike, so both reach Bambu the same way.
 *
 * **Why a plain HTTPS request and not `fetch`.** In December 2026 Bambu's Cloudflare
 * edge answered Node's built-in `fetch` (undici) with a "Just a moment..." challenge
 * from both the cloud server and a home connection, while curl and `node:https`
 * with the same honest User-Agent got the page from both. The trigger is somewhere
 * in how undici makes the request: sending its headers through `node:https` still
 * got the page. We do not impersonate a browser; the request carries only our
 * User-Agent, as curl's does.
 *
 * Redirects are followed only while they stay on Bambu's hosts, and the body is
 * cut at the relay's page limit. Contracts and URL rules:
 * `packages/shared/src/bambu-firmware-relay.ts`.
 */
import { request as httpsRequest } from 'node:https'
import type { IncomingMessage } from 'node:http'
import {
  BAMBU_FIRMWARE_PAGE_HOSTS,
  BAMBU_FIRMWARE_PAGE_TEXT_LIMIT,
  BAMBU_FIRMWARE_PAGE_TIMEOUT_MS,
  BAMBU_FIRMWARE_USER_AGENT,
  bambuFirmwarePageUrl,
  createAbortError,
  requireHttpsUrlOnHosts,
  type BambuFirmwarePageRequest,
  type BambuFirmwarePageResult
} from '@printstream/shared'

const MAX_REDIRECTS = 5

/** The HTTPS request function and timeout a page fetch uses; tests replace them. */
export interface BambuFirmwarePageFetchDeps {
  request: typeof httpsRequest
  timeoutMs: number
}

const defaultDeps: BambuFirmwarePageFetchDeps = {
  request: httpsRequest,
  timeoutMs: BAMBU_FIRMWARE_PAGE_TIMEOUT_MS
}

/**
 * Fetches one firmware page and returns its status and text, cut at the page
 * limit. Network failures, cancellation and the page timeout throw; an HTTP
 * error status (a challenge included) is a result.
 */
export async function fetchBambuFirmwarePage(
  request: BambuFirmwarePageRequest,
  signal?: AbortSignal,
  deps: BambuFirmwarePageFetchDeps = defaultDeps
): Promise<BambuFirmwarePageResult> {
  let url = requireHttpsUrlOnHosts(bambuFirmwarePageUrl(request), BAMBU_FIRMWARE_PAGE_HOSTS)

  // A hung upstream must not hold a bridge RPC or a plugin route open.
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs)
  const onAbort = (): void => controller.abort()
  // A caller that already cancelled never fires the listener, so abort straight away.
  if (signal?.aborted) controller.abort()
  else signal?.addEventListener('abort', onAbort, { once: true })

  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const response = await openPage(deps.request, url, controller.signal)
      const location = response.headers.location
      const status = response.statusCode ?? 0
      if (status >= 300 && status < 400 && location) {
        response.resume()
        url = requireHttpsUrlOnHosts(new URL(location, url).toString(), BAMBU_FIRMWARE_PAGE_HOSTS)
        continue
      }
      return { status, ...(await readLimitedText(response, controller.signal)) }
    }
    throw new Error('Too many redirects.')
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

/** Sends a GET with only the honest User-Agent and resolves once headers arrive. */
function openPage(sendRequest: typeof httpsRequest, url: URL, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(createAbortError('Firmware page request aborted'))
      return
    }
    const outgoing = sendRequest(url, {
      method: 'GET',
      headers: { 'User-Agent': BAMBU_FIRMWARE_USER_AGENT },
      signal
    }, resolve)
    outgoing.on('error', (error) => {
      reject(signal.aborted ? createAbortError('Firmware page request aborted') : error)
    })
    outgoing.end()
  })
}

/**
 * Reads a response body as UTF-8 text up to the page limit. Past the limit it
 * stops reading, drops the connection and reports the text as truncated.
 */
function readLimitedText(response: IncomingMessage, signal: AbortSignal): Promise<{ body: string; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let received = 0
    let settled = false

    const finish = (truncated: boolean): void => {
      if (settled) return
      settled = true
      const text = Buffer.concat(chunks).toString('utf8')
      resolve({ body: text.slice(0, BAMBU_FIRMWARE_PAGE_TEXT_LIMIT), truncated: truncated || text.length > BAMBU_FIRMWARE_PAGE_TEXT_LIMIT })
    }

    response.on('data', (chunk: Buffer) => {
      if (settled) return
      chunks.push(chunk)
      received += chunk.length
      // Bytes bound characters from above, so this never cuts short of the text limit.
      if (received > BAMBU_FIRMWARE_PAGE_TEXT_LIMIT * 4) {
        finish(true)
        response.destroy()
      }
    })
    response.on('end', () => finish(false))
    response.on('error', (error) => {
      if (settled) return
      settled = true
      reject(signal.aborted ? createAbortError('Firmware page request aborted') : error)
    })
  })
}
