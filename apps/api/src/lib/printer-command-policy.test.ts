process.env.NODE_ENV = 'test'

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { printerCommandSchema, renderText } from '@printstream/shared'

const { HttpError } = await import('./http-error.js')
const { validateCalibrationCommand } = await import('./printer-command-policy.js')

/** Parses a calibrate command with the given calibrations requested. */
function calibrate(flags: Record<string, boolean>) {
  const command = printerCommandSchema.parse({ type: 'calibrate', ...flags })
  assert.equal(command.type, 'calibrate')
  return command as Extract<typeof command, { type: 'calibrate' }>
}

/** Runs the check and returns the HttpError it throws. */
function refusal(model: string, flags: Record<string, boolean>) {
  try {
    validateCalibrationCommand(model, calibrate(flags))
  } catch (error) {
    assert.ok(error instanceof HttpError)
    return error
  }
  assert.fail('expected the calibrate command to be refused')
}

test('supported calibrations pass', () => {
  assert.doesNotThrow(() => validateCalibrationCommand('X1C', calibrate({ xcam: true, bedLeveling: true })))
})

test('one unsupported calibration is named in the singular', () => {
  const error = refusal('X1C', { bedLeveling: true, nozzleOffset: true })
  assert.equal(error.statusCode, 400)
  assert.deepEqual(error.text, {
    key: 'error.printer-commands.calibrations-not-supported',
    params: { count: 1, names: [{ key: 'printer.dialogs.calibrate-nozzle-offset' }], model: 'X1C' }
  })
  assert.equal(error.message, 'Nozzle offset calibration is not supported on X1C.')
})

test('several unsupported calibrations are passed as a list of catalog names, in dialog order', () => {
  const error = refusal('X1C', { nozzleClumping: true, nozzleOffset: true, highTempHeatbed: true })
  assert.equal(error.text?.key, 'error.printer-commands.calibrations-not-supported')
  assert.equal(error.text?.params?.count, 3)
  assert.deepEqual(error.text?.params?.names, [
    { key: 'printer.dialogs.calibrate-nozzle-offset' },
    { key: 'printer.dialogs.calibrate-high-temp-bed' },
    { key: 'printer.dialogs.calibrate-nozzle-clumping' }
  ])
  // The list join is the shared formatter's; only the plural form is asserted here.
  assert.match(renderText('en-US', error.text!), /^Nozzle offset calibration.+Nozzle clumping detection are not supported on X1C\.$/)
})

const { validatePrinterControlCommand } = await import('./printer-command-policy.js')
type ControlStatus = Parameters<typeof validatePrinterControlCommand>[1]

test('the door slow-down mode is refused unless the printer reports it', () => {
  const status = (slowDownSupported: boolean | undefined) => ({
    online: true,
    printOptions: { openDoorDetection: { supported: true, current: 'pause', slowDownSupported } }
  }) as unknown as ControlStatus
  const slow = printerCommandSchema.parse({ type: 'setOpenDoorDetection', mode: 'slow' })
  const pause = printerCommandSchema.parse({ type: 'setOpenDoorDetection', mode: 'pause' })

  assert.throws(() => validatePrinterControlCommand('H2D', status(undefined), slow), HttpError)
  assert.throws(() => validatePrinterControlCommand('H2D', status(false), slow), HttpError)
  assert.doesNotThrow(() => validatePrinterControlCommand('H3C', status(true), slow))
  assert.doesNotThrow(() => validatePrinterControlCommand('H2D', status(undefined), pause))
})

test('drying is refused on a rack AMS that has nothing to dry it, and held to the dryer\'s band', () => {
  const status = (unit: Record<string, unknown>) => ({
    online: true,
    ams: [{ unitId: 33, type: 'ams-3p', slots: [], ...unit }]
  }) as unknown as ControlStatus
  const start = (temperature: number) => printerCommandSchema.parse({
    type: 'startAmsDrying', amsId: 33, filamentType: 'PLA', temperature, durationHours: 12
  })
  const withModule = { supportDrying: true, dryingSlots: [1, 3], dryingModule: { powerConnected: true, targetTemperature: null } }

  assert.throws(() => validatePrinterControlCommand('P3C', status({ supportDrying: false }), start(55)), HttpError)
  assert.doesNotThrow(() => validatePrinterControlCommand('P3C', status(withModule), start(55)))
  // The module's band stops at 75 C.
  assert.throws(() => validatePrinterControlCommand('P3C', status(withModule), start(80)), HttpError)
})

