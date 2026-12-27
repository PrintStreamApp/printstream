import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  getAmsLoadFilamentAvailability as getAmsLoadFilamentAvailabilityText,
  getAmsRescanAvailability as getAmsRescanAvailabilityText,
  getAmsUnloadFilamentAvailability as getAmsUnloadFilamentAvailabilityText,
  getCheckAssistantAvailability as getCheckAssistantAvailabilityText,
  getConfirmAmsFilamentExtrudedAvailability as getConfirmAmsFilamentExtrudedAvailabilityText,
  getExternalSpoolLoadAvailability as getExternalSpoolLoadAvailabilityText,
  getExternalSpoolUnloadAvailability as getExternalSpoolUnloadAvailabilityText,
  getIgnoreHmsErrorAvailability as getIgnoreHmsErrorAvailabilityText,
  getJumpToLiveViewAvailability as getJumpToLiveViewAvailabilityText,
  getLoadFilamentAvailability as getLoadFilamentAvailabilityText,
  getNozzleRackControlAvailability as getNozzleRackControlAvailabilityText,
  getPauseAvailability as getPauseAvailabilityText,
  getPausedPrinterActions,
  getPrinterRecoveryActions,
  getRetryAmsFilamentChangeAvailability as getRetryAmsFilamentChangeAvailabilityText,
  isPausedFilamentRunoutWarning,
  canUseExtruderControl,
  canUseMotionControl,
  canUsePrintSpeedControl,
  getPrinterCalibrationCapabilities,
  shouldUnloadBeforeHighTempBedLeveling,
  getPrinterChamberTemperatureMax,
  getPrinterDisplayCapabilities,
  getPrinterControlCapabilities,
  getPrinterPrintStartOptions,
  getPrinterPrintOptionCapabilities,
  getResumeAvailability as getResumeAvailabilityText,
  getStopAvailability as getStopAvailabilityText,
  printerConnectionValidationInputSchema,
  printerInputSchema,
  printerMutationInputSchema,
  printerPrintOptionsSchema,
  printerSchema,
  supportsPrinterChamberTemperatureDisplay,
  supportsPrinterAirductMode,
  supportsPrinterCamera,
  supportsPrinterDoorSensor,
  supportsPrinterSecondaryChamberLight,
  supportsStoreSentFilesOnExternalStorage,
  usesCoreXyMotionSystem,
  postUploadStartDelayMs,
  classifyLibraryFileKind
} from './printer.js'
import { renderText } from './messages/catalogs.js'
import type { PrinterActionAvailability } from './printer-actions.js'

/** Renders an availability check's reason in English, so the assertions read as the user does. */
function inEnglish<Args extends unknown[]>(check: (...args: Args) => PrinterActionAvailability) {
  return (...args: Args) => {
    const result = check(...args)
    return { allowed: result.allowed, reason: result.reason ? renderText('en-US', result.reason) : null }
  }
}
const getAmsLoadFilamentAvailability = inEnglish(getAmsLoadFilamentAvailabilityText)
const getAmsRescanAvailability = inEnglish(getAmsRescanAvailabilityText)
const getAmsUnloadFilamentAvailability = inEnglish(getAmsUnloadFilamentAvailabilityText)
const getCheckAssistantAvailability = inEnglish(getCheckAssistantAvailabilityText)
const getConfirmAmsFilamentExtrudedAvailability = inEnglish(getConfirmAmsFilamentExtrudedAvailabilityText)
const getExternalSpoolLoadAvailability = inEnglish(getExternalSpoolLoadAvailabilityText)
const getExternalSpoolUnloadAvailability = inEnglish(getExternalSpoolUnloadAvailabilityText)
const getIgnoreHmsErrorAvailability = inEnglish(getIgnoreHmsErrorAvailabilityText)
const getJumpToLiveViewAvailability = inEnglish(getJumpToLiveViewAvailabilityText)
const getLoadFilamentAvailability = inEnglish(getLoadFilamentAvailabilityText)
const getNozzleRackControlAvailability = inEnglish(getNozzleRackControlAvailabilityText)
const getPauseAvailability = inEnglish(getPauseAvailabilityText)
const getRetryAmsFilamentChangeAvailability = inEnglish(getRetryAmsFilamentChangeAvailabilityText)
const getResumeAvailability = inEnglish(getResumeAvailabilityText)
const getStopAvailability = inEnglish(getStopAvailabilityText)


