import assert from 'node:assert/strict'
import test from 'node:test'
import type { ClientThreeMfProject } from './clientThreeMfProject'
import { readInMemoryPlateGcode, type InMemoryGcodePreviewSource } from './inMemoryGcodePreview'

function source(gcodeFile: string | null, bytes: Uint8Array | null): InMemoryGcodePreviewSource {
  return {
    fileName: 'slice.gcode.3mf',
    project: {
      index: { plates: [{ index: 2, gcodeFile }] },
      archive: { entryBytes: () => bytes }
    } as unknown as ClientThreeMfProject
  }
}

test('reads the selected plate from a browser-held sliced archive', () => {
  const entry = new TextEncoder().encode('G1 X10')
  const read = readInMemoryPlateGcode(source('Metadata/plate_2.gcode', entry), 2)
  assert.equal(new TextDecoder().decode(read), 'G1 X10')
  assert.notEqual(read.buffer, entry.buffer, 'the archive keeps its own bytes when a worker takes these')
})

test('rejects an output without previewable G-code for the selected plate', () => {
  assert.throws(() => readInMemoryPlateGcode(source(null, null), 2), /does not include previewable G-code/)
})