/** Runs the control check and returns the catalog key it refuses with, or null when it passes. */
function controlRefusal(model: string, status: unknown, command: unknown): string | null {
  try {
    validatePrinterControlCommand(model, status as ControlStatus, printerCommandSchema.parse(command))
    return null
  } catch (error) {
    assert.ok(error instanceof HttpError)
    return error.text?.key ?? error.message
  }
}

test('a backup spool that is the main one, or already in its chain, is refused', () => {
  const slot = (slotId: number) => ({ amsId: 32, slotId })
  const status = {
    online: true,
    amsSettings: { canChooseBackups: true, autoRefill: true, backupGroups: [{ slots: [slot(0), slot(1)] }] }
  }
  const add = (main: number, backup: number) => controlRefusal('H3C', status, { type: 'addAmsBackup', main: slot(main), backup: slot(backup) })

  // The protocol writes "behind itself" for leaving a chain, so either pair would unlink a spool.
  assert.equal(add(0, 0), 'error.printer-commands.already-backup')
  assert.equal(add(0, 1), 'error.printer-commands.already-backup')
  assert.equal(add(1, 0), 'error.printer-commands.already-backup')
  assert.equal(add(0, 2), null, 'a spool outside the chain may join it')
  assert.equal(add(2, 3), null, 'two spools with no chain may start one')
})

test('a spool only moves within its own chain, and only a chain that is still there is reset', () => {
  const slot = (slotId: number) => ({ amsId: 32, slotId })
  const status = {
    online: true,
    amsSettings: { canChooseBackups: true, autoRefill: true, backupGroups: [{ id: 'g1', slots: [slot(0), slot(1)] }, { slots: [slot(2), slot(3)] }] }
  }
  const move = (spool: number, member: number) => controlRefusal('H3C', status, { type: 'moveAmsBackup', spool: slot(spool), member: slot(member), asFirst: true })
  assert.equal(move(1, 0), null)
  assert.equal(move(1, 1), 'error.printer-commands.backup-groups-changed', 'a spool behind itself would leave its chain')
  assert.equal(move(1, 2), 'error.printer-commands.backup-groups-changed', 'it would join the other chain')

  const reset = (groupId: string) => controlRefusal('H3C', status, { type: 'resetAmsBackups', groupId })
  assert.equal(reset('g1'), null)
  assert.equal(reset('g2'), 'error.printer-commands.backup-groups-changed')
})

test('moving a hotend is refused unless the printer reports every state it relies on', () => {
  const hotend = (address: number, over: Record<string, unknown> = {}) => ({
    nozzleId: address, onRack: true, address, present: true, presenceReported: true, toolConnected: true, health: 'normal', ...over
  })
  const status = (rack: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({
    online: true, stage: 'idle', filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] },
    nozzleRack: { layout: 'direct', status: 'idle', readingCount: 0, job: 0, nozzles: [hotend(0, { onRack: false }), hotend(1)], ...rack },
    ...over
  })
  const pick = { type: 'moveNozzleRackHotend', action: 'pick', address: 1 }

  assert.equal(controlRefusal('H3C', status(), pick), null)
  // A mounted hotend's holder connection bit is clear, and it can still be put back.
  const mountedUnplugged = status({ nozzles: [hotend(0, { onRack: false, toolConnected: false }), hotend(1)] })
  assert.equal(controlRefusal('H3C', mountedUnplugged, { type: 'moveNozzleRackHotend', action: 'place', address: 0 }), null)

  // No status, an unknown rack state, a missing reading count and an unreported hotend all refuse.
  assert.notEqual(controlRefusal('H3C', undefined, pick), null)
  assert.notEqual(controlRefusal('H3C', status({ status: 'unknown' }), pick), null)
  assert.notEqual(controlRefusal('H3C', status({ readingCount: undefined }), pick), null)
  // A rack job that is running, or was never reported, and a stage we cannot name as idle.
  assert.notEqual(controlRefusal('H3C', status({ job: 1 }), pick), null)
  assert.notEqual(controlRefusal('H3C', status({ job: undefined }), pick), null)
  assert.notEqual(controlRefusal('H3C', status({}, { stage: 'unknown' }), pick), null)
  assert.notEqual(controlRefusal('H3C', status({ nozzles: [hotend(1, { health: undefined })] }), pick), null)
  assert.notEqual(controlRefusal('H3C', status({ nozzles: [hotend(1, { toolConnected: undefined })] }), pick), null)
  assert.notEqual(controlRefusal('H3C', status({ layout: 'ab' }), pick), null, 'the H2C has no such command')
  assert.notEqual(controlRefusal('H3C', status({}, { stage: 'printing' }), pick), null)
  // The position to put a hotend back is its own, whatever the request says.
  assert.notEqual(controlRefusal('H3C', status(), { type: 'moveNozzleRackHotend', action: 'place', address: 1 }), null)
})

