#!/usr/bin/env node
/**
 * Generates which process settings an object, and which a single part, can have of its own.
 *
 * The engine decides it: an object carries the options of `PrintObjectConfig` and
 * `PrintRegionConfig`, a part only those of `PrintRegionConfig`, and anything else on one is ignored.
 * BambuStudio builds its object and part settings tabs from the same two classes (`TabPrintObject` and
 * `TabPrintPart` in Tab.cpp). Only settings in our own catalogue are listed, in its order.
 *
 * Run after generate-process-settings.mjs.
 *
 * Usage: node scripts/dev/generate-process-setting-scopes.mjs [--src <bambustudio-src>]
 * Output: packages/shared/src/generated/process-setting-scopes.generated.ts
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const generatedDir = path.join(repoRoot, 'packages', 'shared', 'src', 'generated')

/** The option names of one `PRINT_CONFIG_CLASS_DEFINE(<className>, ((type, name))...)` block. */
function optionsOfClass(header, className) {
  const start = header.search(new RegExp(`PRINT_CONFIG_CLASS_DEFINE\\(\\s*${className}\\s*,`))
  if (start < 0) throw new Error(`${className} is not defined in PrintConfig.hpp`)
  // The blocks follow each other, so this one ends where the next definition starts.
  const rest = header.slice(start + 1)
  const next = rest.search(/PRINT_CONFIG_CLASS_(?:DERIVED_)?DEFINE/)
  const block = next < 0 ? rest : rest.slice(0, next)
  return new Set([...block.matchAll(/\(\(\s*[\w:<>]+\s*,\s*(\w+)\s*\)\)/g)].map((match) => match[1]))
}

/** Every setting the catalogue shows, page by page. */
function catalogueKeys() {
  const source = readFileSync(path.join(generatedDir, 'process-settings.generated.ts'), 'utf8')
  const catalogue = JSON.parse(source.slice(source.indexOf('= {') + 2))
  return Object.keys(catalogue.options)
}

const srcFlag = process.argv.indexOf('--src')
const sourceRoot = srcFlag > 0 ? path.resolve(process.argv[srcFlag + 1]) : path.join(repoRoot, 'tmp', 'bambustudio-src')
const header = readFileSync(path.join(sourceRoot, 'src', 'libslic3r', 'PrintConfig.hpp'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')

const region = optionsOfClass(header, 'PrintRegionConfig')
const object = optionsOfClass(header, 'PrintObjectConfig')
const keys = catalogueKeys()
const partKeys = keys.filter((key) => region.has(key))
const objectKeys = keys.filter((key) => region.has(key) || object.has(key))

const list = (name, comment, entries) =>
  `/** ${comment} */\nexport const ${name}: readonly string[] = [\n${entries.map((key) => `  '${key}'`).join(',\n')}\n]\n`
writeFileSync(path.join(generatedDir, 'process-setting-scopes.generated.ts'), `/**
 * GENERATED FILE - DO NOT EDIT.
 * Produced by scripts/dev/generate-process-setting-scopes.mjs from BambuStudio's PrintConfig.hpp.
 */

${list('ENGINE_OBJECT_PROCESS_KEYS', 'Settings the engine reads from an object.', objectKeys)}
${list('ENGINE_PART_PROCESS_KEYS', 'Settings the engine reads from one part of an object.', partKeys)}`)
console.log(`objects: ${objectKeys.length}, parts: ${partKeys.length}`)