test('printer support helpers expose model-specific capabilities', () => {
  assert.deepEqual(getPrinterDisplayCapabilities('P1S'), {
    camera: true,
    chamberTemperature: false,
    doorState: false,
    airductMode: false
  })
  assert.deepEqual(getPrinterDisplayCapabilities('H2D'), {
    camera: true,
    chamberTemperature: true,
    doorState: true,
    airductMode: true
  })
  assert.equal(supportsPrinterCamera('X1'), true)
  assert.equal(getPrinterChamberTemperatureMax('X1E'), 60)
  assert.equal(getPrinterChamberTemperatureMax('H2S'), 65)
  assert.equal(supportsPrinterCamera('P2S'), true)
  assert.equal(supportsPrinterDoorSensor('P1S'), false)
  assert.equal(supportsPrinterChamberTemperatureDisplay('P1S'), false)
  assert.equal(supportsPrinterChamberTemperatureDisplay('X1C'), true)
  assert.equal(supportsPrinterDoorSensor('X1'), true)
  assert.equal(supportsPrinterDoorSensor('H2S'), true)
  assert.equal(supportsPrinterAirductMode('P2S'), true)
  assert.equal(supportsPrinterAirductMode('A1'), false)
  assert.equal(supportsPrinterCamera('A2L'), true)
  assert.equal(supportsPrinterDoorSensor('A2L'), false)
  assert.equal(supportsPrinterChamberTemperatureDisplay('A2L'), false)
  assert.equal(supportsPrinterAirductMode('A2L'), false)
  assert.equal(usesCoreXyMotionSystem('A2L'), false)
  assert.equal(supportsPrinterSecondaryChamberLight('H2D'), true)
  assert.equal(supportsPrinterSecondaryChamberLight('X1C'), false)
  assert.equal(usesCoreXyMotionSystem('X1'), true)
  assert.equal(usesCoreXyMotionSystem('P1S'), true)
  assert.equal(usesCoreXyMotionSystem('A1mini'), false)
})

test('printer print-option parsing fills fields absent from an older status payload', () => {
  const parsed = printerPrintOptionsSchema.parse({
    aiMonitoring: { supported: false, enabled: null, sensitivity: null },
    spaghettiDetection: { supported: false, enabled: null, sensitivity: null },
    purgeChutePileupDetection: { supported: false, enabled: null, sensitivity: null },
    nozzleClumpingDetection: { supported: false, enabled: null, sensitivity: null },
    airPrintingDetection: { supported: false, enabled: null, sensitivity: null },
    firstLayerInspection: { supported: false, enabled: null },
    autoRecovery: { supported: false, enabled: null },
    promptSound: { supported: false, enabled: null },
    filamentTangleDetection: { supported: false, enabled: null }
  })

  assert.deepEqual(parsed.cameraResolution, { supported: false, current: null, available: [] })
  assert.deepEqual(parsed.foreignObjectDetection, { supported: false, enabled: null })
})

test('printer capability helpers reflect model-specific feature sets', () => {
  assert.deepEqual(getPrinterCalibrationCapabilities('P2S'), {
    xcam: false,
    bedLeveling: true,
    vibration: true,
    motorNoise: true,
    nozzleOffset: false,
    highTempHeatbed: true,
    nozzleClumping: true
  })
  assert.deepEqual(getPrinterCalibrationCapabilities('H2DPRO'), {
    xcam: false,
    bedLeveling: true,
    vibration: true,
    motorNoise: true,
    nozzleOffset: true,
    highTempHeatbed: true,
    nozzleClumping: false
  })
  // BambuStudio's N6.json: the X2D has no Micro Lidar, and aligns two nozzles.
  assert.deepEqual(getPrinterCalibrationCapabilities('X2D'), {
    xcam: false,
    bedLeveling: true,
    vibration: true,
    motorNoise: true,
    nozzleOffset: true,
    highTempHeatbed: true,
    nozzleClumping: false
  })
  assert.equal(getPrinterCalibrationCapabilities('A2L').highTempHeatbed, true)
  assert.equal(getPrinterCalibrationCapabilities('X1C').xcam, true)
  // BambuStudio's `support_high_tempbed_calibration_unload_tips`: set for the H2 family and P2S only.
  assert.equal(shouldUnloadBeforeHighTempBedLeveling('H2D'), true)
  assert.equal(shouldUnloadBeforeHighTempBedLeveling('X2D'), false)
  assert.equal(getPrinterControlCapabilities('H2S').chamberTemperature, true)
  assert.equal(getPrinterControlCapabilities('A1mini').dualNozzles, false)
  assert.equal(getPrinterPrintOptionCapabilities('A1').flowCalibration, true)
  assert.equal(getPrinterPrintOptionCapabilities('A1').flowCalibrationAuto, false)
  assert.equal(getPrinterPrintOptionCapabilities('H2S').bedLevelAuto, true)
  assert.equal(getPrinterPrintOptionCapabilities('H2S').flowCalibrationAuto, true)
  assert.equal(getPrinterPrintOptionCapabilities('X2D').firstLayerInspection, false)
  assert.equal(getPrinterPrintOptionCapabilities('H2S').filamentDynamicsCalibration, false)
  assert.equal(getPrinterPrintOptionCapabilities('H2DPRO').filamentDynamicsCalibration, false)
  assert.equal(getPrinterPrintOptionCapabilities('H2DPRO').nozzleOffsetCalibration, true)
  assert.equal(getPrinterPrintOptionCapabilities('X1C').firstLayerInspection, true)
  assert.equal(getPrinterPrintOptionCapabilities('P1P').timelapse, true)
  assert.equal(supportsStoreSentFilesOnExternalStorage('X1C'), true)
  assert.equal(supportsStoreSentFilesOnExternalStorage('P1S'), false)
  assert.equal(supportsStoreSentFilesOnExternalStorage('X1E'), false)
  assert.deepEqual(getPrinterPrintStartOptions('X1C', {
    printOptions: {
      aiMonitoring: { supported: false, enabled: null, sensitivity: null },
      spaghettiDetection: { supported: false, enabled: null, sensitivity: null },
      purgeChutePileupDetection: { supported: false, enabled: null, sensitivity: null },
      nozzleClumpingDetection: { supported: false, enabled: null, sensitivity: null },
      airPrintingDetection: { supported: false, enabled: null, sensitivity: null },
      firstLayerInspection: { supported: true, enabled: false },
      autoRecovery: { supported: false, enabled: null },
      promptSound: { supported: false, enabled: null },
      filamentTangleDetection: { supported: false, enabled: null }
    }
  }).firstLayerInspection, {
    supported: true,
    current: false
  })
  assert.deepEqual(getPrinterPrintStartOptions('X1C', {
    printOptions: {
      aiMonitoring: { supported: false, enabled: null, sensitivity: null },
      spaghettiDetection: { supported: false, enabled: null, sensitivity: null },
      purgeChutePileupDetection: { supported: false, enabled: null, sensitivity: null },
      nozzleClumpingDetection: { supported: false, enabled: null, sensitivity: null },
      airPrintingDetection: { supported: false, enabled: null, sensitivity: null },
      firstLayerInspection: { supported: true, enabled: false },
      autoRecovery: { supported: false, enabled: null },
      promptSound: { supported: false, enabled: null },
      filamentTangleDetection: { supported: false, enabled: null }
    },
    // Simulates a cached status from before the two newest fields existed.
    printStartOptions: {
      bedLevel: { supported: true, autoSupported: false, current: 'on' },
      vibrationCompensation: { supported: true, current: true },
      flowCalibration: { supported: true, autoSupported: false, current: 'off' },
      firstLayerInspection: { supported: true, current: false },
      timelapse: { supported: true, current: true },
      filamentDynamicsCalibration: { supported: false, current: null },
      nozzleOffsetCalibration: { supported: false, current: null }
    }
  }), {
    bedLevel: { supported: true, autoSupported: false, current: 'on' },
    vibrationCompensation: { supported: false, current: null },
    flowCalibration: { supported: true, autoSupported: false, current: 'off' },
    firstLayerInspection: { supported: true, current: false },
    timelapse: { supported: true, current: true },
    internalTimelapseStorage: { supported: false, current: null },
    externalFilamentChangeAssist: { supported: false, current: null },
    filamentDynamicsCalibration: { supported: false, current: null },
    nozzleOffsetCalibration: { supported: false, current: null }
  })
  assert.equal(getPrinterPrintOptionCapabilities('X2D', {
    printOptions: {
      aiMonitoring: { supported: false, enabled: null, sensitivity: null },
      spaghettiDetection: { supported: false, enabled: null, sensitivity: null },
      purgeChutePileupDetection: { supported: false, enabled: null, sensitivity: null },
      nozzleClumpingDetection: { supported: false, enabled: null, sensitivity: null },
      airPrintingDetection: { supported: false, enabled: null, sensitivity: null },
      firstLayerInspection: { supported: true, enabled: true },
      autoRecovery: { supported: false, enabled: null },
      promptSound: { supported: false, enabled: null },
      filamentTangleDetection: { supported: false, enabled: null }
    }
  }).firstLayerInspection, true)
})