test('stopping a spool change and setting a spool weight are checked before sending', () => {
  const idle = { online: true, stage: 'idle', filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] }, ams: [], externalSpools: [] }
  assert.equal(controlRefusal('H3C', idle, { type: 'stopAmsFilamentChange' }), 'printer.action-blocked.no-filament-change-running')
  // A P1S has not said it can stop a change, and BambuStudio's config does not say so for it.
  const loading = { ...idle, filamentChange: { currentStepIndex: 0, currentStepLabel: 'Heating', steps: [] } }
  assert.equal(controlRefusal('P1S', loading, { type: 'stopAmsFilamentChange' }), 'printer.action-blocked.stop-filament-change-unsupported')
  assert.equal(controlRefusal('P1S', { ...loading, filamentChangeAbortSupported: true }, { type: 'stopAmsFilamentChange' }), null)
  assert.equal(controlRefusal('X1C', loading, { type: 'stopAmsFilamentChange' }), null)
  // A hotend change the rack reports can be stopped; an unrecognised stage refuses.
  const picking = { ...idle, nozzleRack: { layout: 'direct', status: 'pickHotend', job: 1, nozzles: [] } }
  assert.equal(controlRefusal('H3C', picking, { type: 'stopAmsFilamentChange' }), null)
  assert.equal(controlRefusal('H3C', { ...loading, stage: 'unknown' }, { type: 'stopAmsFilamentChange' }), 'printer.action-blocked.stop-filament-change-not-while-printing')
  // No weight for a slot with no filament.
  const emptySlot = { ...idle, ams: [{ unitId: 32, slots: [{ slot: 0, filamentType: null, trayUuid: null }] }] }
  assert.equal(
    controlRefusal('H3C', emptySlot, { type: 'setFilamentWeight', amsId: 32, slotId: 0, totalGrams: 1000, remainGrams: 500 }),
    'printer.action-blocked.filament-type-unknown-set-slot-filament'
  )
  assert.equal(controlRefusal('H3C', undefined, { type: 'stopAmsFilamentChange' }), 'printer.action-blocked.stop-filament-change-needs-connection')
  assert.equal(
    controlRefusal('X1C', idle, { type: 'setFilamentWeight', amsId: 0, slotId: 0, totalGrams: 1000, remainGrams: 500 }),
    'printer.action-blocked.filament-weight-unsupported'
  )
})

test('an external spool holder is written to only where the printer has it', () => {
  const set = (amsId: number) => ({ type: 'setExternalSpool', amsId, trayInfoIdx: 'GFA00', trayColor: 'FFFFFFFF', trayType: 'PLA', nozzleTempMin: 190, nozzleTempMax: 230 })
  const x1c = { online: true, nozzleRack: null, ams: [], externalSpools: [{ amsId: 255 }] }
  const refused = 'printer.action-blocked.selected-external-spool-unavailable'
  for (const command of [set, (amsId: number) => ({ type: 'resetExternalSpool', amsId })]) {
    assert.equal(controlRefusal('X1C', x1c, command(250)), refused)
    assert.equal(controlRefusal('X1C', undefined, command(250)), refused)
    // Both classic ids stay accepted, as they always were.
    assert.equal(controlRefusal('X1C', x1c, command(254)), null)
    assert.equal(controlRefusal('X1C', x1c, command(255)), null)
    assert.equal(controlRefusal('X1C', undefined, command(254)), null)

    const h3c = { ...x1c, nozzleRack: { layout: 'direct' }, externalSpools: [{ amsId: 255 }, { amsId: 250 }] }
    assert.equal(controlRefusal('H3C', h3c, command(250)), null)
    assert.equal(controlRefusal('H3C', h3c, command(254)), refused)
    assert.equal(controlRefusal('H3C', h3c, command(249)), refused)
  }
})

test('a rack movement of the other layout is refused by name', () => {
  const status = (layout: string) => ({
    online: true, stage: 'idle', filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] },
    nozzleRack: { layout, status: 'idle', readingCount: 0, job: 0, nozzles: [] }
  })
  const control = (layout: string, action: string) => controlRefusal('H3C', status(layout), { type: 'controlNozzleRack', action })
  assert.equal(control('direct', 'raise'), null)
  assert.equal(control('direct', 'raiseA'), 'printer.action-blocked.rack-movement-other-layout')
  assert.equal(control('ab', 'raiseA'), null)
  assert.equal(control('ab', 'lower'), 'printer.action-blocked.rack-movement-other-layout')
})
