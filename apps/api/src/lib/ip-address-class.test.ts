import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classifyIpAddress, type IpAddressClass } from './ip-address-class.js'

function assertClasses(expected: Record<string, IpAddressClass>): void {
  for (const [address, kind] of Object.entries(expected)) {
    assert.equal(classifyIpAddress(address), kind, address)
  }
}

/** Every standard IPv6 notation that carries the given IPv4 address. */
function ipv6Spellings(ipv4: string): string[] {
  const [a, b, c, d] = ipv4.split('.').map(Number) as [number, number, number, number]
  const high = (a * 256 + b).toString(16)
  const low = (c * 256 + d).toString(16)
  const invertedHigh = ((a * 256 + b) ^ 0xffff).toString(16)
  const invertedLow = ((c * 256 + d) ^ 0xffff).toString(16)
  return [
    `::ffff:${ipv4}`,
    `::ffff:${high}:${low}`,
    `::FFFF:${high}:${low}`,
    `0:0:0:0:0:ffff:${high}:${low}`,
    `::ffff:0:${high}:${low}`,
    `::${ipv4}`,
    `::${high}:${low}`,
    `64:ff9b::${ipv4}`,
    `64:ff9b::${high}:${low}`,
    `2002:${high}:${low}::1`,
    `2001:0:1::${invertedHigh}:${invertedLow}`
  ]
}

test('classifies IPv4 ranges, including their first and last address', () => {
  assertClasses({
    '0.0.0.0': 'unspecified',
    '9.255.255.255': 'public',
    '10.0.0.0': 'private',
    '10.255.255.255': 'private',
    '11.0.0.0': 'public',
    '100.63.255.255': 'public',
    '100.64.0.0': 'carrier-grade',
    '100.127.255.255': 'carrier-grade',
    '100.128.0.0': 'public',
    '127.0.0.1': 'loopback',
    '127.255.255.254': 'loopback',
    '169.254.0.1': 'link-local',
    '172.15.255.255': 'public',
    '172.16.0.0': 'private',
    '172.31.255.255': 'private',
    '172.32.0.0': 'public',
    '192.168.1.20': 'private',
    '198.17.255.255': 'public',
    '198.18.0.1': 'reserved',
    '198.19.255.255': 'reserved',
    '224.0.0.251': 'multicast',
    '255.255.255.255': 'reserved',
    '93.184.216.34': 'public'
  })
})

test('classifies provider metadata addresses apart from the range they sit in', () => {
  assertClasses({
    '169.254.169.254': 'metadata',
    '169.254.170.2': 'metadata',
    '100.100.100.200': 'metadata',
    '192.0.0.192': 'metadata',
    '168.63.129.16': 'metadata',
    'fd00:ec2::254': 'metadata',
    'fd20:ce::254': 'metadata',
    'fd00:ec2::253': 'private'
  })
})

test('classifies IPv6 ranges', () => {
  assertClasses({
    '::': 'unspecified',
    '::1': 'loopback',
    '0:0:0:0:0:0:0:1': 'loopback',
    'fe80::1': 'link-local',
    'fe80::1%eth0': 'link-local',
    'febf::1': 'link-local',
    'fec0::1': 'private',
    'fc00::1': 'private',
    'fdff::1': 'private',
    '64:ff9b:1::a00:1': 'local-translation',
    'ff02::fb': 'multicast',
    '2001:db8::1': 'reserved',
    '3fff::1': 'reserved',
    '100::1': 'reserved',
    '2606:2800:220:1:248:1893:25c8:1946': 'public',
    '2001:4860:4860::8888': 'public'
  })
})

test('classifies an IPv4 address the same way in every IPv6 notation', () => {
  for (const ipv4 of ['127.0.0.1', '10.0.0.12', '172.20.0.5', '192.168.1.20', '100.64.0.1', '169.254.1.1', '169.254.169.254', '93.184.216.34']) {
    for (const spelling of ipv6Spellings(ipv4)) {
      assert.equal(classifyIpAddress(spelling), classifyIpAddress(ipv4), `${spelling} carries ${ipv4}`)
    }
  }
})

test('never reports input that is not an address as public', () => {
  for (const input of ['', 'localhost', 'example.com', '1.2.3', '256.1.1.1', '[::1]', '::g']) {
    assert.equal(classifyIpAddress(input), 'invalid', input)
  }
})
