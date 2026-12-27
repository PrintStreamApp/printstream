/**
 * Counts what a JSON document holds without parsing it.
 *
 * A receiver checks this before `JSON.parse`, beside its byte limit, so a document it would not
 * accept is refused in one pass over its bytes.
 */

/** How much one JSON document may hold. Sizes are counts, not bytes. */
export interface JsonLimits {
  /** Items across all arrays together. */
  maxArrayItems: number
  /** Key/value pairs across all objects together. */
  maxObjectEntries: number
  /** Arrays and objects together. */
  maxContainers: number
}

/** {@link JsonLimits} with the document's size in bytes. */
export interface JsonBodyLimits extends JsonLimits {
  maxBytes: number
}

/**
 * How much a request that carries a whole project edit may hold.
 *
 * Shared because the editor asks first: an edit over this is refused with nothing but "too large",
 * and only the editor knows which part is the cause. Triangle paint is the large part of an edit:
 * one short object entry for each painted triangle, so the entries stay above what the byte limit
 * can hold.
 */
export const PROJECT_EDIT_JSON_LIMITS: JsonBodyLimits = {
  maxBytes: 4 * 1024 * 1024,
  maxArrayItems: 100_000,
  maxObjectEntries: 400_000,
  maxContainers: 25_000
}

/** Nesting no real document reaches. */
const MAX_DEPTH = 256

const QUOTE = 0x22
const COMMA = 0x2c
const OPEN_ARRAY = 0x5b
const BACKSLASH = 0x5c
const CLOSE_ARRAY = 0x5d
const OPEN_OBJECT = 0x7b
const CLOSE_OBJECT = 0x7d

/**
 * Whether a JSON document holds more than `limits` allow, or nests absurdly deep.
 *
 * Exact for valid JSON, except that an empty array or object counts as holding one item. It does
 * not check that the document IS valid; that stays `JSON.parse`'s job.
 *
 * @param source The document's UTF-8 bytes. Other encodings would be misread, so a receiver that
 *   accepts them must refuse or convert them first.
 */
export function exceedsJsonLimits(source: Uint8Array, limits: JsonLimits): boolean {
  // Which kind of container each level is, so a comma is counted against the right total.
  const inArray = new Uint8Array(MAX_DEPTH + 1)
  let depth = 0
  let arrayItems = 0
  let objectEntries = 0
  let containers = 0

  for (let index = 0; index < source.length; index += 1) {
    switch (source[index]) {
      case QUOTE:
        // Skip the string. Every byte of a multi-byte character is above ASCII, so a quote or
        // backslash byte here is always the real character.
        for (index += 1; index < source.length && source[index] !== QUOTE; index += 1) {
          if (source[index] === BACKSLASH) index += 1
        }
        break
      case OPEN_ARRAY:
      case OPEN_OBJECT: {
        const isArray = source[index] === OPEN_ARRAY
        depth += 1
        containers += 1
        if (depth > MAX_DEPTH || containers > limits.maxContainers) return true
        inArray[depth] = isArray ? 1 : 0
        if (isArray) arrayItems += 1
        else objectEntries += 1
        break
      }
      case CLOSE_ARRAY:
      case CLOSE_OBJECT:
        if (depth > 0) depth -= 1
        break
      case COMMA:
        if (inArray[depth] === 1) arrayItems += 1
        else objectEntries += 1
        break
      default:
        continue
    }
    if (arrayItems > limits.maxArrayItems || objectEntries > limits.maxObjectEntries) return true
  }
  return false
}