test('runtime control helpers gate actions based on printer state', () => {
  assert.equal(canUsePrintSpeedControl({ online: true, stage: 'printing' }), true)
  assert.equal(canUsePrintSpeedControl({ online: true, stage: 'idle' }), false)
  assert.equal(canUseMotionControl({ online: true, stage: 'finished' }), true)
  assert.equal(canUseMotionControl({ online: true, stage: 'printing' }), false)
  assert.equal(
    canUseExtruderControl({
      online: true,
      stage: 'idle',
      nozzleTemp: 180,
      nozzles: [{ extruderId: 0, diameter: null, typeCode: null, material: null, flow: null, currentTemp: 180, targetTemp: null }]
    }),
    true
  )
  assert.equal(
    canUseExtruderControl({
      online: true,
      stage: 'idle',
      nozzleTemp: 150,
      nozzles: [{ extruderId: 0, diameter: null, typeCode: null, material: null, flow: null, currentTemp: 150, targetTemp: null }]
    }),
    false
  )
})

test('shared printer action availability exposes command precondition reasons', () => {
  assert.deepEqual(getPauseAvailability({ online: false, stage: 'printing' }), {
    allowed: false,
    reason: 'Pause is only available while the printer is connected'
  })
  assert.deepEqual(getResumeAvailability({
    online: true,
    stage: 'paused',
    subStage: null,
    jobId: 'job-1',
    deviceError: null,
    hmsErrors: [{ code: '03008012', message: 'Jam' }],
    filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] }
  }), {
    allowed: true,
    reason: null
  })
  assert.deepEqual(getResumeAvailability({
    online: true,
    stage: 'paused',
    subStage: null,
    jobId: 'job-1',
    deviceError: { code: '0C008043', message: 'Clumping' },
    hmsErrors: [],
    filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] }
  }), {
    allowed: true,
    reason: null
  })
  assert.deepEqual(getResumeAvailability({
    online: true,
    stage: 'paused',
    subStage: null,
    jobId: 'job-1',
    deviceError: null,
    hmsErrors: [],
    filamentChange: { currentStepIndex: 1, currentStepLabel: 'Heat the nozzle', steps: ['Heat the nozzle'] }
  }), {
    // A filament change in progress does NOT block Resume: BambuStudio's `can_resume()` is
    // `print_status == "PAUSE"` alone. This used to be blocked, and because the card only rendered
    // Resume when it was allowed, an H2D paused on an AMS error offered no Resume and no reason.
    // The step is latched from a possibly-stale `device.extruder.info[].stat`, so the block could
    // outlive the change it described.
    allowed: true,
    reason: null
  })
  assert.deepEqual(getResumeAvailability({
    online: true,
    stage: 'paused',
    subStage: '4',
    jobId: null,
    deviceError: { code: '07008011', message: 'AMS filament ran out. Please insert a new filament into the same AMS slot.' },
    hmsErrors: [{ code: '0700220000020001', message: 'AMS A Slot 3 filament has run out. Please insert a new filament.' }],
    filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] }
  }), {
    allowed: true,
    reason: null
  })
  assert.deepEqual(getStopAvailability({ online: true, stage: 'idle' }), {
    allowed: false,
    reason: 'Stop is only available while a print is active'
  })
  assert.deepEqual(getIgnoreHmsErrorAvailability({
    online: true,
    stage: 'paused',
    subStage: null,
    jobId: 'job-1',
    deviceError: { code: '07008011', message: 'Build plate mismatch' },
    hmsErrors: [],
    filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] }
  }), {
    allowed: true,
    reason: null
  })
  assert.deepEqual(getIgnoreHmsErrorAvailability({
    online: true,
    stage: 'paused',
    subStage: '6',
    jobId: 'job-1',
    deviceError: { code: '07008021', message: 'Filament ran out' },
    hmsErrors: [],
    filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] }
  }), {
    allowed: false,
    reason: 'Continue is not available while the printer is paused on filament runout'
  })
  assert.deepEqual(getIgnoreHmsErrorAvailability({
    online: true,
    stage: 'paused',
    subStage: '4',
    jobId: null,
    deviceError: { code: '07008006', message: 'Unable to feed filament into the extruder.' },
    hmsErrors: [{ code: '0700220000020006', message: 'AMS A has detected a breakage of the PTFE tube during filament loading.' }],
    filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] }
  }), {
    allowed: false,
    reason: 'Continue is only available when the printer reports a resumable warning id'
  })
  assert.deepEqual(getIgnoreHmsErrorAvailability({
    online: true,
    stage: 'paused',
    subStage: '4',
    jobId: null,
    deviceError: { code: '07008011', message: 'AMS filament ran out. Please insert a new filament into the same AMS slot.' },
    hmsErrors: [{ code: '0700220000020001', message: 'AMS A Slot 3 filament has run out. Please insert a new filament.' }],
    filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] }
  }), {
    allowed: false,
    reason: 'Continue is not available while the printer is paused on filament runout'
  })
  assert.deepEqual(getRetryAmsFilamentChangeAvailability({
    online: true,
    stage: 'paused',
    filamentChange: {
      currentStepIndex: 2,
      currentStepLabel: 'Confirm extruded',
      steps: ['Wait for AMS cooling', 'Switch track at Filament Track Switch', 'Confirm extruded']
    }
  }), {
    allowed: true,
    reason: null
  })
  assert.deepEqual(getConfirmAmsFilamentExtrudedAvailability({
    online: true,
    stage: 'paused',
    filamentChange: {
      currentStepIndex: 2,
      currentStepLabel: 'Confirm extruded',
      steps: ['Wait for AMS cooling', 'Switch track at Filament Track Switch', 'Confirm extruded']
    }
  }), {
    allowed: true,
    reason: null
  })
  assert.deepEqual(getPausedPrinterActions({
    online: true,
    stage: 'paused',
    subStage: '6',
    deviceError: { code: '07008021', message: 'Filament ran out' },
    hmsErrors: [],
    filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] }
  }), [{ id: 'resume', label: 'Resume' }])
  assert.deepEqual(getPausedPrinterActions({
    online: true,
    stage: 'paused',
    subStage: null,
    jobId: 'job-1',
    deviceError: { code: '07008011', message: 'Build plate mismatch' },
    hmsErrors: [],
    filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] }
  }), [
    { id: 'resume', label: 'Resume' },
    { id: 'ignoreHmsError', label: 'Continue' }
  ])
  assert.deepEqual(getPausedPrinterActions({
    online: true,
    stage: 'paused',
    subStage: null,
    deviceError: { code: '07008021', message: 'Filament ran out' },
    hmsErrors: [],
    filamentChange: {
      currentStepIndex: 2,
      currentStepLabel: 'Confirm extruded',
      steps: ['Wait for AMS cooling', 'Switch track at Filament Track Switch', 'Confirm extruded']
    }
  }), [
    // Retry and Continue answer the extrusion prompt, and Resume is offered ALONGSIDE them rather
    // than replaced by them: the prompt must never be the only way out of a paused print.
    { id: 'retryAmsFilamentChange', label: 'Retry' },
    { id: 'confirmAmsFilamentExtruded', label: 'Continue' },
    { id: 'resume', label: 'Resume' }
  ])
  assert.deepEqual(getLoadFilamentAvailability({
    online: true,
    stage: 'paused',
    subStage: '6',
    ams: [{
      unitId: 0,
      nozzleId: 0,
      type: 'ams',
      supportDrying: false,
      dryTimeRemainingMinutes: null,
      dryingActive: false,
      dryFilament: null,
      dryTemperature: null,
      dryDurationHours: null,
      humidityPercent: null,
      humidityLevel: null,
      temperature: null,
      slots: [{
        slot: 1,
        trayName: null,
        filamentType: 'PLA',
        color: null,
        colors: [],
        remainPercent: null,
        active: false,
        isReading: false,
        trayInfoIdx: '',
        caliIdx: null,
        k: null,
        trayUuid: null
      }]
    }],
    externalSpools: []
  }), {
    allowed: true,
    reason: null
  })
  assert.deepEqual(getCheckAssistantAvailability({
    online: true,
    stage: 'paused',
    deviceError: { code: '07008011', message: 'Build plate mismatch' },
    hmsErrors: []
  }), {
    allowed: true,
    reason: null
  })
  assert.deepEqual(getJumpToLiveViewAvailability({
    online: true,
    stage: 'failed',
    deviceError: null,
    hmsErrors: [{ code: '03008012', message: 'Jam' }]
  }), {
    allowed: true,
    reason: null
  })
  assert.deepEqual(getPrinterRecoveryActions({
    online: true,
    stage: 'paused',
    subStage: '6',
    jobId: 'job-1',
    deviceError: { code: '07008021', message: 'Filament ran out' },
    hmsErrors: [],
    filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] },
    ams: [{
      unitId: 0,
      nozzleId: 0,
      type: 'ams',
      supportDrying: false,
      dryTimeRemainingMinutes: null,
      dryingActive: false,
      dryFilament: null,
      dryTemperature: null,
      dryDurationHours: null,
      humidityPercent: null,
      humidityLevel: null,
      temperature: null,
      slots: [{
        slot: 1,
        trayName: null,
        filamentType: 'PLA',
        color: null,
        colors: [],
        remainPercent: null,
        active: false,
        isReading: false,
        trayInfoIdx: '',
        caliIdx: null,
        k: null,
        trayUuid: null
      }]
    }],
    externalSpools: []
  }), [
    { id: 'resume', label: 'Resume' },
    { id: 'loadFilament', label: 'Load filament' },
    { id: 'checkAssistant', label: 'Check assistant' },
    { id: 'jumpToLiveView', label: 'Live view' }
  ])
  assert.deepEqual(getPrinterRecoveryActions({
    online: true,
    stage: 'paused',
    subStage: '4',
    jobId: null,
    deviceError: { code: '07008011', message: 'AMS filament ran out. Please insert a new filament into the same AMS slot.' },
    hmsErrors: [{ code: '0700220000020001', message: 'AMS A Slot 3 filament has run out. Please insert a new filament.' }],
    filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] },
    ams: [],
    externalSpools: []
  }), [
    { id: 'resume', label: 'Resume' },
    { id: 'checkAssistant', label: 'Check assistant' },
    { id: 'jumpToLiveView', label: 'Live view' }
  ])
  assert.equal(isPausedFilamentRunoutWarning({
    stage: 'paused',
    subStage: '4',
    deviceError: { code: '07008011', message: 'AMS filament ran out. Please insert a new filament into the same AMS slot.' },
    hmsErrors: [{ code: '0700220000020001', message: 'AMS A Slot 3 filament has run out. Please insert a new filament.' }]
  }), true)
})

