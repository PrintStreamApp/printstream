import assert from 'node:assert/strict'
import { createWriteStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { text, type SlicingOutputLine } from '@printstream/shared'
import yazl from 'yazl'
import { slicePlatesSeparately } from './plate-by-plate.js'
import { SliceFailure } from './slice-failure.js'
import type { RuntimeSlicerTarget } from './slicer-targets.js'
import { readZipEntryText } from './zip-io.js'

/** A stand-in engine: exits as told for a plate, else "slices" it by copying the prepared result. */
const FAKE_ENGINE = `
  const [input, output, plate, exits] = process.argv.slice(1)
  const code = JSON.parse(Buffer.from(exits, 'hex').toString())[plate]
  if (code) { console.log('run found error, return ' + (code - 256) + ', exit...'); process.exit(code) }
  require('fs').copyFileSync(require('path').join(require('path').dirname(output), 'sliced-' + plate + '.zip'), output)
`

/** Slice plates 1 to 3 with an engine that exits with `exits[plate]` for the plates it names. */
async function sliceThreePlates(exits: Record<number, number>, assertPlatePrintable: (plate: number) => void = () => {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'printstream-plate-by-plate-'))
  const outputLines: SlicingOutputLine[] = []
  const outputPath = path.join(dir, 'job.gcode.3mf')
  try {
    for (const plate of [1, 2, 3]) await writeSlicedPlate(path.join(dir, `sliced-${plate}.zip`), plate)
    const failedPlates = await slicePlatesSeparately({
      slicerTarget: {
        id: 'fake',
        cliPath: process.execPath,
        cliArgsPrefix: ['-e', FAKE_ENGINE],
        cliArgsTemplate: `{input} {output} {plate} ${Buffer.from(JSON.stringify(exits)).toString('hex')}`
      } as RuntimeSlicerTarget,
      inputPath: path.join(dir, 'input.3mf'),
      outputPath,
      outputFileName: 'job.gcode.3mf',
      outputLines,
      plateIds: [1, 2, 3],
      profileArgs: [],
      metadata: null,
      assertPlatePrintable,
      installedNozzles: null,
      supportedFlags: new Set(),
      manualFilamentMap: null,
      bambuHomeDir: dir,
      bambuConfigDir: dir,
      bambuCacheDir: dir,
      bambuDataDir: dir,
      jobKey: 'plate-by-plate-test',
      jobTempDir: dir,
      maxOutputBytes: 1024 * 1024
    })
    return { failedPlates, statusKeys: outputLines.flatMap((line) => line.messageText?.key ?? []), sliceInfo: await readZipEntryText(outputPath, 'Metadata/slice_info.config') }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('a plate that cannot be sliced is reported and the others still make the result', async () => {
  const result = await sliceThreePlates({ 1: 154 })
  assert.deepEqual(result.failedPlates.map((failure) => [failure.plate, failure.message?.key]), [[1, 'slicer.cli-exit.code-102']])
  assert.deepEqual([...result.sliceInfo.matchAll(/key="index" value="(\d)"/g)].map((match) => match[1]), ['2', '3'])
  // The failure is said before the next plate starts, so it can be cancelled.
  assert.deepEqual(result.statusKeys, [
    'slicing.progress.plate', 'slicing.progress.plate-failed', 'slicing.progress.plate', 'slicing.progress.plate', 'slicing.progress.combining-plates'
  ])
})

test('a plate with a material no nozzle can print is left out as well', async () => {
  const refusal = text('slicer.error.no-nozzle-flow-prints', { number: 2, material: 'TPU' })
  const result = await sliceThreePlates({}, (plate) => {
    if (plate === 2) throw new SliceFailure(refusal, { isPlateFailure: true })
  })
  assert.deepEqual(result.failedPlates.map(({ plate, message }) => ({ plate, message })), [{ plate: 2, message: refusal }])
})

test('the slice fails when no plate can be sliced, and names the first with its reason', async () => {
  await assert.rejects(sliceThreePlates({ 1: 154, 2: 204, 3: 154 }), (error: unknown) => {
    assert.ok(error instanceof SliceFailure)
    assert.deepEqual(error.text, text('slicer.error.every-plate-failed', { plate: 1, reason: text('slicer.cli-exit.code-102') }))
    return true
  })
})

test('a failure every plate would meet ends the slice at once', async () => {
  // Exit 239: the process preset does not fit the printer.
  await assert.rejects(sliceThreePlates({ 2: 239 }), (error: unknown) => error instanceof SliceFailure && !error.isPlateFailure)
})

/** The parts of an engine's one-plate export that combining plates reads. */
async function writeSlicedPlate(filePath: string, plate: number): Promise<void> {
  const plates = [1, 2, 3].map((id) => `<plate><metadata key="plater_id" value="${id}"/></plate>`).join('')
  const entries = {
    'Metadata/slice_info.config': `<config><plate><metadata key="index" value="${plate}"/></plate></config>`,
    'Metadata/model_settings.config': `<config>${plates}</config>`,
    'Metadata/project_settings.config': '{}',
    [`Metadata/plate_${plate}.gcode`]: `plate ${plate}`
  }
  const zip = new yazl.ZipFile()
  for (const [name, content] of Object.entries(entries)) zip.addBuffer(Buffer.from(content), name)
  zip.end()
  await new Promise<void>((resolve, reject) => {
    zip.outputStream.pipe(createWriteStream(filePath)).on('finish', resolve).on('error', reject)
  })
}
