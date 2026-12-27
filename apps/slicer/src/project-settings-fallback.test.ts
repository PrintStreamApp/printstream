import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import yazl from 'yazl'
import { copyThreeMfWithProjectSettings, ensureEmbeddedProjectSettings, hasCompleteEmbeddedProjectSettings, hasEmbeddedProjectSettings } from './project-settings-fallback.js'
import { readZipEntryText } from './zip-io.js'
import { loadCatalog, renderText } from '@printstream/shared'
import { SliceFailure } from './slice-failure.js'

// Carries all three cross-domain sentinel keys (machine/process/filament), like every genuine
// BambuStudio project or --export-settings merge.
const COMPLETE_SETTINGS_JSON = '{"from":"project","printable_area":["0x0"],"layer_height":"0.2","nozzle_temperature":["220"]}'

async function writeThreeMf(dir: string, name: string, entries: Record<string, string>): Promise<string> {
  const filePath = path.join(dir, name)
  const zip = new yazl.ZipFile()
  const output = createWriteStream(filePath)
  zip.outputStream.pipe(output)
  for (const [entryName, content] of Object.entries(entries)) zip.addBuffer(Buffer.from(content, 'utf8'), entryName)
  zip.end()
  await new Promise<void>((resolve, reject) => { output.on('close', () => resolve()); output.on('error', reject) })
  return filePath
}