test('an H2D paused on an AMS error mid filament change still offers Resume', () => {
  // The reported failure: a dual-nozzle machine pauses on an AMS/HMS error while
  // `device.extruder.info[].stat` still reports a filament-change step. The step is latched by the
  // parser and read from the first extruder that reports one, so it can describe a change that is
  // over, or one on the idle nozzle. Resume used to be blocked on exactly that and, because the
  // card only rendered an ALLOWED resume, the user was left with Check assistant and Live view.
  const actions = getPrinterRecoveryActions({
    online: true,
    stage: 'paused',
    subStage: '32',
    jobId: 'job-7',
    deviceError: { code: '0C008043', message: 'Nozzle clumping detected' },
    hmsErrors: [{ code: '0700220000020001', message: 'AMS A Slot 3 filament has run out.' }],
    filamentChange: {
      currentStepIndex: 1,
      currentStepLabel: 'Heat the nozzle',
      steps: ['Heat the nozzle', 'Cut the filament']
    },
    ams: [],
    externalSpools: []
  })
  assert.ok(actions.some((action) => action.id === 'resume'), 'Resume must be offered')
})

test('vendor HMS actions replace inferred recovery buttons when available', () => {
  const actions = getPrinterRecoveryActions({
    online: true,
    stage: 'paused',
    subStage: null,
    jobId: 'job-1',
    deviceError: {
      code: '05004070',
      message: 'The printer needs attention',
      actions: ['ignoreHmsError']
    },
    hmsErrors: [],
    filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] },
    ams: [],
    externalSpools: []
  })

  assert.deepEqual(actions, [
    { id: 'ignoreHmsError', label: 'Continue' }
  ])
})

