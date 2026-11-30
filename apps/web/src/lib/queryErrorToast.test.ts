import assert from 'node:assert/strict'
import test from 'node:test'
import { shouldSuppressGlobalErrorToast, shouldSuppressPassiveAuthQueryError } from './queryErrorToast'
import { ApiError } from './apiClient'

test('shouldSuppressGlobalErrorToast only suppresses when explicitly requested', () => {
  assert.equal(shouldSuppressGlobalErrorToast(undefined), false)
  assert.equal(shouldSuppressGlobalErrorToast(null), false)
  assert.equal(shouldSuppressGlobalErrorToast({}), false)
  assert.equal(shouldSuppressGlobalErrorToast({ suppressGlobalErrorToast: false }), false)
  assert.equal(shouldSuppressGlobalErrorToast({ suppressGlobalErrorToast: true }), true)
})

test('shouldSuppressPassiveAuthQueryError suppresses standard passive auth failures', () => {
  assert.equal(shouldSuppressPassiveAuthQueryError(new Error('Authentication required.')), true)
  assert.equal(shouldSuppressPassiveAuthQueryError(new Error('You do not have permission to perform this action.')), true)
  assert.equal(shouldSuppressPassiveAuthQueryError(new Error('Something else failed.')), false)
  assert.equal(shouldSuppressPassiveAuthQueryError('You do not have permission to perform this action.'), false)
})

test('passive sign-in and permission refusals are recognized by their code in any language', () => {
  const translated = new ApiError('Authentification requise.', 401, { error: 'Authentication required.', code: 'error.auth.authentication-required' })
  assert.equal(shouldSuppressPassiveAuthQueryError(translated), true)
  const olderServer = new ApiError('You do not have permission to perform this action.', 403, { error: 'You do not have permission to perform this action.' })
  assert.equal(shouldSuppressPassiveAuthQueryError(olderServer), true)
  const other = new ApiError('Printer not found.', 404, { error: 'Printer not found.', code: 'error.printers.not-found' })
  assert.equal(shouldSuppressPassiveAuthQueryError(other), false)
})

