/**
 * Splits a `RichText` catalog template into plain and tagged runs (see `RichText.tsx`). Kept apart
 * from the component so the component module exports only components (fast refresh).
 */
import type { ReactNode } from 'react'

/** Renders one tag's content; receives the already-translated inner text. */
export type RichTextTag = (children: ReactNode) => ReactNode

const TAG = /<([a-z][a-z0-9]*)>([\s\S]*?)<\/\1>/g
const PLACEHOLDER = /{{\s*(\w+)\s*}}/g

/** Fills `{{name}}` placeholders in one run of text, leaving a missing value visible. */
function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(PLACEHOLDER, (token, name: string) => (Object.hasOwn(values, name) ? String(values[name]) : token))
}

/**
 * Splits a catalog template into plain and tagged runs, inserting values into each run only after
 * the split. Exported for tests.
 */
export function richTextParts(template: string, values: Record<string, string | number>, tags: Record<string, RichTextTag>): ReactNode[] {
  const parts: ReactNode[] = []
  let last = 0
  for (const match of template.matchAll(TAG)) {
    const [whole, name, inner] = match
    const start = match.index ?? 0
    if (start > last) parts.push(fill(template.slice(last, start), values))
    const render = Object.hasOwn(tags, name as string) ? tags[name as string] : undefined
    const content = fill(inner as string, values)
    parts.push(render ? render(content) : content)
    last = start + whole.length
  }
  if (last < template.length) parts.push(fill(template.slice(last), values))
  return parts
}
