import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  renderText,
  slicingMetadataSchema,
  SLICE_ENGINE_WARNING_MAX_COUNT,
  SLICE_ENGINE_WARNING_MAX_TEXT_LENGTH,
  type SliceEngineWarning
} from '@printstream/shared'
import { executeCli } from './cli-process.js'
import {
  EngineWarningCollector,
  MAX_ENGINE_WARNINGS_JSON_BYTES,
  SLICE_METADATA_JSON_BUDGET_BYTES,
  engineWarningsByteBudget,
  finishEngineWarnings,
  sanitizeEngineText
} from './engine-warnings.js'
import type { RuntimeSlicerTarget } from './slicer-targets.js'

// The channel shapes below follow BambuStudio v02.09.02.65 `src/BambuStudio.cpp`: the pipe frame
// from `cli_callback_mgr_t::notify` (nlohmann writes keys sorted, as the real progress frames in
// `slice-progress.test.ts` show) and the `--debug 2` log lines, with the log prefix copied from a
// real 2.9.2.65 run. No captured slice raised a warning, so the warning lines are built from source.
const LOG_PREFIX = '[2026-12-19 03:55:40.643760] [0x0000793002b9c6c0] [warning] [BambuStudio.cpp:8177 run] '

/** A whole pipe frame carrying a warning. */
function warningFrame(plate: number, warning: string, plateCount = 1): string {
  return `${JSON.stringify({ plate_count: plateCount, plate_index: plate, plate_percent: 50, total_percent: 48, warning })}\n`
}

/** Each warning as the English a reader would see, with its plate. */
function shown(warnings: readonly SliceEngineWarning[]): Array<[number | null, string]> {
  return warnings.map((warning) => [warning.plate, warning.message ? renderText('en-US', warning.message) : warning.text ?? ''])
}

const OVERHANG_WARNING = 'Unsupported overhangs were detected.\nModel "Bracket v2.stl" has 3 overhang region(s) that could not get support. Try adjusting the support settings or re-orienting the object.'
const OVERHANG_SHOWN = 'Support could not reach 3 overhangs on “Bracket v2.stl”, so they may droop. Adjust the support settings or rotate the object.'

test('one warning seen on the pipe, the log and result.json is reported once, in our words', () => {
  const collector = new EngineWarningCollector()
  collector.beginRun(2)
  collector.noteOutput('pipe', warningFrame(2, OVERHANG_WARNING))
  // The log writes the same text over two lines; the second has no log prefix.
  collector.noteOutput('stdout', [
    `${LOG_PREFIX}plate 2: found NON_CRITICAL slicing warnings: Unsupported overhangs were detected.`,
    'Model "Bracket v2.stl" has 3 overhang region(s) that could not get support. Try adjusting the support settings or re-orienting the object.',
    '[2026-12-19 03:55:41.000000] [0x0000793002b9c6c0] [warning] [BambuStudio.cpp:1917 run] next line',
    ''
  ].join('\n'))
  collector.noteResultJson({ sliced_plates: [{ id: 2, warning_message: OVERHANG_WARNING }] })

  const { warnings, omitted } = collector.collect()
  assert.deepEqual(shown(warnings), [[2, OVERHANG_SHOWN]])
  assert.equal(omitted, 0)
})

test('the validation warnings the engine joins into one message become one warning each', () => {
  const collector = new EngineWarningCollector()
  collector.beginRun(1)
  const joined = [
    'Prime Tower is too close to others, and collisions may be caused.',
    'Precise Z height gives the objects different layer heights, which may greatly increase the size of the prime tower.',
    'Precise outer wall will be ignored unless the order of walls is set to inner/outer'
  ].join('\n')
  collector.noteOutput('pipe', warningFrame(1, joined))
  collector.noteOutput('stderr', `${LOG_PREFIX}got warnings: ${joined}\n\n`)

  assert.deepEqual(shown(collector.collect().warnings), [
    [1, 'The prime tower is very close to an object, so the nozzle may hit it. Move them further apart.'],
    [1, '“Precise Z height” gives objects different layer heights, which can make the prime tower much larger. Turn it off if the tower gets too big.'],
    [1, '“Precise wall” has no effect unless “Order of walls” is set to Inner/Outer.']
  ])
})