test('an authoritative empty vendor HMS action entry suppresses inferred recovery buttons', () => {
  const actions = getPrinterRecoveryActions({
    online: true,
    stage: 'paused',
    subStage: null,
    jobId: 'job-1',
    deviceError: {
      code: '05004070',
      message: 'The printer needs attention',
      actions: []
    },
    hmsErrors: [],
    filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] },
    ams: [],
    externalSpools: []
  })

  assert.deepEqual(actions, [])
})

test('a missing vendor action entry on any current error preserves inferred recovery buttons', () => {
  const actions = getPrinterRecoveryActions({
    online: true,
    stage: 'paused',
    subStage: null,
    jobId: 'job-1',
    deviceError: {
      code: '05004070',
      message: 'The printer needs attention',
      actions: ['ignoreHmsError']
    },
    hmsErrors: [{ code: 'UNKNOWN', message: 'Another warning' }],
    filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] },
    ams: [],
    externalSpools: []
  })

  assert.ok(actions.some((action) => action.id === 'resume'))
  assert.ok(actions.some((action) => action.id === 'jumpToLiveView'))
})

test('nozzle rack controls require an idle printer and idle rack', () => {
  const idle = {
    online: true,
    stage: 'idle' as const,
    filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] },
    nozzleRack: {
      status: 'idle' as const,
      position: 'centre' as const,
      replacingFromNozzleId: null,
      replacingToNozzleId: null,
      nozzles: []
    }
  }

  assert.equal(getNozzleRackControlAvailability(idle).allowed, true)
  assert.equal(getNozzleRackControlAvailability({ ...idle, stage: 'printing' }).allowed, false)
  assert.equal(getNozzleRackControlAvailability({
    ...idle,
    nozzleRack: { ...idle.nozzleRack, status: 'liftHotendRack' }
  }).allowed, false)
})

