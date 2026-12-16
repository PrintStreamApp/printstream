/**
 * Classifies a literal IP address by the kind of network it belongs to.
 *
 * This module answers "what is this address?" and nothing else. Whether a given kind is an
 * acceptable destination is the caller's policy, and the callers deliberately differ: model
 * downloads only ever go to the public internet, while a self-hosted server's notification targets
 * may sit on the operator's own LAN (see `workspace-destination.ts` and the remote-imports plugin).
 *
 * An IPv6 address can carry an IPv4 address inside it, in several standard notations. Such an
 * address is classified as the IPv4 address it carries, so every caller treats all spellings of one
 * destination the same way.
 */
import { isIP } from 'node:net'

export type IpAddressClass =
  /** `0.0.0.0/8` and `::`, which reach the local host on common systems. */
  | 'unspecified'
  | 'loopback'
  | 'link-local'
  /** A cloud provider's instance metadata or platform service address. */
  | 'metadata'
  /** RFC 1918, IPv6 unique-local and the older site-local range: an ordinary LAN. */
  | 'private'
  /** `100.64.0.0/10`: carrier NAT, also used by overlay networks such as Tailscale. */
  | 'carrier-grade'
  /** The IPv6 range a network reserves for its own NAT64 translation (RFC 8215). */
  | 'local-translation'
  | 'multicast'
  /** Documentation, benchmarking and other ranges that are not routed publicly. */
  | 'reserved'
  | 'public'
  /** Not an IP address at all. */
  | 'invalid'

/** An IPv4 range as its first address, its prefix length, and what it is. */
type Ipv4Range = readonly [base: string, prefix: number, kind: IpAddressClass]

/**
 * Metadata and platform service addresses, checked before the ranges that contain them: some sit in
 * a range a caller may otherwise allow.
 */
const IPV4_METADATA_ADDRESSES: ReadonlySet<string> = new Set([
  '169.254.169.254', // AWS, Azure, Google Cloud, Oracle, DigitalOcean and most others
  '169.254.170.2', // AWS container credentials
  '100.100.100.200', // Alibaba Cloud
  '192.0.0.192', // Oracle Cloud
  '168.63.129.16' // Azure platform services
])

const IPV4_RANGES: readonly Ipv4Range[] = [
  ['0.0.0.0', 8, 'unspecified'],
  ['10.0.0.0', 8, 'private'],
  ['100.64.0.0', 10, 'carrier-grade'],
  ['127.0.0.0', 8, 'loopback'],
  ['169.254.0.0', 16, 'link-local'],
  ['172.16.0.0', 12, 'private'],
  ['192.0.0.0', 24, 'reserved'],
  ['192.0.2.0', 24, 'reserved'],
  ['192.88.99.0', 24, 'reserved'],
  ['192.168.0.0', 16, 'private'],
  ['198.18.0.0', 15, 'reserved'],
  ['198.51.100.0', 24, 'reserved'],
  ['203.0.113.0', 24, 'reserved'],
  ['224.0.0.0', 4, 'multicast'],
  ['240.0.0.0', 4, 'reserved']
]

/**
 * Classify a literal address. Accepts IPv4 dotted form and any IPv6 spelling, without brackets; a
 * zone id (`%eth0`) is ignored. Hostnames and malformed input are `invalid`, never `public`.
 */
export function classifyIpAddress(address: string): IpAddressClass {
  const literal = address.trim().replace(/%.*$/, '')
  const version = isIP(literal)
  if (version === 4) return classifyIpv4(literal)
  if (version === 6) return classifyIpv6(parseIpv6Groups(literal))
  return 'invalid'
}

function classifyIpv4(address: string): IpAddressClass {
  if (IPV4_METADATA_ADDRESSES.has(address)) return 'metadata'

  const value = ipv4ToNumber(address)
  const range = IPV4_RANGES.find(([base, prefix]) => {
    const size = 2 ** (32 - prefix)
    return Math.floor(value / size) === Math.floor(ipv4ToNumber(base) / size)
  })
  return range ? range[2] : 'public'
}

function classifyIpv6(groups: readonly number[]): IpAddressClass {
  const isZero = (start: number, end: number): boolean => groups.slice(start, end).every((group) => group === 0)
  const first = groups[0]!

  if (isZero(0, 8)) return 'unspecified'
  if (isZero(0, 7) && groups[7] === 1) return 'loopback'

  const embedded = embeddedIpv4(groups)
  if (embedded) return classifyIpv4(embedded)

  if (first === 0x64 && groups[1] === 0xff9b && groups[2] === 1) return 'local-translation'
  if ((first & 0xffc0) === 0xfe80) return 'link-local'
  if ((first & 0xffc0) === 0xfec0) return 'private'
  if ((first & 0xff00) === 0xff00) return 'multicast'

  if ((first & 0xfe00) === 0xfc00) {
    // Both providers place their IPv6 metadata service at `::254` of a fixed unique-local prefix.
    const isMetadataPrefix = (first === 0xfd00 && groups[1] === 0xec2) || (first === 0xfd20 && groups[1] === 0xce)
    return isMetadataPrefix && isZero(2, 7) && groups[7] === 0x254 ? 'metadata' : 'private'
  }

  if (first === 0x2001 && groups[1] === 0xdb8) return 'reserved'
  if (first === 0x3fff && groups[1]! < 0x1000) return 'reserved'
  // Only 2000::/3 is assigned for global use; everything left over is not a public destination.
  return (first & 0xe000) === 0x2000 ? 'public' : 'reserved'
}

/** The IPv4 address carried by an IPv6 address, or null when its format carries none. */
function embeddedIpv4(groups: readonly number[]): string | null {
  const startsWith = (...prefix: number[]): boolean => prefix.every((group, index) => groups[index] === group)

  // The address is the last 32 bits.
  if (
    startsWith(0, 0, 0, 0, 0, 0xffff) // IPv4-mapped
    || startsWith(0, 0, 0, 0, 0xffff, 0) // IPv4-translated
    || startsWith(0, 0, 0, 0, 0, 0) // IPv4-compatible
    || startsWith(0x64, 0xff9b, 0, 0, 0, 0) // NAT64
  ) return formatIpv4(groups[6]!, groups[7]!)

  // 6to4 puts it straight after the prefix.
  if (startsWith(0x2002)) return formatIpv4(groups[1]!, groups[2]!)

  // Teredo stores the client address with every bit inverted.
  if (startsWith(0x2001, 0)) return formatIpv4(groups[6]! ^ 0xffff, groups[7]! ^ 0xffff)

  return null
}

/** Expand an address `isIP` already accepted as version 6 into its eight 16-bit groups. */
function parseIpv6Groups(address: string): number[] {
  // Rewrite a dotted tail as two ordinary groups so the rest of the parse has one shape to handle.
  const normalized = address.replace(/\d+\.\d+\.\d+\.\d+$/, (dotted) => {
    const value = ipv4ToNumber(dotted)
    return `${Math.floor(value / 0x10000).toString(16)}:${(value % 0x10000).toString(16)}`
  })

  const [head = '', tail] = normalized.split('::')
  const toGroups = (part: string): number[] => part === '' ? [] : part.split(':').map((group) => Number.parseInt(group, 16))
  const leading = toGroups(head)
  if (tail === undefined) return leading

  const trailing = toGroups(tail)
  return [...leading, ...new Array<number>(8 - leading.length - trailing.length).fill(0), ...trailing]
}

function ipv4ToNumber(address: string): number {
  return address.split('.').reduce((value, octet) => value * 256 + Number(octet), 0)
}

function formatIpv4(high: number, low: number): string {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.')
}
