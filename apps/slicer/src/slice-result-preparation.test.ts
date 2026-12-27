import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import yazl from 'yazl'
import { createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { readZipEntryText } from './zip-io.js'
import { prepareSlicedResult, SliceOutputLimitError } from './slice-result-preparation.js'

test('completed plain G-code is measured after output normalization', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'printstream-slice-result-'))
  t.after(async () => { await rm(directory, { recursive: true, force: true }) })
  const outputPath = path.join(directory, 'requested.gcode')
  const producedPath = path.join(directory, 'engine.gcode')
  const content = '; printable output\nG1 X10\n'
  await writeFile(producedPath, content)

  const result = await prepareSlicedResult({
    outputPath,
    outputDir: directory,
    outputFileName: 'requested.gcode',
    originalInputPath: path.join(directory, 'input.3mf'),
    retractionCalibration: false,
    metadata: null,
    printerModel: null,
    maxOutputBytes: Buffer.byteLength(content)
  })

  assert.equal(result.size, Buffer.byteLength(content))
  assert.equal(result.metadata, undefined)
})

test('final G-code size is enforced after output normalization', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'printstream-slice-result-limit-'))
  t.after(async () => { await rm(directory, { recursive: true, force: true }) })
  await writeFile(path.join(directory, 'engine.gcode'), 'G1 X10\n')

  await assert.rejects(
    prepareSlicedResult({
      outputPath: path.join(directory, 'requested.gcode'),
      outputDir: directory,
      outputFileName: 'requested.gcode',
      originalInputPath: path.join(directory, 'input.3mf'),
      retractionCalibration: false,
      metadata: null,
      printerModel: null,
      maxOutputBytes: 1
    }),
    SliceOutputLimitError
  )
})

/** Package a one-plate result the way the engine does, with the given printer ID line. */
async function packagedResult(directory: string, idLine: string, printerModel: string): Promise<string> {
  const filePath = path.join(directory, 'plate.gcode.3mf')
  const zip = new yazl.ZipFile()
  zip.addBuffer(Buffer.from(`<config>\n  <plate>\n    <metadata key="index" value="1"/>\n${idLine}  </plate>\n</config>`), 'Metadata/slice_info.config')
  zip.addBuffer(Buffer.from(JSON.stringify({ printer_model: printerModel })), 'Metadata/project_settings.config')
  zip.addBuffer(Buffer.from('G1 X10\n'), 'Metadata/plate_1.gcode')
  zip.end()
  await pipeline(zip.outputStream, createWriteStream(filePath))
  return filePath
}

test('a prepared project gets the printer ID the engine left out, and keeps one it wrote', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'printstream-slice-printer-id-'))
  t.after(async () => { await rm(directory, { recursive: true, force: true }) })
  const printerIds = async (idLine: string, projectModel: string, printerModel: string | null) => {
    const outputPath = await packagedResult(directory, idLine, projectModel)
    await prepareSlicedResult({
      outputPath, outputDir: directory, outputFileName: 'plate.gcode.3mf', originalInputPath: outputPath,
      retractionCalibration: false, metadata: null, printerModel, maxOutputBytes: 1_000_000
    })
    assert.equal(await readZipEntryText(outputPath, 'Metadata/plate_1.gcode'), 'G1 X10\n')
    const xml = await readZipEntryText(outputPath, 'Metadata/slice_info.config')
    return [...xml.matchAll(/key="printer_model_id" value="([^"]*)"/g)].map((match) => match[1])
  }
  const empty = '    <metadata key="printer_model_id" value=""/>\n'
  assert.deepEqual(await printerIds(empty, 'Bambu Lab P1S', null), ['C12'])
  assert.deepEqual(await printerIds(empty, 'Bambu Lab H2D Pro', null), ['O1E'])
  assert.deepEqual(await printerIds('', 'Bambu Lab X1 Carbon', null), ['BL-P001'], 'the line was missing altogether')
  assert.deepEqual(await printerIds(empty, 'My printer', 'A1mini'), ['N1'], 'falls back to the model sliced for')
  assert.deepEqual(await printerIds(empty, 'My printer', null), [''], 'an unknown printer is left alone')
  assert.deepEqual(await printerIds('    <metadata key="printer_model_id" value="N7"/>\n', 'Bambu Lab P1S', 'P1S'), ['N7'])
})
