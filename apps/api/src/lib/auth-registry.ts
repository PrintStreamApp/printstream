/**
 * In-memory auth provider registry.
 *
 * Auth plugins register their public bootstrap metadata here so the core API
 * can expose a stable discovery endpoint without importing any plugin code.
 */
import type { AuthBootstrap, AuthMethod, AuthProviderBootstrap, AuthProviderCapabilities } from '@printstream/shared'
import { getCurrentWorkspace } from './workspace-context.js'
import { isPublicDemoWorkspace } from './public-demo-policy.js'
import { isManagedBridgeMode } from './managed-bridge.js'
import { isSelfHostedDeployment } from './deployment-mode.js'

type AuthBootstrapBase = Omit<AuthBootstrap, 'permissions' | 'actor' | 'capabilities'>

/** Describes a provider in the current scope, or null when that scope does not have it. */
export type RegisteredAuthProviderResolver = () => RegisteredAuthProvider | null | Promise<RegisteredAuthProvider | null>

export interface RegisteredAuthProvider {
  id: string
  label: string
  enabled: boolean
  methods: AuthMethod[]
  setupRequired: boolean
  capabilities: AuthProviderCapabilities
}

class AuthProviderRegistry {
  private readonly providers = new Set<RegisteredAuthProviderResolver>()

  register(provider: RegisteredAuthProvider | RegisteredAuthProviderResolver): () => void {
    const resolve = typeof provider === 'function'
      ? provider
      : () => provider
    this.providers.add(resolve)
    return () => {
      this.providers.delete(resolve)
    }
  }

  clear(): void {
    this.providers.clear()
  }

  /**
   * Whether a request in the current scope must be signed in. The one answer behind `authEnabled`
   * on every HTTP request and WebSocket connection.
   *
   * A hosted workspace always requires it, whatever its sign-in methods and members look like at the
   * moment: with nobody able to sign in, only platform staff can enter, to add someone. Everywhere
   * else it follows {@link hasUsableProvider}, so a self-hosted install with no sign-in set up stays
   * open on its own network. The public demo workspace has its own guest policy and is not affected.
   */
  async requiresSignIn(): Promise<boolean> {
    const workspace = getCurrentWorkspace()
    if (workspace && !isSelfHostedDeployment() && !isPublicDemoWorkspace(workspace)) return true
    return await this.hasUsableProvider()
  }

  /** Whether someone can sign in to the current scope right now: a provider is on and set up. */
  async hasUsableProvider(): Promise<boolean> {
    return (await this.resolveProviders()).some((provider) => provider.enabled && !provider.setupRequired)
  }

  async list(): Promise<AuthProviderBootstrap[]> {
    return (await this.resolveProviders()).map((provider) => ({
      id: provider.id,
      label: provider.label,
      enabled: provider.enabled,
      methods: [...provider.methods],
      setupRequired: provider.setupRequired,
      capabilities: {
        ...provider.capabilities,
        recentVerificationMethods: [...provider.capabilities.recentVerificationMethods]
      }
    }))
  }

  async buildBootstrap(input: { demoMode: boolean }): Promise<AuthBootstrapBase> {
    const providers = await this.resolveProviders()
    const workspace = getCurrentWorkspace()
    const authEnabled = await this.requiresSignIn()
    return {
      authEnabled,
      platformAuthEnabled: authEnabled,
      setupRequired: !authEnabled && providers.some((provider) => provider.enabled && provider.setupRequired),
      providers: await this.list(),
      workspace,
      memberWorkspaces: [],
      availableWorkspaces: [],
      // Placeholder like the workspace lists above: the bootstrap ROUTE overwrites
      // all three with the real answers, which this has no request context to
      // compute.
      customers: [],
      workspaceHasConnectedBridges: false,
      runtimePolicy: {
        demoMode: input.demoMode,
        managedBridge: isManagedBridgeMode(),
        selfHosted: isSelfHostedDeployment()
      }
    }
  }

  private async resolveProviders(): Promise<RegisteredAuthProvider[]> {
    const providers = await Promise.all(Array.from(this.providers.values(), async (resolve) => await resolve()))
    return providers.filter((provider) => provider !== null).sort((left, right) => left.id.localeCompare(right.id))
  }
}

export const authProviderRegistry = new AuthProviderRegistry()