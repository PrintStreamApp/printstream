import assert from 'node:assert/strict'
import { test } from 'node:test'
import { showingRangeLabel } from './showingRange'

test('the label names the rows on this page, not how many a page holds', () => {
  assert.equal(showingRangeLabel({ page: 1, pageSize: 25, total: 110 }), 'Showing 1–25 of 110')
  assert.equal(showingRangeLabel({ page: 2, pageSize: 25, total: 110 }), 'Showing 26–50 of 110')
  assert.equal(showingRangeLabel({ page: 5, pageSize: 25, total: 110 }), 'Showing 101–110 of 110')
})

test('an empty list is left to its empty state', () => {
  assert.equal(showingRangeLabel({ page: 1, pageSize: 25, total: 0 }), '')
})