test('an intentional pause offers Resume without fault recovery or warning bypass', () => {
  const paused = {
    online: true,
    stage: 'paused' as const,
    subStage: null,
    jobId: 'job-1',
    deviceError: { code: '03008013', message: 'Task paused due to the pause command added to the file.' },
    hmsErrors: [],
    filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] },
    ams: [],
    externalSpools: []
  }
  const actions = getPrinterRecoveryActions(paused).map((action) => action.id)
  assert.ok(actions.includes('resume'))
  assert.equal(actions.includes('ignoreHmsError'), false)
  assert.equal(getCheckAssistantAvailability(paused).allowed, false)
  assert.equal(getJumpToLiveViewAvailability(paused).allowed, false)
  assert.equal(getIgnoreHmsErrorAvailability(paused).allowed, false)
  assert.equal(getCheckAssistantAvailability({
    ...paused,
    hmsErrors: [{ code: '0700220000020001', message: 'Filament has run out.' }]
  }).allowed, true)
})

test('a cancelled print offers no recovery actions', () => {
  // Cancelling reaches us as FAILED plus a `print_error`, which is the same shape
  // as a fault. Read literally it offered a warning-coloured "Check assistant" for
  // a print the user had just deliberately stopped.
  const cancelled = {
    online: true,
    stage: 'failed' as const,
    subStage: null,
    jobId: null,
    deviceError: { code: '0300400C', message: 'The task was canceled.' },
    hmsErrors: [],
    filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] },
    ams: [],
    externalSpools: []
  }
  assert.deepEqual(getPrinterRecoveryActions(cancelled), [])
  assert.equal(getCheckAssistantAvailability(cancelled).allowed, false)
  assert.equal(getJumpToLiveViewAvailability(cancelled).allowed, false)

  // The control: the same terminal stage with a real fault still assists.
  const failed = { ...cancelled, deviceError: { code: '0C008043', message: 'Nozzle clumping detected' } }
  assert.deepEqual(getPrinterRecoveryActions(failed), [
    { id: 'checkAssistant', label: 'Check assistant' },
    { id: 'jumpToLiveView', label: 'Live view' }
  ])
})

