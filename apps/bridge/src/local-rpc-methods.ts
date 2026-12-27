/**
 * The RPC methods a bridge answers from its own process and files alone: its library, its logs, its
 * debug captures and its backups. Everything else talks to a printer on the LAN or to the internet,
 * which a simulated bridge must never do.
 *
 * An allow list on purpose, so that a method added later is refused there until somebody has looked.
 */
const BRIDGE_LOCAL_RPC_PREFIXES = ['library.', 'system.', 'debug.capture.', 'bridge.backup.'] as const

/** Whether a method stays inside the bridge: no printer, no network. */
export function isBridgeLocalRpcMethod(method: string): boolean {
  return method === 'bridge.ping' || BRIDGE_LOCAL_RPC_PREFIXES.some((prefix) => method.startsWith(prefix))
}