test('a warning the pipe cut off at 512 bytes is replaced by the whole text from the log', () => {
  const collector = new EngineWarningCollector()
  collector.beginRun(1)
  // The engine formats a frame into a 512 byte buffer: no closing quote, no newline, and the next
  // frame lands on the same line.
  const whole = JSON.stringify({ plate_count: 1, plate_index: 1, plate_percent: 50, total_percent: 48, warning: OVERHANG_WARNING })
  const cut = whole.slice(0, 150)
  collector.noteOutput('pipe', `${cut}{"message":"Generating support","plate_count":1,"plate_index":1,"plate_percent":55,"total_percent":52}\n`)
  collector.noteOutput('stdout', `${LOG_PREFIX}plate 1: found NON_CRITICAL slicing warnings: ${OVERHANG_WARNING}\n`)

  assert.deepEqual(shown(collector.collect().warnings), [[1, OVERHANG_SHOWN]])
})

test('a cut-off warning with no whole copy is still shown, marked as cut', () => {
  const collector = new EngineWarningCollector()
  collector.beginRun(1)
  collector.noteOutput('pipe', '{"plate_count":1,"plate_index":1,"plate_percent":50,"total_percent":48,"warning":"Something new the engine says about \\"Par')

  assert.deepEqual(shown(collector.collect().warnings), [[1, 'Something new the engine says about "Par...']])
})

test('an unrecognised warning is shown exactly as the engine wrote it, never dropped', () => {
  const collector = new EngineWarningCollector()
  collector.beginRun(3)
  collector.noteOutput('pipe', warningFrame(3, 'A future engine warning nobody has mapped yet.'))

  assert.deepEqual(collector.collect().warnings, [{ plate: 3, text: 'A future engine warning nobody has mapped yet.' }])
})

test('a recognised warning carries its English beside the catalog text', () => {
  const collector = new EngineWarningCollector()
  collector.beginRun(1)
  collector.noteOutput('pipe', warningFrame(1, 'Shrinkage compensation does not take effect on color-painted models.'))

  // A stored result outlives a renamed key; the English keeps it readable.
  assert.deepEqual(collector.collect().warnings, [{
    plate: 1,
    text: 'Shrinkage compensation is not applied to objects painted in several colours, so they may print slightly smaller than designed.',
    message: { key: 'slicer.warning.shrinkage-skipped-painted' }
  }])
})

test('the critical log wording loses the engine flag appended to it', () => {
  const collector = new EngineWarningCollector()
  collector.beginRun(1)
  collector.noteOutput('stdout', `${LOG_PREFIX}plate 1: found slicing warnings: Some critical thing happened, no_check=1\n`)

  assert.deepEqual(shown(collector.collect().warnings), [[1, 'Some critical thing happened']])
})

test('a bare line printed after a warning is not read as part of it', () => {
  const collector = new EngineWarningCollector()
  collector.beginRun(1)
  collector.noteOutput('stderr', `${LOG_PREFIX}plate 1: found NON_CRITICAL slicing warnings: A future engine warning.\n`)
  // Real 2.9.2.65 output from a GL library, with no log prefix. It arrives later, on its own.
  collector.noteOutput('stderr', 'error: XDG_RUNTIME_DIR is invalid or not set in the environment.\n')

  assert.deepEqual(shown(collector.collect().warnings), [[1, 'A future engine warning.']])
})

test('a critical warning ends at the engine flag, whatever follows in the same chunk', () => {
  const collector = new EngineWarningCollector()
  collector.beginRun(1)
  collector.noteOutput('stderr', `${LOG_PREFIX}plate 1: found slicing warnings: First line\nsecond line, no_check=0\nunrelated bare line\n`)

  assert.deepEqual(shown(collector.collect().warnings), [[1, 'First line second line']])
})

