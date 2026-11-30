import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Order } from '@printstream/shared'
import { getVisibleOrderSelectedVariants } from './ordersViewHelpers.js'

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