test('shared filament action availability validates AMS and external spool actions', () => {
  const idleSlot = {
    slot: 1,
    trayName: null,
    filamentType: 'PLA',
    color: null,
    colors: [],
    remainPercent: null,
    active: false,
    isReading: false,
    trayInfoIdx: '',
    caliIdx: null,
    k: null,
    trayUuid: null
  }
  const idleExternalSpool = {
    amsId: 254 as const,
    nozzleId: 0,
    trayName: null,
    filamentType: 'PETG',
    color: null,
    colors: [],
    remainPercent: null,
    active: false,
    trayInfoIdx: '',
    caliIdx: null,
    k: null,
    trayUuid: null
  }
  const idleAmsUnit = {
    unitId: 0,
    nozzleId: 0,
    type: 'ams' as const,
    supportDrying: false,
    dryTimeRemainingMinutes: null,
    dryingActive: false,
    dryFilament: null,
    dryTemperature: null,
    dryDurationHours: null,
    humidityPercent: null,
    humidityLevel: null,
    temperature: null,
    slots: [idleSlot]
  }
  const idleStatus: NonNullable<Parameters<typeof getAmsLoadFilamentAvailability>[0]> = {
    online: true,
    stage: 'idle' as const,
    subStage: null,
    deviceError: null,
    hmsErrors: [],
    filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] },
    ams: [idleAmsUnit],
    externalSpools: [idleExternalSpool]
  }

  assert.deepEqual(getAmsLoadFilamentAvailability(idleStatus, 0, 1), { allowed: true, reason: null })
  assert.deepEqual(getAmsUnloadFilamentAvailability(idleStatus, 0, 1), { allowed: true, reason: null })
  assert.deepEqual(getExternalSpoolLoadAvailability(idleStatus, 254), { allowed: true, reason: null })
  assert.deepEqual(getExternalSpoolUnloadAvailability(idleStatus, 254), { allowed: true, reason: null })

  assert.deepEqual(getAmsLoadFilamentAvailability({
    ...idleStatus,
    ams: [{ ...idleAmsUnit, slots: [{ ...idleSlot, filamentType: null, trayInfoIdx: '' }] }]
  }, 0, 1), {
    allowed: false,
    reason: 'Filament type is unknown. Set the slot filament details before loading.'
  })

  assert.deepEqual(getExternalSpoolLoadAvailability({
    ...idleStatus,
    externalSpools: [{ ...idleExternalSpool, active: true }]
  }, 254), {
    allowed: false,
    reason: 'Selected filament source is already loaded'
  })

  assert.deepEqual(getAmsLoadFilamentAvailability({
    ...idleStatus,
    stage: 'paused',
    subStage: '6',
    filamentChange: { currentStepIndex: 1, currentStepLabel: 'Heating nozzle', steps: ['Heating nozzle'] }
  }, 0, 1), {
    allowed: true,
    reason: null
  })

  // A Filament Track Switch that is fitted but not set up routes nothing, so the printer ignores
  // load/unload requests through it (BambuStudio blocks both with the same guidance). The unit here
  // names no switch input, which is what "not set up" looks like on the wire.
  const unconfiguredSwitchStatus = {
    ...idleStatus,
    filamentTrackSwitch: {
      installed: true,
      inputA: null,
      inputB: null,
      outputAExtruderId: null,
      outputBExtruderId: null,
      calibrating: false,
      filamentPresent: null
    }
  }
  const notSetUp = 'The Filament Track Switch has not been set up. Finish setup on the printer first.'
  assert.deepEqual(getAmsLoadFilamentAvailability(unconfiguredSwitchStatus, 0, 1), { allowed: false, reason: notSetUp })
  assert.deepEqual(getAmsUnloadFilamentAvailability(unconfiguredSwitchStatus, 0, 1), { allowed: false, reason: notSetUp })

  // Once every unit names its input the switch is set up, and AMS load/unload is available again.
  const readySwitchStatus = {
    ...unconfiguredSwitchStatus,
    ams: [{ ...idleAmsUnit, switchInput: 'A' as const }]
  }
  assert.deepEqual(getAmsLoadFilamentAvailability(readySwitchStatus, 0, 1), { allowed: true, reason: null })
  assert.deepEqual(getAmsUnloadFilamentAvailability(readySwitchStatus, 0, 1), { allowed: true, reason: null })

  // The external spool bypasses the switched feed path entirely, so it stays blocked even when the
  // switch IS set up, this is a property of the hardware being fitted, not of its configuration.
  const externalBlocked = 'Loading and unloading the external spool is not supported while a Filament Track Switch is fitted.'
  assert.deepEqual(getExternalSpoolLoadAvailability(readySwitchStatus, 254), { allowed: false, reason: externalBlocked })
  assert.deepEqual(getExternalSpoolUnloadAvailability(readySwitchStatus, 254), { allowed: false, reason: externalBlocked })

  // Control: with no switch reported at all, nothing above changes.
  assert.deepEqual(getExternalSpoolLoadAvailability(idleStatus, 254), { allowed: true, reason: null })
})