test('warnings keep their own plate across an all-plate slice and the per-plate fallback runs', () => {
  const collector = new EngineWarningCollector()
  // One run over every plate: the frames name the plate.
  collector.beginRun(null)
  collector.noteOutput('pipe', warningFrame(1, 'It seems object Cube has large overhangs. Please re-orient the object or enable support generation.', 2))
  collector.noteOutput('pipe', warningFrame(2, 'It seems object Arch has floating cantilever. Please re-orient the object or enable support generation.', 2))
  // A later run for plate 4 alone, read from the log only (no pipe): the run's plate is used.
  collector.beginRun(4)
  collector.noteOutput('stdout', `${LOG_PREFIX}got warnings: Support enforcers are used but support is not enabled. Please enable support.\n`)

  assert.deepEqual(shown(collector.collect().warnings), [
    [1, '“Cube” has large overhangs that may droop. Turn on “Enable support” or rotate the object.'],
    [2, '“Arch” has a part that sticks out sideways with nothing under it. Turn on “Enable support” or rotate the object.'],
    [4, 'Support was painted onto a model, but support is off, so none will print. Turn on “Enable support”.']
  ])
})

test('a warning with no plate is dropped when a plate already carries the same one', () => {
  const collector = new EngineWarningCollector()
  collector.beginRun(null)
  collector.noteOutput('stdout', `${LOG_PREFIX}got warnings: Support enforcers are used but support is not enabled. Please enable support.\n`)
  collector.noteOutput('pipe', warningFrame(2, 'Support enforcers are used but support is not enabled. Please enable support.', 3))

  assert.deepEqual(collector.collect().warnings.map((warning) => warning.plate), [2])
})

test('slice_info codes become sentences once each, an unknown one is kept, and recording notes are left out', () => {
  const collector = new EngineWarningCollector()
  // The repeated entry with another level is real 2.9.2.65 output.
  collector.noteSliceInfo(`<?xml version="1.0" encoding="UTF-8"?>
<config>
  <plate>
    <metadata key="index" value="1"/>
    <warning msg="not_support_traditional_timelapse" level="2" error_code ="10018003"  />
    <warning msg="not_support_traditional_timelapse" level="3" error_code ="1000C003"  />
  </plate>
  <plate>
    <metadata key="index" value="2"/>
    <warning msg="not_generate_timelapse" level="1" error_code ="10014002"  />
    <warning msg="smooth_timelapse_without_prime_tower" level="2" error_code ="10018004"  />
    <warning msg="smooth_timelapse_without_prime_tower" level="3" error_code ="1000C004"  />
    <warning msg="some_future_code" level="1" error_code ="1"  />
  </plate>
</config>`)

  assert.deepEqual(shown(collector.collect().warnings), [
    [2, '“Timelapse” is set to Smooth but the prime tower is off, which can cause defects. Turn on the prime tower and slice again.'],
    [2, 'some_future_code']
  ])
})

test('engine text loses work-folder paths and control characters', () => {
  assert.equal(
    sanitizeEngineText('could not read /slicer-work/job-9/tmp/input.materials.3mf\u0007 (see\tlog)', ['/slicer-work/job-9']),
    'could not read tmp/input.materials.3mf (see log)'
  )
  // A path outside the known folders keeps only its file name.
  assert.equal(sanitizeEngineText('failed on "/home/slicer/.cache/model.stl"'), 'failed on "model.stl"')
  assert.equal(sanitizeEngineText('C:\\Users\\me\\model.3mf is odd'), 'model.3mf is odd')
  assert.equal(sanitizeEngineText('file:/srv/slicer/home/conf/x.json'), 'file:x.json')
  // Colour codes, and characters that hide text or turn it around.
  assert.equal(sanitizeEngineText('\u001b[31msafe\u001b[0m \u202Egnp.exe\u200B'), 'safe gnp.exe')
  // Ordinary slashes are not paths.
  assert.equal(sanitizeEngineText('set the order to inner/outer, see https://example.com/help/walls'), 'set the order to inner/outer, see https://example.com/help/walls')
})

