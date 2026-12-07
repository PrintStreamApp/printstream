import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Order } from '@printstream/shared'
import {
  getVisibleOrderSelectedVariants,
  pickOrderPrintPrimaryAction,
  summarizeOrderPrintGroupProgress
} from './ordersViewHelpers.js'

/** An order carrying only the selections the variant line reads; the rest is irrelevant here. */
function orderWith(selectedVariants: Array<{ name: string; isDefault: boolean; quantity?: number }>): Order {
  return {
    selectedVariants: selectedVariants.map((variant, position) => ({
      id: `selection-${position}`,
      templateVariantId: `variant-${position}`,
      templateVariantName: variant.name,
      templateVariantIsDefault: variant.isDefault,
      quantity: variant.quantity ?? 1,
      position
    }))
  } as unknown as Order
}

test('one copy of the default variant is not named, whatever language its name is in', () => {
  assert.deepEqual(getVisibleOrderSelectedVariants(orderWith([{ name: 'Default', isDefault: true }])), [])
  assert.deepEqual(getVisibleOrderSelectedVariants(orderWith([{ name: 'Par défaut', isDefault: true }])), [])
})

test('a variant is named when it is not the default, even if it is called Default', () => {
  const order = orderWith([{ name: 'Default', isDefault: false }])
  assert.deepEqual(getVisibleOrderSelectedVariants(order).map((variant) => variant.templateVariantName), ['Default'])
})

test('the default variant is named when there is more than one copy or another variant beside it', () => {
  assert.equal(getVisibleOrderSelectedVariants(orderWith([{ name: 'Default', isDefault: true, quantity: 2 }])).length, 1)
  assert.equal(getVisibleOrderSelectedVariants(orderWith([
    { name: 'Default', isDefault: true },
    { name: 'Large', isDefault: false }
  ])).length, 2)
})

/** A print group's counts with nothing in flight and its file present, overridden per test. */
function progressOf(counts: Partial<{ total: number; completed: number; awaitingConfirmation: number; active: number; fileAvailable: boolean }>) {
  return summarizeOrderPrintGroupProgress({
    total: 1,
    completed: 0,
    awaitingConfirmation: 0,
    active: 0,
    fileAvailable: true,
    ...counts
  })
}

test('the progress bar fills with done copies only, not ones still printing', () => {
  const progress = progressOf({ total: 3, completed: 1, active: 1 })
  assert.equal(progress.percent, 33)
  assert.equal(progress.complete, false)
  assert.deepEqual(progress.notices, ['active'])
})

test('a group is complete only once every copy is done', () => {
  assert.equal(progressOf({ total: 2, completed: 2 }).complete, true)
  assert.equal(progressOf({ total: 2, completed: 2 }).percent, 100)
  assert.equal(progressOf({ total: 2, completed: 1 }).complete, false)
})

test('an empty group reads as not started rather than dividing by zero', () => {
  const progress = progressOf({ total: 0 })
  assert.equal(progress.percent, 0)
  assert.equal(progress.complete, false)
})

test('notices are ordered so a missing file outranks awaiting confirmation and active copies', () => {
  const progress = progressOf({ total: 3, active: 1, awaitingConfirmation: 1, fileAvailable: false })
  assert.deepEqual(progress.notices, ['missing-file', 'awaiting-confirmation', 'active'])
})

/** A stand-in order print; the primary-action rule only checks whether one is present. */
const somePrint = {} as Order['prints'][number]

test('the primary action starts the next copy while the order is active', () => {
  assert.equal(pickOrderPrintPrimaryAction({ startablePrint: somePrint, confirmablePrint: somePrint }, true, true), 'start')
})

test('the primary action falls back to confirming once nothing can start', () => {
  assert.equal(pickOrderPrintPrimaryAction({ startablePrint: null, confirmablePrint: somePrint }, true, true), 'confirm')
  assert.equal(pickOrderPrintPrimaryAction({ startablePrint: somePrint, confirmablePrint: somePrint }, false, true), 'confirm')
})

test('confirming takes the button over a start that cannot launch', () => {
  assert.equal(pickOrderPrintPrimaryAction({ startablePrint: somePrint, confirmablePrint: somePrint }, true, false), 'confirm')
})

test('a start that cannot launch stays when there is nothing to confirm', () => {
  assert.equal(pickOrderPrintPrimaryAction({ startablePrint: somePrint, confirmablePrint: null }, true, false), 'start')
})

test('a finished part has no primary action', () => {
  assert.equal(pickOrderPrintPrimaryAction({ startablePrint: somePrint, confirmablePrint: null }, false, true), null)
  assert.equal(pickOrderPrintPrimaryAction({ startablePrint: null, confirmablePrint: null }, true, true), null)
})