test('AMS rescan availability blocks a slot rescan while filament is loaded to the toolhead it feeds', () => {
  const slot = (over: Partial<{ slot: number; active: boolean }> = {}) => ({
    slot: 1,
    trayName: null,
    filamentType: 'PLA',
    color: null,
    colors: [],
    remainPercent: null,
    active: false,
    isReading: false,
    trayInfoIdx: 'GFA00',
    caliIdx: null,
    k: null,
    trayUuid: null,
    ...over
  })
  const unit = (over: Partial<{ unitId: number; nozzleId: number | null }> = {}, slots = [slot()]) => ({
    unitId: 0,
    nozzleId: 0 as number | null,
    type: 'ams' as const,
    supportDrying: false,
    dryTimeRemainingMinutes: null,
    dryingActive: false,
    dryFilament: null,
    dryTemperature: null,
    dryDurationHours: null,
    humidityPercent: null,
    humidityLevel: null,
    temperature: null,
    slots,
    ...over
  })
  const base: NonNullable<Parameters<typeof getAmsRescanAvailability>[0]> = {
    online: true,
    stage: 'idle',
    subStage: null,
    deviceError: null,
    hmsErrors: [],
    filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] },
    ams: [unit()],
    externalSpools: []
  }

  // Nothing loaded → allowed.
  assert.deepEqual(getAmsRescanAvailability(base, 0, 1), { allowed: true, reason: null })

  // Offline → blocked with a connection reason.
  assert.deepEqual(getAmsRescanAvailability({ ...base, online: false }, 0, 1), {
    allowed: false,
    reason: 'Rescan is only available while the printer is connected'
  })

  // A tray loaded to the toolhead blocks rescanning any slot on that toolhead,
  // including a different, idle slot.
  const loaded = {
    ...base,
    ams: [unit({}, [slot({ slot: 1, active: true }), slot({ slot: 2 })])]
  }
  assert.equal(getAmsRescanAvailability(loaded, 0, 1).allowed, false)
  assert.equal(getAmsRescanAvailability(loaded, 0, 2).allowed, false)
  assert.match(getAmsRescanAvailability(loaded, 0, 2).reason ?? '', /loaded to the toolhead/)

  // An active external spool on the same toolhead also blocks.
  assert.equal(getAmsRescanAvailability({
    ...base,
    externalSpools: [{
      amsId: 255 as const, nozzleId: 0, trayName: null, filamentType: 'PLA', color: null, colors: [],
      remainPercent: null, active: true, trayInfoIdx: '', caliIdx: null, k: null, trayUuid: null
    }]
  }, 0, 1).allowed, false)

  // Mid filament-change → blocked with the busy reason.
  assert.deepEqual(getAmsRescanAvailability({
    ...base,
    filamentChange: { currentStepIndex: 1, currentStepLabel: 'Heating nozzle', steps: ['Heating nozzle'] }
  }, 0, 1), { allowed: false, reason: 'Current extruder is busy changing filament' })

  // Dual-nozzle: a tray loaded on nozzle 0 must not block rescanning a slot fed to nozzle 1.
  const dual = {
    ...base,
    ams: [
      unit({ unitId: 0, nozzleId: 0 }, [slot({ slot: 1, active: true })]),
      unit({ unitId: 1, nozzleId: 1 }, [slot({ slot: 1 })])
    ]
  }
  assert.equal(getAmsRescanAvailability(dual, 0, 1).allowed, false)
  assert.deepEqual(getAmsRescanAvailability(dual, 1, 1), { allowed: true, reason: null })
})

test('printer input accepts mixed nozzle sizes for dual-nozzle models', () => {
  const parsed = printerInputSchema.safeParse({
    name: 'Dual nozzle test',
    host: 'demo.local',
    serial: 'SERIAL-1',
    accessCode: 'secret',
    model: 'H2D',
    currentPlateType: null,
    currentNozzleDiameters: [
      { extruderId: 0, diameter: '0.4' },
      { extruderId: 1, diameter: '0.6' }
    ]
  })

  assert.equal(parsed.success, true)
})

test('printer input bounds the connection details, while a saved printer always loads', () => {
  const details = { name: 'Printer', host: 'printer.local', serial: '01P00A000000000', accessCode: '12345678' }
  const saved = { ...details, id: 'printer-1', position: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }

  for (const host of ['192.168.1.20', 'p1s', 'printer.workshop.example.com', 'fd12:3456::20', `${'a'.repeat(60)}.local`]) {
    assert.equal(printerInputSchema.safeParse({ ...details, host }).success, true, host)
  }
  // Pasted values keep being trimmed.
  assert.equal(printerInputSchema.parse({ ...details, accessCode: ' 12345678\n' }).accessCode, '12345678')

  const refused: Array<Partial<typeof details>> = [
    { host: 'a'.repeat(254) },
    { host: 'printer local' },
    { serial: 'S'.repeat(65) },
    { serial: 'SERIAL\n1' },
    { accessCode: '1'.repeat(65) },
    { accessCode: '1234\r\n5678' }
  ]
  for (const change of refused) {
    const label = JSON.stringify(change).slice(0, 60)
    const input = { ...details, ...change }
    assert.equal(printerInputSchema.safeParse(input).success, false, label)
    assert.equal(printerMutationInputSchema.safeParse({ ...input, bridgeId: 'bridge-1' }).success, false, label)
    assert.equal(printerConnectionValidationInputSchema.safeParse(input).success, false, label)
    assert.equal(printerSchema.safeParse({ ...saved, ...change }).success, true, label)
  }
})

test('classifyLibraryFileKind recognizes STEP files as a first-class kind', () => {
  assert.equal(classifyLibraryFileKind('bracket.step'), 'step')
  assert.equal(classifyLibraryFileKind('bracket.stp'), 'step')
  assert.equal(classifyLibraryFileKind('ASSEMBLY.STEP'), 'step')
  assert.equal(classifyLibraryFileKind('part.stl'), 'stl')
  assert.equal(classifyLibraryFileKind('project.3mf'), '3mf')
  assert.equal(classifyLibraryFileKind('readme.txt'), 'other')
})

// Reported P1-series firmware behaviour (see the helper's JSDoc): a start sent right after the
// upload can be acknowledged and ignored. Only the models the evidence covers get the pause.
test('only P1-series printers pause between the upload and the start command', () => {
  assert.equal(postUploadStartDelayMs('P1S'), 5_000)
  assert.equal(postUploadStartDelayMs('P1P'), 5_000)
  for (const model of ['X1C', 'X2D', 'P2S', 'A1', 'A1mini', 'H2D', 'unknown', 'not-a-model']) {
    assert.equal(postUploadStartDelayMs(model), 0, model)
  }
})
