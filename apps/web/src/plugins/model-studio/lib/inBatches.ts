/** How many uploads run at once, so a large object does not start dozens of them together. */
const BATCH_SIZE = 6

/** Do `work` for every item, a few at a time, and return the results in item order. */
export async function inBatches<Item, Result>(items: readonly Item[], work: (item: Item) => Promise<Result>): Promise<Result[]> {
  const results: Result[] = []
  for (let start = 0; start < items.length; start += BATCH_SIZE) {
    results.push(...await Promise.all(items.slice(start, start + BATCH_SIZE).map(work)))
  }
  return results
}
