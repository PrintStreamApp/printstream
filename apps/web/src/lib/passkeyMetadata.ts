import type { AuthUserPasskey } from '@printstream/shared'
import { tr } from '../localization/i18n'

export type PasskeyVisualKind = 'synced' | 'device' | 'phone' | 'security-key' | 'generic'
export type PasskeyProviderKind = 'bitwarden' | 'google-password-manager' | null

export interface PasskeyMetadata {
  defaultLabel: string
  providerLabel: string | null
  walletLabel: string
  authenticatorLabel: string
  transportLabel: string
  visualKind: PasskeyVisualKind
  providerKind: PasskeyProviderKind
}

/** Authenticators recognized by AAGUID, with their labels in the current language. */
function knownAaguids(): Record<string, Pick<PasskeyMetadata, 'defaultLabel' | 'providerLabel' | 'walletLabel' | 'authenticatorLabel' | 'visualKind' | 'providerKind'>> {
  return {
    'fa2b99dc-9e39-4257-8f92-4a30d23c4118': {
      defaultLabel: 'YubiKey 5',
      providerLabel: 'Yubico',
      walletLabel: tr('passkeys.known.yubico-wallet'),
      authenticatorLabel: tr('passkeys.known.yubikey-authenticator'),
      visualKind: 'security-key',
      providerKind: null
    },
    '6028b017-b1d4-4c02-b4b3-afcdafc96bb2': {
      defaultLabel: 'Windows Hello',
      providerLabel: 'Windows Hello',
      walletLabel: tr('passkeys.known.windows-hello-wallet'),
      authenticatorLabel: tr('passkeys.known.windows-authenticator'),
      visualKind: 'device',
      providerKind: null
    },
    'd548826e-79b4-db40-a3d8-11116f7e8349': {
      defaultLabel: tr('passkeys.known.bitwarden-label'),
      providerLabel: 'Bitwarden',
      walletLabel: tr('passkeys.known.bitwarden-wallet'),
      authenticatorLabel: tr('passkeys.known.bitwarden-authenticator'),
      visualKind: 'synced',
      providerKind: 'bitwarden'
    },
    'ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4': {
      defaultLabel: tr('passkeys.known.google-label'),
      providerLabel: 'Google Password Manager',
      walletLabel: 'Google Password Manager',
      authenticatorLabel: tr('passkeys.known.google-authenticator'),
      visualKind: 'synced',
      providerKind: 'google-password-manager'
    }
  }
}

type PasskeyMetadataInput = Pick<AuthUserPasskey, 'aaguid' | 'backedUp'> & {
  transports?: string[] | null
}

export function describePasskey(passkey: PasskeyMetadataInput): PasskeyMetadata {
  const normalizedAaguid = passkey.aaguid?.toLowerCase() ?? null
  const known = normalizedAaguid ? knownAaguids()[normalizedAaguid] : undefined
  const transports = normalizePasskeyTransports(passkey.transports)
  const transportLabel = formatPasskeyTransportLabel(transports)

  if (known) {
    return {
      ...known,
      transportLabel
    }
  }

  if (passkey.backedUp) {
    return {
      defaultLabel: tr('passkeys.kind.synced'),
      providerLabel: null,
      walletLabel: tr('passkeys.kind.synced-wallet'),
      authenticatorLabel: includesTransport(transports, 'internal')
        ? tr('passkeys.kind.built-in-authenticator')
        : tr('passkeys.kind.multi-device-authenticator'),
      transportLabel,
      visualKind: 'synced',
      providerKind: null
    }
  }

  if (includesAnyTransport(transports, ['usb', 'nfc', 'smart-card'])) {
    return {
      defaultLabel: tr('passkeys.kind.security-key'),
      providerLabel: null,
      walletLabel: tr('passkeys.kind.security-key-wallet'),
      authenticatorLabel: tr('passkeys.kind.security-key-authenticator'),
      transportLabel,
      visualKind: 'security-key',
      providerKind: null
    }
  }

  if (includesTransport(transports, 'hybrid')) {
    return {
      defaultLabel: tr('passkeys.kind.phone'),
      providerLabel: null,
      walletLabel: tr('passkeys.kind.phone-wallet'),
      authenticatorLabel: tr('passkeys.kind.phone-authenticator'),
      transportLabel,
      visualKind: 'phone',
      providerKind: null
    }
  }

  if (includesTransport(transports, 'internal')) {
    return {
      defaultLabel: tr('passkeys.kind.device'),
      providerLabel: null,
      walletLabel: tr('passkeys.kind.device-wallet'),
      authenticatorLabel: tr('passkeys.kind.built-in-authenticator'),
      transportLabel,
      visualKind: 'device',
      providerKind: null
    }
  }

  return {
    defaultLabel: tr('passkeys.kind.generic'),
    providerLabel: null,
    walletLabel: tr('passkeys.kind.generic-wallet'),
    authenticatorLabel: tr('passkeys.kind.generic-authenticator'),
    transportLabel,
    visualKind: 'generic',
    providerKind: null
  }
}

export function suggestPasskeyNickname(passkey: PasskeyMetadataInput): string {
  return describePasskey(passkey).defaultLabel
}

export function formatPasskeyTransportLabel(transports: string[] | null | undefined): string {
  const normalizedTransports = normalizePasskeyTransports(transports)
  if (normalizedTransports.length === 0) return tr('passkeys.transport.none')

  return normalizedTransports
    .map((transport) => {
      switch (transport) {
        case 'internal':
          return tr('passkeys.transport.internal')
        case 'hybrid':
          return tr('passkeys.transport.hybrid')
        case 'smart-card':
          return tr('passkeys.transport.smart-card')
        case 'usb':
          return 'USB'
        case 'nfc':
          return 'NFC'
        case 'ble':
          return tr('passkeys.transport.ble')
        case 'cable':
          return tr('passkeys.transport.cable')
        default:
          return transport
      }
    })
    .join(', ')
}

function normalizePasskeyTransports(transports: string[] | null | undefined): string[] {
  return Array.isArray(transports) ? transports.filter((transport) => typeof transport === 'string') : []
}

function includesTransport(transports: string[], transport: string): boolean {
  return transports.includes(transport)
}

function includesAnyTransport(transports: string[], candidates: string[]): boolean {
  return candidates.some((candidate) => transports.includes(candidate))
}