test('copyThreeMfWithProjectSettings adds project_settings.config and preserves other entries', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ps-fallback-'))
  try {
    const input = await writeThreeMf(dir, 'in.3mf', {
      '3D/3dmodel.model': '<model/>',
      'Metadata/model_settings.config': '<config/>',
      'Metadata/custom_gcode_per_layer.xml': '<custom_gcodes_per_layer/>'
    })
    assert.equal(await hasEmbeddedProjectSettings(input), false)

    const output = path.join(dir, 'out.3mf')
    await copyThreeMfWithProjectSettings(input, output, '{"from":"project","name":"project_settings"}')

    assert.equal(await hasEmbeddedProjectSettings(output), true)
    assert.equal(await readZipEntryText(output, 'Metadata/project_settings.config'), '{"from":"project","name":"project_settings"}')
    // Other entries survive unchanged: the injected 3MF must still carry the model + custom gcode.
    assert.equal(await readZipEntryText(output, '3D/3dmodel.model'), '<model/>')
    assert.equal(await readZipEntryText(output, 'Metadata/custom_gcode_per_layer.xml'), '<custom_gcodes_per_layer/>')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('hasEmbeddedProjectSettings detects a present (non-empty) project_settings.config', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ps-fallback-'))
  try {
    const present = await writeThreeMf(dir, 'present.3mf', { 'Metadata/project_settings.config': '{"from":"project"}' })
    const empty = await writeThreeMf(dir, 'empty.3mf', { 'Metadata/project_settings.config': '   ' })
    assert.equal(await hasEmbeddedProjectSettings(present), true)
    assert.equal(await hasEmbeddedProjectSettings(empty), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('ensureEmbeddedProjectSettings is a no-op (no CLI) for a project that embeds COMPLETE settings', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ps-fallback-'))
  try {
    const input = await writeThreeMf(dir, 'real.3mf', {
      '3D/3dmodel.model': '<model/>',
      'Metadata/project_settings.config': COMPLETE_SETTINGS_JSON
    })
    const result = await ensureEmbeddedProjectSettings({
      inputPath: input,
      cliPath: '/nonexistent/should-not-run',
      appDir: null,
      profileArgs: ['--load-settings', 'a.json;b.json', '--load-filaments', 'f.json'],
      workDir: dir,
      env: {},
      log: () => {}
    })
    // Same path back, and the CLI was never spawned (path is bogus): proves normal slicing is untouched.
    assert.equal(result, input)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('hasCompleteEmbeddedProjectSettings distinguishes a full config from the partial one a scaffold save embeds', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ps-fallback-'))
  try {
    const complete = await writeThreeMf(dir, 'complete.3mf', { 'Metadata/project_settings.config': COMPLETE_SETTINGS_JSON })
    // What the editor's save path writes for a settings-less new project: filaments + plate type only.
    const partial = await writeThreeMf(dir, 'partial.3mf', {
      'Metadata/project_settings.config': '{"filament_colour":["#00AE42"],"filament_type":["PLA"],"curr_bed_type":"Textured PEI Plate"}'
    })
    const absent = await writeThreeMf(dir, 'absent.3mf', { '3D/3dmodel.model': '<model/>' })
    assert.equal(await hasCompleteEmbeddedProjectSettings(complete), true)
    assert.equal(await hasCompleteEmbeddedProjectSettings(partial), false)
    assert.equal(await hasCompleteEmbeddedProjectSettings(absent), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('ensureEmbeddedProjectSettings completes a PARTIAL embedded config, overlaying its values on the export', async () => {
  // Regression: a new-project save embeds only the chosen filaments/plate type (and possibly a
  // retargeted machine). Embedding that as-is is as unsafe for the CLI's BBL-project loader as no
  // config at all, so the fallback must still synthesize, while keeping the project's values on top.
  const dir = await mkdtemp(path.join(tmpdir(), 'ps-fallback-'))
  try {
    // Stand-in for the CLI's --export-settings: writes a "genuine merged config" to the last arg.
    const fakeCli = path.join(dir, 'fake-cli.sh')
    await writeFile(
      fakeCli,
      '#!/bin/sh\nfor last; do :; done\nprintf %s \'{"printable_area":["0x0"],"layer_height":"0.2","nozzle_temperature":["220"],"curr_bed_type":"Cool Plate","filament_colour":["#FFFFFF"]}\' > "$last"\n',
      { mode: 0o755 }
    )
    const input = await writeThreeMf(dir, 'partial.3mf', {
      '3D/3dmodel.model': '<model/>',
      'Metadata/project_settings.config': '{"curr_bed_type":"Textured PEI Plate","filament_colour":["#00AE42"]}'
    })
    const result = await ensureEmbeddedProjectSettings({
      inputPath: input,
      cliPath: fakeCli,
      appDir: null,
      profileArgs: ['--load-settings', 'a.json;b.json'],
      workDir: dir,
      env: {},
      log: () => {}
    })
    assert.notEqual(result, input)
    const merged = JSON.parse(await readZipEntryText(result, 'Metadata/project_settings.config') ?? '{}') as Record<string, unknown>
    // Structural completeness from the export…
    assert.deepEqual(merged.printable_area, ['0x0'])
    assert.equal(merged.layer_height, '0.2')
    // …with the project's own choices winning where both define a key.
    assert.equal(merged.curr_bed_type, 'Textured PEI Plate')
    assert.deepEqual(merged.filament_colour, ['#00AE42'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('ensureEmbeddedProjectSettings is a no-op when there are no --load-settings and nothing to derive them from', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ps-fallback-'))
  try {
    const input = await writeThreeMf(dir, 'noload.3mf', { '3D/3dmodel.model': '<model/>' })
    const result = await ensureEmbeddedProjectSettings({
      inputPath: input,
      cliPath: '/nonexistent/should-not-run',
      appDir: null,
      profileArgs: [],
      workDir: dir,
      env: {},
      log: () => {}
    })
    assert.equal(result, input)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// Regression for the print-from-printer-card failure: a project whose embedded config is
// INCOMPLETE and names presets this slicer cannot resolve (a workspace-only custom process such
// as "0.24mm Standard @BBL H2D - Ryan") used to be sliced as-is. The BBL-project loader segfaults
// on a partial config at "Start to load files", so the user got an opaque exit 139, three times,
// because the crash classifier retried it. Fail with what is actually wrong instead.
test('ensureEmbeddedProjectSettings fails fast when the embedded config is incomplete and names no resolvable presets', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ps-fallback-'))
  try {
    const partial = JSON.stringify({
      // Missing the completeness sentinels (printable_area / layer_height / nozzle_temperature).
      printer_settings_id: 'Bambu Lab H2D 0.4 nozzle',
      print_settings_id: '0.24mm Standard @BBL H2D - Ryan',
      filament_settings_id: ['Bambu PETG Basic @BBL H2D 0.4 nozzle']
    })
    const input = await writeThreeMf(dir, 'partial.3mf', {
      '3D/3dmodel.model': '<model/>',
      'Metadata/project_settings.config': partial
    })
    const emptyProfiles = path.join(dir, 'profiles')
    await mkdir(emptyProfiles, { recursive: true })

    let refused: SliceFailure | null = null
    await assert.rejects(
      () => ensureEmbeddedProjectSettings({
        inputPath: input,
        cliPath: '/nonexistent/should-not-run',
        appDir: null,
        profileArgs: [],
        profileDir: emptyProfiles,
        workDir: dir,
        env: {},
        log: () => {}
      }),
      (error: Error) => {
        // Names the missing pieces and the presets it could not resolve, so the failure is
        // actionable rather than an exit code.
        assert.match(error.message, /incomplete/i)
        assert.match(error.message, /0\.24mm Standard @BBL H2D - Ryan/)
        // The English is unchanged since the sentence became catalog text, joins included.
        assert.match(error.message, /^This project's embedded settings are incomplete \(missing [a-z_, ]+\) and name no presets this slicer can resolve \(it names printer "Bambu Lab H2D 0\.4 nozzle", process "0\.24mm Standard @BBL H2D - Ryan", filament "Bambu PETG Basic @BBL H2D 0\.4 nozzle"\)\. Pick a process and filament profile for the slice, or re-save the project so it embeds complete settings\.$/)
        // Must NOT look like a CLI exit, or the API's retry classifiers would burn retries on a
        // deterministic failure.
        assert.doesNotMatch(error.message, /exited with code/i)
        assert.ok(error instanceof SliceFailure)
        assert.equal(error.text.key, 'slicer.error.embedded-settings-incomplete-named')
        refused = error
        return true
      }
    )
    // The preset list joins with the language's own list comma.
    await loadCatalog('ja-JP')
    assert.ok(refused)
    assert.match(renderText('ja-JP', (refused as SliceFailure).text), /プリンター「Bambu Lab H2D 0\.4 nozzle」、プロセス「0\.24mm Standard @BBL H2D - Ryan」、フィラメント「Bambu PETG Basic @BBL H2D 0\.4 nozzle」/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('ensureEmbeddedProjectSettings completes a project-preset slice (no load args) via the presets the settings name', async () => {
  // Regression for the deterministic exit-139: a slice using the PROJECT process preset loads no
  // external profiles, so the CLI reads the embedded settings bare, and a partial config (what a
  // pre-fix scaffold save embedded, or any incomplete third-party file) segfaults the loader at
  // "Start to load files". The fallback must derive its export args from the preset NAMES the
  // settings carry, resolved against the slicer's builtin catalog.
  const dir = await mkdtemp(path.join(tmpdir(), 'ps-fallback-'))
  try {
    const fakeCli = path.join(dir, 'fake-cli.sh')
    // Records its args so the test can assert which presets the export loaded.
    await writeFile(
      fakeCli,
      '#!/bin/sh\necho "$@" > "$(dirname "$0")/cli-args.txt"\nfor last; do :; done\nprintf %s \'{"printable_area":["0x0"],"layer_height":"0.2","nozzle_temperature":["220"]}\' > "$last"\n',
      { mode: 0o755 }
    )
    const profileDir = path.join(dir, 'profiles')
    const machineName = 'Bambu Lab P1S 0.4 nozzle'
    const processName = '0.20mm Standard @BBL X1C'
    const filamentName = 'Bambu PLA Basic @BBL P1S 0.4 nozzle'
    await mkdir(path.join(profileDir, 'machine_full'), { recursive: true })
    await mkdir(path.join(profileDir, 'process_full'), { recursive: true })
    await mkdir(path.join(profileDir, 'filament_full'), { recursive: true })
    await writeFile(path.join(profileDir, 'machine_full', `${machineName}.json`), '{"type":"machine"}')
    await writeFile(path.join(profileDir, 'process_full', `${processName}.json`), '{"type":"process"}')
    await writeFile(path.join(profileDir, 'filament_full', `${filamentName}.json`), '{"type":"filament"}')

    const input = await writeThreeMf(dir, 'partial-project-preset.3mf', {
      '3D/3dmodel.model': '<model/>',
      'Metadata/project_settings.config': JSON.stringify({
        printer_settings_id: machineName,
        print_settings_id: processName,
        filament_settings_id: [filamentName],
        curr_bed_type: 'Supertack Plate',
        filament_colour: ['#FFFFFF']
      })
    })
    const result = await ensureEmbeddedProjectSettings({
      inputPath: input,
      cliPath: fakeCli,
      appDir: null,
      profileArgs: [],
      profileDir,
      workDir: dir,
      env: {},
      log: () => {}
    })
    assert.notEqual(result, input)
    const merged = JSON.parse(await readZipEntryText(result, 'Metadata/project_settings.config') ?? '{}') as Record<string, unknown>
    assert.deepEqual(merged.printable_area, ['0x0'])
    assert.equal(merged.curr_bed_type, 'Supertack Plate')
    const cliArgs = await readFile(path.join(dir, 'cli-args.txt'), 'utf8')
    assert.match(cliArgs, /--load-settings/)
    assert.match(cliArgs, new RegExp(machineName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    assert.match(cliArgs, /--load-filaments/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('ensureEmbeddedProjectSettings falls back to Generic PLA when the named filament does not resolve', async () => {
  // The exact failing shape from the field: the pre-slice metadata rewrite stores filament
  // DISPLAY names ("Bambu PLA Basic") in filament_settings_id, which match no catalog file, and
  // an export with NO filament preset omits the per-filament override arrays
  // (filament_retraction_length, …), on which the bare loader still segfaults. The export args
  // must cover the filament domain via the Generic PLA fallback.
  const dir = await mkdtemp(path.join(tmpdir(), 'ps-fallback-'))
  try {
    const fakeCli = path.join(dir, 'fake-cli.sh')
    await writeFile(
      fakeCli,
      '#!/bin/sh\necho "$@" > "$(dirname "$0")/cli-args.txt"\nfor last; do :; done\nprintf %s \'{"printable_area":["0x0"],"layer_height":"0.2","nozzle_temperature":["220"]}\' > "$last"\n',
      { mode: 0o755 }
    )
    const profileDir = path.join(dir, 'profiles')
    await mkdir(path.join(profileDir, 'machine_full'), { recursive: true })
    await mkdir(path.join(profileDir, 'process_full'), { recursive: true })
    await mkdir(path.join(profileDir, 'filament_full'), { recursive: true })
    await writeFile(path.join(profileDir, 'machine_full', 'Bambu Lab P1S 0.4 nozzle.json'), '{"type":"machine"}')
    await writeFile(path.join(profileDir, 'process_full', '0.20mm Standard @BBL X1C.json'), '{"type":"process"}')
    await writeFile(path.join(profileDir, 'filament_full', 'Generic PLA.json'), '{"type":"filament"}')

    const input = await writeThreeMf(dir, 'display-name-filament.3mf', {
      '3D/3dmodel.model': '<model/>',
      'Metadata/project_settings.config': JSON.stringify({
        printer_settings_id: ['Bambu Lab P1S 0.4 nozzle'],
        print_settings_id: ['0.20mm Standard @BBL X1C'],
        filament_settings_id: ['Bambu PLA Basic'],
        filament_colour: ['#FFFFFF']
      })
    })
    const result = await ensureEmbeddedProjectSettings({
      inputPath: input,
      cliPath: fakeCli,
      appDir: null,
      profileArgs: [],
      profileDir,
      workDir: dir,
      env: {},
      log: () => {}
    })
    assert.notEqual(result, input)
    const cliArgs = await readFile(path.join(dir, 'cli-args.txt'), 'utf8')
    assert.match(cliArgs, /--load-filaments/)
    assert.match(cliArgs, /Generic PLA/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('ensureEmbeddedProjectSettings covers a material-changed slot from its NAMED preset, not Generic PLA', async () => {
  // The material-leak fix: the editor save DROPPED the old material's physics (incl. the
  // nozzle_temperature sentinel) on a material change, so this config lands incomplete on purpose.
  // The slice loads a machine profile (--load-settings) but no --load-filaments, so filament
  // coverage must be derived from the NEW preset names the settings still carry, otherwise the
  // re-synth would collapse to Generic PLA and the new material would slice with generic temps.
  const dir = await mkdtemp(path.join(tmpdir(), 'ps-fallback-'))
  try {
    const fakeCli = path.join(dir, 'fake-cli.sh')
    await writeFile(
      fakeCli,
      '#!/bin/sh\necho "$@" > "$(dirname "$0")/cli-args.txt"\nfor last; do :; done\nprintf %s \'{"printable_area":["0x0"],"layer_height":"0.2","nozzle_temperature":["255","220"]}\' > "$last"\n',
      { mode: 0o755 }
    )
    const profileDir = path.join(dir, 'profiles')
    const petg = 'Bambu PETG Basic @BBL P1S'
    const pla = 'Bambu PLA Basic @BBL P1S'
    await mkdir(path.join(profileDir, 'filament_full'), { recursive: true })
    await writeFile(path.join(profileDir, 'filament_full', `${petg}.json`), '{"type":"filament"}')
    await writeFile(path.join(profileDir, 'filament_full', `${pla}.json`), '{"type":"filament"}')
    await writeFile(path.join(profileDir, 'filament_full', 'Generic PLA.json'), '{"type":"filament"}')

    // Incomplete: NO nozzle_temperature (stripped by the editor on the material change), but the
    // preset names survive so the slicer can re-derive per-slot physics.
    const input = await writeThreeMf(dir, 'material-changed.3mf', {
      '3D/3dmodel.model': '<model/>',
      'Metadata/project_settings.config': JSON.stringify({
        printable_area: ['0x0'],
        layer_height: '0.2',
        filament_settings_id: [petg, pla],
        filament_type: ['PETG', 'PLA'],
        filament_colour: ['#00AE42', '#FFFFFF']
      })
    })
    const result = await ensureEmbeddedProjectSettings({
      inputPath: input,
      cliPath: fakeCli,
      appDir: null,
      profileArgs: ['--load-settings', 'machine.json'],
      profileDir,
      workDir: dir,
      env: {},
      log: () => {}
    })
    assert.notEqual(result, input)
    const cliArgs = await readFile(path.join(dir, 'cli-args.txt'), 'utf8')
    assert.match(cliArgs, /--load-filaments/)
    // Both NEW materials are loaded (in order), so the export carries PETG + PLA physics…
    assert.match(cliArgs, new RegExp(petg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    assert.match(cliArgs, new RegExp(pla.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    // …not a single Generic PLA baseline.
    assert.doesNotMatch(cliArgs, /Generic PLA/)
    // The project's own identity still wins in the overlay.
    const merged = JSON.parse(await readZipEntryText(result, 'Metadata/project_settings.config') ?? '{}') as Record<string, unknown>
    assert.deepEqual(merged.filament_type, ['PETG', 'PLA'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('ensureEmbeddedProjectSettings THROWS the CLI reason when the settings export fails, instead of slicing the partial config', async () => {
  // Regression for the Kawasaki funnel incident: a stale slice-dialog selection paired an X1C
  // process with the H2D machine, the export exited 239 (CLI_PROCESS_NOT_COMPATIBLE), and the old
  // "slice the scaffold 3MF as-is" fallback fed the partial config to the BBL-project loader,
  // a deterministic segfault surfaced as an opaque exit 139. The failure must instead carry the
  // CLI's own reason, in the `Slicer CLI exited with code N` shape the API's compatibility
  // classifier keys on (so it can drop the incompatible built-ins and retry).
  const dir = await mkdtemp(path.join(tmpdir(), 'ps-fallback-'))
  try {
    const fakeCli = path.join(dir, 'fake-cli.sh')
    // Mimics BambuStudio: the [error] reason goes to STDOUT, exit code 239 (= -17 & 0xff).
    await writeFile(
      fakeCli,
      '#!/bin/sh\necho "[2026-07-18 05:24:53.1] [0x1] [error]   run 2993: process not compatible with printer."\necho "run found error, return -17, exit..."\nexit 239\n',
      { mode: 0o755 }
    )
    const input = await writeThreeMf(dir, 'partial.3mf', {
      '3D/3dmodel.model': '<model/>',
      'Metadata/project_settings.config': '{"curr_bed_type":"High Temp Plate","filament_colour":["#001489"]}'
    })
    const logged: string[] = []
    await assert.rejects(
      ensureEmbeddedProjectSettings({
        inputPath: input,
        cliPath: fakeCli,
        appDir: null,
        profileArgs: ['--load-settings', 'machine.json;process.json'],
        workDir: dir,
        env: {},
        log: (message) => logged.push(message)
      }),
      (error: Error) => {
        assert.match(error.message, /^Slicer CLI exited with code 239 while merging project settings for slicing \(.+\)$/)
        assert.ok(error instanceof SliceFailure)
        assert.equal(error.text.key, 'slicer.error.settings-export-exited-detail')
        assert.match(error.message, /process not compatible with printer/)
        return true
      }
    )
    // The reason must also reach the job's output log for diagnosis.
    assert.equal(logged.some((line) => line.includes('process not compatible with printer')), true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('ensureEmbeddedProjectSettings THROWS when the export runs but produces no settings output', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ps-fallback-'))
  try {
    // Exits 0 but never writes the --export-settings file.
    const fakeCli = path.join(dir, 'fake-cli.sh')
    await writeFile(fakeCli, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    const input = await writeThreeMf(dir, 'partial.3mf', {
      '3D/3dmodel.model': '<model/>',
      'Metadata/project_settings.config': '{"filament_colour":["#FFFFFF"]}'
    })
    await assert.rejects(
      ensureEmbeddedProjectSettings({
        inputPath: input,
        cliPath: fakeCli,
        appDir: null,
        profileArgs: ['--load-settings', 'machine.json'],
        workDir: dir,
        env: {},
        log: () => {}
      }),
      (error: Error) => {
        assert.equal(error.message, 'Slicer settings export produced no output while merging project settings for slicing (export produced no settings output)')
        return true
      }
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('ensureEmbeddedProjectSettings refuses a partial project-preset config naming unknown presets', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ps-fallback-'))
  try {
    const profileDir = path.join(dir, 'profiles')
    const input = await writeThreeMf(dir, 'unknown-presets.3mf', {
      '3D/3dmodel.model': '<model/>',
      'Metadata/project_settings.config': '{"printer_settings_id":"My Custom Machine","filament_colour":["#FFFFFF"]}'
    })
    // Was "slices as-is": a partial config reaching the BBL-project loader is a deterministic
    // segfault, so proceeding could only ever turn a nameable problem into an opaque exit 139.
    await assert.rejects(
      () => ensureEmbeddedProjectSettings({
        inputPath: input,
        cliPath: '/nonexistent/should-not-run',
        appDir: null,
        profileArgs: [],
        profileDir,
        workDir: dir,
        env: {},
        log: () => {}
      }),
      (error: Error) => {
        assert.match(error.message, /My Custom Machine/)
        return true
      }
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// Regression for the exit-139 reproduced from the field: a 2-filament project whose FIRST slot
// names an unresolvable display name ("Bambu PETG Basic" rather than the real
// "Bambu PETG Basic @BBL H2D 0.4 nozzle", a name poisoned into the 3MF by an old save). The
// export args used to filter the miss out and pass ONE `--load-filaments` path for a TWO-filament
// project; BambuStudio sizes its per-filament vectors from that count, indexes them by the
// project's slot ids, and segfaults the loader at "Start to load files".
test('an unresolvable filament name is PADDED, never dropped, so --load-filaments keeps the slot count', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ps-fallback-'))
  try {
    const fakeCli = path.join(dir, 'fake-cli.sh')
    await writeFile(
      fakeCli,
      // One arg per LINE: preset paths contain spaces, so a flat `echo "$@"` is unparseable.
      '#!/bin/sh\nprintf \'%s\\n\' "$@" > "$(dirname "$0")/cli-args.txt"\nfor last; do :; done\nprintf %s \'{"printable_area":["0x0"],"layer_height":"0.2","nozzle_temperature":["220"]}\' > "$last"\n',
      { mode: 0o755 }
    )
    const profileDir = path.join(dir, 'profiles')
    const machineName = 'Bambu Lab H2D 0.4 nozzle'
    const processName = '0.20mm Standard @BBL H2D'
    const supportName = 'Bambu Support For PLA/PETG @BBL H2D'
    await mkdir(path.join(profileDir, 'machine_full'), { recursive: true })
    await mkdir(path.join(profileDir, 'process_full'), { recursive: true })
    await mkdir(path.join(profileDir, 'filament_full'), { recursive: true })
    await writeFile(path.join(profileDir, 'machine_full', `${machineName}.json`), '{"type":"machine"}')
    await writeFile(path.join(profileDir, 'process_full', `${processName}.json`), '{"type":"process"}')
    await writeFile(path.join(profileDir, 'filament_full', 'Generic PLA.json'), '{"type":"filament"}')
    // Written with the reader's sanitizer, which maps the "/" in the preset name to "-".
    await writeFile(path.join(profileDir, 'filament_full', 'Bambu Support For PLA-PETG @BBL H2D.json'), '{"type":"filament"}')

    const input = await writeThreeMf(dir, 'poisoned-filament-name.3mf', {
      '3D/3dmodel.model': '<model/>',
      'Metadata/project_settings.config': JSON.stringify({
        printer_settings_id: machineName,
        print_settings_id: processName,
        // Slot 1 carries a DISPLAY name no catalog contains; slot 2 resolves.
        filament_settings_id: ['Bambu PETG Basic', supportName],
        filament_colour: ['#001489', '#808080']
      })
    })

    await ensureEmbeddedProjectSettings({
      inputPath: input,
      cliPath: fakeCli,
      appDir: null,
      profileArgs: [],
      profileDir,
      workDir: dir,
      env: {},
      log: () => {}
    })

    const cliArgs = (await readFile(path.join(dir, 'cli-args.txt'), 'utf8')).split('\n')
    const loaded = cliArgs[cliArgs.indexOf('--load-filaments') + 1] ?? ''
    const loadedPaths = loaded.split(';').filter(Boolean)
    assert.equal(loadedPaths.length, 2, `expected one filament path per project slot, got: ${loaded}`)
    // The miss is padded with Generic PLA; the slot that DID resolve keeps its own preset.
    assert.match(loadedPaths[0] ?? '', /Generic PLA\.json$/)
    assert.match(loadedPaths[1] ?? '', /Bambu Support For PLA-PETG @BBL H2D\.json$/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('names the missing sentinel keys when it completes a partial config', async () => {
  // Without this the job log said only "Completing partial embedded project settings", which is
  // not enough to diagnose a project that reached this path despite embedding complete settings,
  // and this step REPLACES the settings, so the following slice inherits whatever it produced.
  const dir = await mkdtemp(path.join(tmpdir(), 'ps-fallback-'))
  try {
    const fakeCli = path.join(dir, 'fake-cli.sh')
    await writeFile(
      fakeCli,
      `#!/bin/sh\nwhile [ $# -gt 0 ]; do\n  if [ "$1" = "--export-settings" ]; then printf '%s' '${COMPLETE_SETTINGS_JSON}' > "$2"; fi\n  shift\ndone\nexit 0\n`,
      { mode: 0o755 }
    )
    // Carries `printable_area` but neither `layer_height` nor `nozzle_temperature`.
    const input = await writeThreeMf(dir, 'partial.3mf', {
      '3D/3dmodel.model': '<model/>',
      'Metadata/project_settings.config': '{"printable_area":["0x0"],"filament_colour":["#001489"]}'
    })
    const logged: string[] = []
    await ensureEmbeddedProjectSettings({
      inputPath: input,
      cliPath: fakeCli,
      appDir: null,
      profileArgs: ['--load-settings', 'machine.json;process.json'],
      workDir: dir,
      env: {},
      log: (message) => logged.push(message)
    })

    const line = logged.find((message) => message.startsWith('Completing partial'))
    assert.ok(line, `expected a completion log line, got ${JSON.stringify(logged)}`)
    assert.match(line, /missing layer_height, nozzle_temperature/)
    assert.doesNotMatch(line, /printable_area/)
    assert.match(line, /2 profile args/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// The CLI cannot export with HALF a machine/process pair: a machine preset with no process makes
// it test the (unloaded) project's `print_compatible_printers`, always empty here since
// `--export-settings` loads no 3MF, and exit 239 "process not compatible with printer"; a process
// with no machine fails the same check from the other side. The pairing tests below pin the repair:
// derive the missing half from the embedded settings' own lineage, or drop the half that was
// loaded. (The production shape: an editor slice whose material change stripped the filament
// physics, targeting a CUSTOM machine with the project's own process: the custom machine survives
// the API's builtin-drop retry, so without the pairing the job can never succeed.)

test('settings export derives a process from the embedded lineage when the args carry only a machine', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ps-fallback-'))
  try {
    const fakeCli = path.join(dir, 'fake-cli.sh')
    await writeFile(
      fakeCli,
      '#!/bin/sh\necho "$@" > "$(dirname "$0")/cli-args.txt"\nfor last; do :; done\nprintf %s \'{"printable_area":["0x0"],"layer_height":"0.2","nozzle_temperature":["220"]}\' > "$last"\n',
      { mode: 0o755 }
    )
    const profileDir = path.join(dir, 'profiles')
    await mkdir(path.join(profileDir, 'process_full'), { recursive: true })
    await mkdir(path.join(profileDir, 'filament_full'), { recursive: true })
    // The process the project's own preset inherits from: compatible with the machine's base.
    await writeFile(
      path.join(profileDir, 'process_full', '0.28mm Extra Draft @BBL P1P.json'),
      JSON.stringify({ type: 'process', name: '0.28mm Extra Draft @BBL P1P', from: 'system', compatible_printers: ['Bambu Lab P1P 0.4 nozzle'] })
    )
    // The machine's default process also exists: the LINEAGE candidate must win over it.
    await writeFile(
      path.join(profileDir, 'process_full', '0.20mm Standard @BBL P1P.json'),
      JSON.stringify({ type: 'process', name: '0.20mm Standard @BBL P1P', from: 'system', compatible_printers: ['Bambu Lab P1P 0.4 nozzle'] })
    )
    await writeFile(path.join(profileDir, 'filament_full', 'Generic PLA.json'), '{"type":"filament"}')
    // A CUSTOM machine as the slicer materializes one: User + inherits naming the system base.
    const machinePath = path.join(dir, 'custom-machine.json')
    await writeFile(machinePath, JSON.stringify({
      type: 'machine',
      name: 'Bambu Lab P1P 0.4 nozzle - No Aux Fan',
      from: 'User',
      inherits: 'Bambu Lab P1P 0.4 nozzle',
      default_print_profile: '0.20mm Standard @BBL P1P'
    }))
    // Partial embedded settings, as the material-change drop leaves them: process block intact,
    // filament physics (the nozzle_temperature sentinel) gone, preset names naming a custom
    // process that resolves nowhere, only its inherits_group lineage does.
    const input = await writeThreeMf(dir, 'mike.3mf', {
      '3D/3dmodel.model': '<model/>',
      'Metadata/project_settings.config': JSON.stringify({
        printable_area: ['0x0'],
        layer_height: '0.28',
        print_settings_id: '0.28mm Draft Mod - Game case',
        printer_settings_id: 'Bambu Lab P1P 0.4 nozzle - No Aux Fan',
        inherits_group: ['0.28mm Extra Draft @BBL P1P', 'Generic PLA @BBL P1P', 'Bambu Lab P1P 0.4 nozzle'],
        filament_settings_id: ['Elegoo Pla - Black no aux'],
        filament_type: ['PLA'],
        filament_colour: ['#161616']
      })
    })
    const logged: string[] = []
    const result = await ensureEmbeddedProjectSettings({
      inputPath: input,
      cliPath: fakeCli,
      appDir: null,
      profileArgs: ['--load-settings', machinePath],
      profileDir,
      workDir: dir,
      env: {},
      log: (message) => logged.push(message)
    })
    assert.notEqual(result, input)
    const cliArgs = await readFile(path.join(dir, 'cli-args.txt'), 'utf8')
    // The machine the user picked is still loaded…
    assert.match(cliArgs, /custom-machine\.json/)
    // …now paired with the process the project's lineage names, not the machine's generic default.
    assert.match(cliArgs, /0\.28mm Extra Draft @BBL P1P\.json/)
    assert.doesNotMatch(cliArgs, /0\.20mm Standard @BBL P1P\.json/)
    assert.equal(logged.some((line) => /pairing the machine with process/i.test(line)), true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('settings export drops the machine when no compatible process can be derived', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ps-fallback-'))
  try {
    const fakeCli = path.join(dir, 'fake-cli.sh')
    await writeFile(
      fakeCli,
      '#!/bin/sh\necho "$@" > "$(dirname "$0")/cli-args.txt"\nfor last; do :; done\nprintf %s \'{"printable_area":["0x0"],"layer_height":"0.2","nozzle_temperature":["220"]}\' > "$last"\n',
      { mode: 0o755 }
    )
    const profileDir = path.join(dir, 'profiles')
    await mkdir(path.join(profileDir, 'process_full'), { recursive: true })
    await mkdir(path.join(profileDir, 'filament_full'), { recursive: true })
    // The only resolvable process targets a DIFFERENT machine: loading it beside this machine
    // would 239 just like loading no process at all, so the machine has to go instead.
    await writeFile(
      path.join(profileDir, 'process_full', '0.20mm Standard @BBL P1P.json'),
      JSON.stringify({ type: 'process', name: '0.20mm Standard @BBL P1P', from: 'system', compatible_printers: ['Bambu Lab X1 Carbon 0.4 nozzle'] })
    )
    await writeFile(path.join(profileDir, 'filament_full', 'Generic PLA.json'), '{"type":"filament"}')
    const machinePath = path.join(dir, 'custom-machine.json')
    await writeFile(machinePath, JSON.stringify({
      type: 'machine',
      name: 'Bambu Lab P1P 0.4 nozzle - No Aux Fan',
      from: 'User',
      inherits: 'Bambu Lab P1P 0.4 nozzle',
      default_print_profile: '0.20mm Standard @BBL P1P'
    }))
    const input = await writeThreeMf(dir, 'partial.3mf', {
      '3D/3dmodel.model': '<model/>',
      'Metadata/project_settings.config': JSON.stringify({
        printable_area: ['0x0'],
        layer_height: '0.28',
        filament_settings_id: ['Elegoo Pla - Black no aux'],
        filament_type: ['PLA'],
        filament_colour: ['#161616']
      })
    })
    const logged: string[] = []
    const result = await ensureEmbeddedProjectSettings({
      inputPath: input,
      cliPath: fakeCli,
      appDir: null,
      profileArgs: ['--load-settings', machinePath],
      profileDir,
      workDir: dir,
      env: {},
      log: (message) => logged.push(message)
    })
    assert.notEqual(result, input)
    const cliArgs = await readFile(path.join(dir, 'cli-args.txt'), 'utf8')
    // The unpaired machine is gone; the filament domain still gets covered so the merge is complete.
    assert.doesNotMatch(cliArgs, /--load-settings/)
    assert.doesNotMatch(cliArgs, /custom-machine\.json/)
    assert.match(cliArgs, /--load-filaments/)
    assert.equal(logged.some((line) => /without the machine preset/i.test(line)), true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('settings export derives a machine from the process compatibility list when the args carry only a process', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ps-fallback-'))
  try {
    const fakeCli = path.join(dir, 'fake-cli.sh')
    await writeFile(
      fakeCli,
      '#!/bin/sh\necho "$@" > "$(dirname "$0")/cli-args.txt"\nfor last; do :; done\nprintf %s \'{"printable_area":["0x0"],"layer_height":"0.2","nozzle_temperature":["220"]}\' > "$last"\n',
      { mode: 0o755 }
    )
    const profileDir = path.join(dir, 'profiles')
    await mkdir(path.join(profileDir, 'machine_full'), { recursive: true })
    await mkdir(path.join(profileDir, 'filament_full'), { recursive: true })
    await writeFile(
      path.join(profileDir, 'machine_full', 'Bambu Lab P1P 0.4 nozzle.json'),
      JSON.stringify({ type: 'machine', name: 'Bambu Lab P1P 0.4 nozzle', from: 'system' })
    )
    await writeFile(path.join(profileDir, 'filament_full', 'Generic PLA.json'), '{"type":"filament"}')
    // A custom process (the API retry dropped its builtin machine companion, keeping this).
    const processPath = path.join(dir, 'custom-process.json')
    await writeFile(processPath, JSON.stringify({
      type: 'process',
      name: '0.28mm Draft Mod - Game case',
      from: 'User',
      inherits: '0.28mm Extra Draft @BBL P1P',
      compatible_printers: ['Bambu Lab P1P 0.4 nozzle']
    }))
    const input = await writeThreeMf(dir, 'partial.3mf', {
      '3D/3dmodel.model': '<model/>',
      'Metadata/project_settings.config': JSON.stringify({
        printable_area: ['0x0'],
        layer_height: '0.28',
        printer_settings_id: 'Bambu Lab P1P 0.4 nozzle - No Aux Fan',
        filament_settings_id: ['Elegoo Pla - Black no aux'],
        filament_type: ['PLA'],
        filament_colour: ['#161616']
      })
    })
    const result = await ensureEmbeddedProjectSettings({
      inputPath: input,
      cliPath: fakeCli,
      appDir: null,
      profileArgs: ['--load-settings', processPath],
      profileDir,
      workDir: dir,
      env: {},
      log: () => {}
    })
    assert.notEqual(result, input)
    const cliArgs = await readFile(path.join(dir, 'cli-args.txt'), 'utf8')
    assert.match(cliArgs, /custom-process\.json/)
    assert.match(cliArgs, /Bambu Lab P1P 0\.4 nozzle\.json/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('settings export leaves a complete machine + process pair untouched', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ps-fallback-'))
  try {
    const fakeCli = path.join(dir, 'fake-cli.sh')
    await writeFile(
      fakeCli,
      '#!/bin/sh\necho "$@" > "$(dirname "$0")/cli-args.txt"\nfor last; do :; done\nprintf %s \'{"printable_area":["0x0"],"layer_height":"0.2","nozzle_temperature":["220"]}\' > "$last"\n',
      { mode: 0o755 }
    )
    const profileDir = path.join(dir, 'profiles')
    await mkdir(path.join(profileDir, 'filament_full'), { recursive: true })
    await writeFile(path.join(profileDir, 'filament_full', 'Generic PLA.json'), '{"type":"filament"}')
    const machinePath = path.join(dir, 'machine.json')
    const processPath = path.join(dir, 'process.json')
    await writeFile(machinePath, JSON.stringify({ type: 'machine', name: 'Bambu Lab P1P 0.4 nozzle', from: 'system' }))
    await writeFile(processPath, JSON.stringify({ type: 'process', name: '0.20mm Standard @BBL P1P', from: 'system', compatible_printers: ['Bambu Lab P1P 0.4 nozzle'] }))
    const input = await writeThreeMf(dir, 'partial.3mf', {
      '3D/3dmodel.model': '<model/>',
      'Metadata/project_settings.config': '{"printable_area":["0x0"],"filament_colour":["#001489"]}'
    })
    await ensureEmbeddedProjectSettings({
      inputPath: input,
      cliPath: fakeCli,
      appDir: null,
      profileArgs: ['--load-settings', `${machinePath};${processPath}`],
      profileDir,
      workDir: dir,
      env: {},
      log: () => {}
    })
    const cliArgs = await readFile(path.join(dir, 'cli-args.txt'), 'utf8')
    assert.match(cliArgs, new RegExp(`--load-settings ${machinePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')};${processPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a completed project gets a purge table for every material and no one-nozzle leftovers', async () => {
  // The engine's export knows neither the project's materials nor its nozzles: without colours its
  // purge table is for one material, and it lists one installed nozzle for a two-extruder machine.
  const dir = await mkdtemp(path.join(tmpdir(), 'ps-fallback-'))
  try {
    const fakeCli = path.join(dir, 'fake-cli.sh')
    const exported = {
      printable_area: ['0x0'], layer_height: '0.2', nozzle_temperature: ['220', '220'],
      filament_settings_id: ['PLA', 'PLA'], filament_map: ['1'], filament_map_2: ['1'],
      nozzle_diameter: ['0.4', '0.4'], extruder_nozzle_count: ['1'], extruder_nozzle_volume_type: ['Standard'],
      extruder_nozzle_diameter: ['0.4'], extruder_nozzle_slot: [], extruder_nozzle_stats: []
    }
    await writeFile(
      fakeCli,
      `#!/bin/sh\nprintf '%s\\n' "$@" > '${path.join(dir, 'args.txt')}'\nfor last; do :; done\nprintf %s '${JSON.stringify(exported)}' > "$last"\n`,
      { mode: 0o755 }
    )
    const complete = async (settings: Record<string, unknown>, filaments: string) => {
      const input = await writeThreeMf(dir, 'fresh.3mf', {
        '3D/3dmodel.model': '<model/>',
        'Metadata/project_settings.config': JSON.stringify(settings)
      })
      const result = await ensureEmbeddedProjectSettings({
        inputPath: input, cliPath: fakeCli, appDir: null,
        profileArgs: ['--load-settings', 'a.json;b.json', '--load-filaments', filaments],
        workDir: dir, env: {}, log: () => {}
      })
      const args = (await readFile(path.join(dir, 'args.txt'), 'utf8')).trim().split('\n')
      const flag = args.indexOf('--filament-colour')
      return {
        colours: flag < 0 ? null : args[flag + 1],
        settings: JSON.parse(await readZipEntryText(result, 'Metadata/project_settings.config') ?? '{}') as Record<string, unknown>
      }
    }

    const two = await complete({ filament_colour: ['#00AE42', 'green'] }, 'p.json;p.json')
    assert.equal(two.colours, '#00AE42;#FFFFFF', 'a colour the engine would refuse is replaced')
    for (const key of ['extruder_nozzle_count', 'extruder_nozzle_volume_type', 'extruder_nozzle_diameter', 'extruder_nozzle_slot', 'extruder_nozzle_stats', 'filament_map', 'filament_map_2']) {
      assert.equal(key in two.settings, false, key)
    }
    assert.deepEqual(two.settings.nozzle_diameter, ['0.4', '0.4'])
    assert.deepEqual((await complete({ filament_map: ['2', '1'] }, 'p.json;p.json')).settings.filament_map, ['2', '1'], "the project's own map stays")
    assert.deepEqual((await complete({ extruder_nozzle_stats: ['Standard#1', 'High Flow#1'] }, 'p.json;p.json')).settings.extruder_nozzle_stats, ['Standard#1', 'High Flow#1'], "the project's own counts stay")
    assert.equal((await complete({}, 'p.json')).colours, null, 'one material needs no table')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

/** Complete a partial H3C project over what the engine exports for a PLA preset with two nozzle variants. */
async function completeH3cProject(embedded: Record<string, unknown>, filamentCount = 1): Promise<Record<string, unknown>> {
  const each = (values: string[]) => Array.from({ length: filamentCount }, () => values).flat()
  const exported = {
    printable_area: ['0x0'], layer_height: '0.2', filament_settings_id: each(['Bambu PLA Basic @BBL H3C']), filament_colour: each(['#FFFFFF']),
    filament_extruder_variant: each(['Direct Drive Standard', 'Direct Drive High Flow']),
    filament_self_index: Array.from({ length: filamentCount }, (_unused, slot) => [String(slot + 1), String(slot + 1)]).flat(),
    nozzle_temperature: Array.from({ length: filamentCount }, (_unused, slot) => [`${slot + 1}20`, `${slot + 1}30`]).flat(),
    inherits_group: ['', ...each(['']), '']
  }
  const dir = await mkdtemp(path.join(tmpdir(), 'ps-fallback-'))
  try {
    const fakeCli = path.join(dir, 'fake-cli.sh')
    await writeFile(fakeCli, `#!/bin/sh\nfor last; do :; done\nprintf %s '${JSON.stringify(exported)}' > "$last"\n`, { mode: 0o755 })
    const input = await writeThreeMf(dir, 'partial.3mf', { '3D/3dmodel.model': '<model/>', 'Metadata/project_settings.config': JSON.stringify(embedded) })
    const result = await ensureEmbeddedProjectSettings({
      inputPath: input, cliPath: fakeCli, appDir: null, profileArgs: ['--load-settings', 'a.json;b.json'], workDir: dir, env: {}, log: () => {}
    })
    return JSON.parse(await readZipEntryText(result, 'Metadata/project_settings.config') ?? '{}') as Record<string, unknown>
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const H3C_VARIANTS = ['Direct Drive Standard', 'Direct Drive High Flow', 'Direct Drive TPU285']

test('a calibration project gets a lineage entry for its filament, and the nozzles its preset is made for', async () => {
  // The API writes the machine before there is a filament, so it can only list every nozzle of the H3C.
  const merged = await completeH3cProject({
    filament_settings_id: ['My own PLA'], filament_extruder_variant: H3C_VARIANTS, filament_self_index: ['1', '1', '1'], inherits_group: ['', 'Machine base']
  })
  // Process, filament, machine. With two entries the engine crashes while loading the project.
  assert.deepEqual(merged.inherits_group, ['', '', 'Machine base'])
  assert.deepEqual(merged.filament_settings_id, ['My own PLA'])
  assert.deepEqual(merged.filament_extruder_variant, ['Direct Drive Standard', 'Direct Drive High Flow'])
  assert.deepEqual(merged.filament_self_index, ['1', '1'])
})

test('a project that names its materials gets each one\'s values in its own rows', async () => {
  const merged = await completeH3cProject({
    filament_type: ['PLA', 'PLA'], filament_extruder_variant: [...H3C_VARIANTS, ...H3C_VARIANTS], filament_self_index: ['1', '1', '1', '2', '2', '2']
  }, 2)
  assert.deepEqual(merged.nozzle_temperature, ['120', '130', '120', '220', '230', '220'])
})