test('a warning whose log record arrives in two reads is still reported once, whole', () => {
  const collector = new EngineWarningCollector()
  collector.beginRun(1)
  collector.noteOutput('stdout', '[2026-12-19 06:49:33.298314] [0x00007115151e76c0] [warning] plate 1: found NON_CRITICAL slicing warnings: first line\n')
  collector.noteOutput('stdout', 'second line\nthird line\n')
  collector.noteResultJson({ sliced_plates: [{ id: 1, warning_message: 'first line\nsecond line\nthird line' }] })
  assert.deepEqual(shown(collector.collect().warnings), [[1, 'first line second line third line']])
})

test('a plate number no project can have falls back to the plate being sliced', () => {
  const collector = new EngineWarningCollector()
  collector.beginRun(2)
  collector.noteOutput('stdout', '[2026-12-19 06:49:33.298314] [0x00007115151e76c0] [warning] plate 99999999999999999999: found NON_CRITICAL slicing warnings: odd\n')
  assert.deepEqual(shown(collector.collect().warnings), [[2, 'odd']])
})

test('the list is bounded in count, length and bytes, and what is left out is counted', () => {
  const collector = new EngineWarningCollector()
  collector.beginRun(1)
  for (let index = 0; index < 60; index += 1) {
    collector.noteOutput('pipe', warningFrame(1, `Unknown warning ${index} ${'x'.repeat(400)}`))
  }
  const { warnings, omitted } = collector.collect()

  assert.ok(warnings.length > 0 && warnings.length <= SLICE_ENGINE_WARNING_MAX_COUNT)
  assert.equal(warnings.length + omitted, 60)
  assert.ok(warnings.every((warning) => (warning.text ?? '').length <= SLICE_ENGINE_WARNING_MAX_TEXT_LENGTH))
  // The API reads the slice response with a 16 KiB header limit that the progress lines (8 KiB)
  // share, so the warnings have a byte budget of their own.
  assert.ok(Buffer.byteLength(JSON.stringify(warnings), 'utf8') <= MAX_ENGINE_WARNINGS_JSON_BYTES)
  // What the slicer sends must parse, or the API would discard the estimates travelling with it.
  const parsed = slicingMetadataSchema.parse({ estimatedPrintTimeSeconds: 60, engineWarnings: warnings, engineWarningsOmitted: omitted })
  assert.equal(parsed?.engineWarnings?.length, warnings.length)
})

test('warnings take only what the rest of the metadata leaves of the header', async () => {
  assert.equal(engineWarningsByteBudget(0), MAX_ENGINE_WARNINGS_JSON_BYTES)
  assert.equal(engineWarningsByteBudget(3_000), SLICE_METADATA_JSON_BUDGET_BYTES - 3_000)
  assert.equal(engineWarningsByteBudget(50_000), 0)

  // Estimates that already fill the header: the warnings are counted, not sent, so they can never
  // be what turns a finished slice into a failed transfer.
  const collector = new EngineWarningCollector()
  collector.beginRun(1)
  for (let index = 0; index < 3; index += 1) collector.noteOutput('pipe', warningFrame(1, `Unknown warning ${index}`))
  const fields = await finishEngineWarnings({ collector, workDir: path.join(tmpdir(), 'engine-warnings-missing'), sliceInfoXml: null, otherMetadataJsonBytes: 50_000 })
  assert.deepEqual(fields, { engineWarningsOmitted: 3 })
})

test('a malformed warning list costs the result its warnings, never its estimates', () => {
  const parsed = slicingMetadataSchema.parse({ estimatedPrintTimeSeconds: 60, engineWarnings: [{ plate: 'one', text: 5 }] })
  assert.equal(parsed?.estimatedPrintTimeSeconds, 60)
  assert.equal(parsed?.engineWarnings, undefined)
})

test('garbage on any channel yields no warnings and never throws', () => {
  const collector = new EngineWarningCollector()
  collector.beginRun(1)
  collector.noteOutput('pipe', '{"warning":12}\n{not json "warning"\n')
  collector.noteOutput('stdout', 'x'.repeat(40_000))
  collector.noteResultJson({ sliced_plates: 'nope' })
  collector.noteResultJson(null)
  collector.noteSliceInfo('<plate><warning level="1"/></plate>')

  assert.deepEqual(collector.collect().warnings, [])
})

