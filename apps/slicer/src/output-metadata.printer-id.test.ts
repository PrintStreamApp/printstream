import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fillMissingPrinterModelId } from './output-metadata.js'

const sliceInfo = '<config><plate><metadata key="printer_model_id" value=""/></plate></config>'

test('another maker\'s printer does not get a Bambu ID because its name looks like one', () => {
  assert.match(fillMissingPrinterModelId(sliceInfo, { printer_model: 'Bambu Lab X1' }, null), /value="BL-P002"/)
  assert.equal(fillMissingPrinterModelId(sliceInfo, { printer_model: 'Artillery Sidewinder X1' }, null), sliceInfo)
})
