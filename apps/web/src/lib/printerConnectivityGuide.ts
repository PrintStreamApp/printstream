/**
 * Canonical copy for the "How printers connect" explainer: the local bridge,
 * Bambu LAN Only Mode + access code, and the Developer Mode requirement on
 * newer firmware.
 *
 * This is the single source of truth for that story. The in-app
 * `ConnectivityGuideDialog` renders it during workspace setup, and the cloud
 * marketing site (private module) reuses the same steps so the two surfaces
 * never drift. Keep the copy deployment-neutral, it ships in the public
 * self-hosted build too, so cloud-specific framing belongs in the private
 * marketing pages, and managed-bridge wording lives in the dialog.
 */
import { tr } from '../localization/i18n'

export interface PrinterConnectivityStep {
  id: 'bridge' | 'lan-mode' | 'developer-mode'
  title: string
  body: string
}

/** One-line framing for the guide, shared by the dialog and marketing surfaces. */
export function printerConnectivityIntro(): string {
  return tr('printer.connectivity.intro')
}

/**
 * Lead-in for the three connectivity steps. Only render this where the steps
 * actually follow (the guide dialog, marketing "How it works"); surfaces that
 * show the intro alone (e.g. Get started) skip it.
 */
export function printerConnectivityStepsLead(): string {
  return tr('printer.connectivity.steps-lead')
}

/** The three things a printer connection needs: a bridge, LAN Only Mode, Developer Mode. */
export function printerConnectivitySteps(): PrinterConnectivityStep[] {
  return [
    { id: 'bridge', title: tr('printer.connectivity.bridge-title'), body: tr('printer.connectivity.bridge-body') },
    { id: 'lan-mode', title: tr('printer.connectivity.lan-mode-title'), body: tr('printer.connectivity.lan-mode-body') },
    { id: 'developer-mode', title: tr('printer.connectivity.developer-mode-title'), body: tr('printer.connectivity.developer-mode-body') }
  ]
}

/**
 * The honest trade-off of LAN Only Mode, stated once so setup and marketing
 * describe it the same way.
 */
export function lanOnlyModeTradeoff(): string {
  return tr('printer.connectivity.lan-only-tradeoff')
}

/**
 * Managed-bridge replacement for the bridge step: the server owns a bundled
 * bridge, so there is nothing for the operator to install or pair. Its copy says
 * nothing EXTRA to install: the reader has already installed the server itself.
 */
export function managedBridgeStep(): PrinterConnectivityStep {
  return { id: 'bridge', title: tr('printer.connectivity.managed-bridge-title'), body: tr('printer.connectivity.managed-bridge-body') }
}