test('finishing a slice adds result.json and slice_info warnings to the metadata fields', async () => {
  const workDir = await mkdtemp(path.join(tmpdir(), 'engine-warnings-'))
  try {
    await writeFile(path.join(workDir, 'result.json'), JSON.stringify({
      return_code: 0,
      sliced_plates: [{ id: 1, warning_message: '' }, { id: 2, warning_message: `It seems object ${workDir}/Lid.stl has floating regions. Please re-orient the object or enable support generation.` }]
    }))
    await writeFile(path.join(workDir, 'notes.json'), 'not json')
    const collector = new EngineWarningCollector([workDir])

    const fields = await finishEngineWarnings({
      collector,
      workDir,
      sliceInfoXml: '<config><plate><metadata key="index" value="2"/><warning msg="smooth_timelapse_without_prime_tower" level="2" error_code ="10018004"  /></plate></config>'
    })

    assert.deepEqual(shown(fields.engineWarnings ?? []), [
      [2, '“Lid.stl” has parts that start in mid-air, which will not print cleanly. Turn on “Enable support” or rotate the object.'],
      [2, '“Timelapse” is set to Smooth but the prime tower is off, which can cause defects. Turn on the prime tower and slice again.']
    ])
    assert.equal(fields.engineWarningsOmitted, undefined)
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
})

test('a slice with no warnings adds nothing to its metadata', async () => {
  const workDir = await mkdtemp(path.join(tmpdir(), 'engine-warnings-'))
  try {
    const collector = new EngineWarningCollector([workDir])
    collector.beginRun(1)
    collector.noteOutput('pipe', '{"message":"Slicing begins","plate_count":1,"plate_index":1,"plate_percent":4,"total_percent":6}\n')
    collector.noteOutput('stderr', `${LOG_PREFIX}cli mode, Current BambuStudio Version 02.09.02.65\n`)
    assert.deepEqual(await finishEngineWarnings({ collector, workDir, sliceInfoXml: null }), {})
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
})

test('a real CLI process run feeds its console output to the collector, and still succeeds', async () => {
  const jobTempDir = await mkdtemp(path.join(tmpdir(), 'engine-warnings-cli-'))
  // A stand-in engine that logs one warning over two lines on stderr, in chunks that split a line.
  const script = `
    process.stderr.write(${JSON.stringify(`${LOG_PREFIX}plate 1: found NON_CRITICAL slicing warn`)});
    setTimeout(() => {
      process.stderr.write(${JSON.stringify('ings: Unsupported overhangs were detected.\nModel "Clip" has 2 overhang region(s) that could not get support. Try adjusting the support settings or re-orienting the object.\n')});
      process.stdout.write('done\\n');
    }, 20);
  `
  const collector = new EngineWarningCollector([jobTempDir])
  collector.beginRun(1)
  try {
    await executeCli({
      slicerTarget: { id: 'fake', cliPath: process.execPath, cliArgsPrefix: ['-e', script] } as RuntimeSlicerTarget,
      args: [],
      outputPath: path.join(jobTempDir, 'output.gcode'),
      outputLines: [],
      supportedFlags: new Set(),
      bambuHomeDir: jobTempDir,
      bambuConfigDir: jobTempDir,
      bambuCacheDir: jobTempDir,
      bambuDataDir: jobTempDir,
      jobKey: 'engine-warnings-test',
      jobTempDir,
      maxOutputBytes: 1024 * 1024,
      onOutput: (channel, chunk) => collector.noteOutput(channel, chunk)
    })
  } finally {
    await rm(jobTempDir, { recursive: true, force: true })
  }

  assert.deepEqual(shown(collector.collect().warnings), [
    [1, 'Support could not reach 2 overhangs on “Clip”, so they may droop. Adjust the support settings or rotate the object.']
  ])
})
