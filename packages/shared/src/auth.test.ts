import assert from 'node:assert/strict'
import { test } from 'node:test'
import { authBootstrapSchema, authProviderBootstrapSchema, emailCodeRequestRequestSchema, isAppRedirectPath } from './auth.js'

test('authProviderBootstrapSchema accepts oauth providers', () => {
  assert.deepEqual(authProviderBootstrapSchema.parse({
    id: 'auth-sso',
    label: 'Single Sign-On',
    enabled: true,
    methods: ['oauth'],
    setupRequired: false,
    capabilities: {
      signIn: true,
      setup: true,
      accountSecurity: false,
      adminUserProvisioning: false,
      adminUserCredentials: false,
      recentVerificationMethods: []
    }
  }), {
    id: 'auth-sso',
    label: 'Single Sign-On',
    enabled: true,
    methods: ['oauth'],
    setupRequired: false,
    capabilities: {
      signIn: true,
      setup: true,
      accountSecurity: false,
      adminUserProvisioning: false,
      adminUserCredentials: false,
      recentVerificationMethods: []
    }
  })
})

test('authBootstrapSchema preserves mixed provider methods', () => {
  assert.deepEqual(authBootstrapSchema.parse({
    authEnabled: true,
    platformAuthEnabled: true,
    setupRequired: false,
    workspace: null,
    memberWorkspaces: [],
    availableWorkspaces: [],
    customers: [],
    workspaceHasConnectedBridges: false,
    providers: [
      {
        id: 'auth-local',
        label: 'Local Auth',
        enabled: true,
        methods: ['passkey', 'email-code'],
        setupRequired: false,
        capabilities: {
          signIn: true,
          setup: true,
          accountSecurity: true,
          adminUserProvisioning: true,
          adminUserCredentials: true,
          recentVerificationMethods: ['passkey', 'email-code']
        }
      },
      {
        id: 'auth-sso',
        label: 'Single Sign-On',
        enabled: true,
        methods: ['oauth'],
        setupRequired: false,
        capabilities: {
          signIn: true,
          setup: true,
          accountSecurity: false,
          adminUserProvisioning: false,
          adminUserCredentials: false,
          recentVerificationMethods: []
        }
      }
    ],
    actor: { type: 'anonymous', isPlatformUser: false },
    permissions: [],
    capabilities: {
      canViewAuth: true,
      canManageAuthProviders: true,
      canManageSettings: true,
      canManageSupportAccess: true,
      canManageWorkspaces: true,
      canManagePlugins: true,
      canViewLogs: true
    },
    runtimePolicy: { demoMode: false, managedBridge: false, selfHosted: false }
  }), {
    authEnabled: true,
    platformAuthEnabled: true,
    setupRequired: false,
    workspace: null,
    memberWorkspaces: [],
    availableWorkspaces: [],
    customers: [],
    workspaceHasConnectedBridges: false,
    providers: [
      {
        id: 'auth-local',
        label: 'Local Auth',
        enabled: true,
        methods: ['passkey', 'email-code'],
        setupRequired: false,
        capabilities: {
          signIn: true,
          setup: true,
          accountSecurity: true,
          adminUserProvisioning: true,
          adminUserCredentials: true,
          recentVerificationMethods: ['passkey', 'email-code']
        }
      },
      {
        id: 'auth-sso',
        label: 'Single Sign-On',
        enabled: true,
        methods: ['oauth'],
        setupRequired: false,
        capabilities: {
          signIn: true,
          setup: true,
          accountSecurity: false,
          adminUserProvisioning: false,
          adminUserCredentials: false,
          recentVerificationMethods: []
        }
      }
    ],
    actor: { type: 'anonymous', isPlatformUser: false },
    permissions: [],
    capabilities: {
      canViewAuth: true,
      canManageAuthProviders: true,
      canManageSettings: true,
      canManageSupportAccess: true,
      canManageWorkspaces: true,
      canManagePlugins: true,
      canViewLogs: true
    },
    runtimePolicy: { demoMode: false, managedBridge: false, selfHosted: false }
  })
})

test('authProviderBootstrapSchema fills default provider capabilities', () => {
  assert.deepEqual(authProviderBootstrapSchema.parse({
    id: 'auth-sso',
    label: 'Single Sign-On',
    enabled: true,
    methods: ['oauth']
  }), {
    id: 'auth-sso',
    label: 'Single Sign-On',
    enabled: true,
    methods: ['oauth'],
    setupRequired: false,
    capabilities: {
      signIn: true,
      setup: false,
      accountSecurity: false,
      adminUserProvisioning: false,
      adminUserCredentials: false,
      recentVerificationMethods: []
    }
  })
})
test('a sign-in redirect is a path inside the app', () => {
  for (const path of ['/', '/account', '/w/alpha/library?tab=files#top', '/billing/workspaces']) {
    assert.equal(isAppRedirectPath(path), true, path)
    assert.equal(emailCodeRequestRequestSchema.safeParse({ email: 'member@example.com', redirectTo: path }).success, true, path)
  }
  for (const value of ['', 'account', 'https://elsewhere.example/', '//elsewhere.example/', '/\\elsewhere.example/', '/\t/elsewhere.example/', 'javascript:void 0']) {
    assert.equal(isAppRedirectPath(value), false, JSON.stringify(value))
    assert.equal(emailCodeRequestRequestSchema.safeParse({ email: 'member@example.com', redirectTo: value }).success, false, JSON.stringify(value))
  }
})
