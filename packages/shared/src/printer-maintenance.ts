/**
 * Printer maintenance catalog: what Bambu recommends servicing on each printer
 * model, how often, and whether the job wants oil, grease, or neither.
 *
 * Owns two things and nothing else:
 *
 * 1. The **catalog**, a set of named schedules plus a model-key -> schedule map.
 *    Every interval here is copied from Bambu's own wiki page for that model
 *    (each schedule carries the `wikiUrl` it came from). Nothing is invented: a
 *    job Bambu describes only by symptom ("when squeaking", "when under-
 *    extruding") or just as "regularly" is either omitted or carries no
 *    interval and a note that says so, because a made-up number reads exactly
 *    like a sourced one once it is on screen.
 * 2. The **due math**: `evaluateMaintenanceTask`, which turns a task
 *    definition + the user's overrides + the last completion into a status.
 *
 * Contract for callers: a task can be driven by up to three interval kinds
 * (calendar days, print hours, filament kilograms) and is due when the FIRST of
 * them elapses. Bambu states the trigger in different units per job, "every
 * three months", "every 200 print hours", "every 3 rolls", and one roll is one
 * kilogram, which is why filament mass is a first-class trigger rather than a
 * spool counter. Usage triggers read `PrinterStats`, whose filament totals are
 * null when no print recorded filament use, so a trigger whose metric is
 * unavailable is reported as such and never silently treated as zero progress.
 *
 * **Adding a printer model** (this is the part that has to stay cheap): add the
 * model key to `MODEL_MAINTENANCE_SCHEDULE_IDS`, pointing at an existing
 * schedule if Bambu ships it the same page, or at a new entry in
 * `PRINTER_MAINTENANCE_SCHEDULES`. `printer-maintenance.test.ts` fails when a
 * key in `KNOWN_BAMBU_PRINTER_MODEL_KEYS` has no mapping, so a model added to
 * `bambu-model-keys.ts` cannot silently ship with no schedule. Until a model is
 * classified, and for any printer that is not a recognized Bambu at all, the
 * `generic` schedule stands in; it is flagged `generic: true` so the UI can say
 * plainly that the intervals are not model-specific.
 *
 * Task keys are a **persisted identifier** (they key the maintenance rows and
 * their history), so renaming one needs a data migration. Keys are shared across
 * schedules where the job is the same job, so history reads consistently.
 */
import { KNOWN_BAMBU_PRINTER_MODEL_KEYS, canonicalBambuModelKey } from './bambu-model-keys.js'
import { text, type LocalizedText } from './messages/catalogs.js'

/** What the job wants applied. `none` is meaningful: some parts are damaged by grease. */
export type MaintenanceLubricant = 'oil' | 'grease' | 'none'

/** Which measure drives an interval. All three are "whichever elapses first". */
export type MaintenanceTriggerKind = 'days' | 'printHours' | 'filamentKilograms'

export interface MaintenanceTaskDefinition {
  /** Stable persisted key. Shared across schedules when the job is the same job. */
  key: string
  /** Catalog text; the API sends it rendered in English, and the web shows it translated. */
  title: LocalizedText
  /** One line on what the job is and any hazard in doing it wrong, as catalog text. */
  summary: LocalizedText
  lubricant: MaintenanceLubricant
  intervalDays?: number
  intervalPrintHours?: number
  intervalFilamentKilograms?: number
  /**
   * Bambu's wording for the interval, shown verbatim. Their guidance is often a
   * range ("every 3-5 rolls") or conditional ("every 2 rolls for carbon fibre"),
   * and the numeric interval takes the conservative end, this preserves what
   * was actually said so the shortened figure is not mistaken for the whole rule.
   */
  intervalNote?: LocalizedText
  /**
   * Canonical 16-char HMS codes (`formatHmsCode` form) that mean the printer is
   * asking for THIS job. When one is active the task is due regardless of its
   * intervals: the machine's own counter outranks ours.
   */
  hmsCodes?: readonly string[]
}

export interface MaintenanceSchedule {
  id: string
  /** Catalog text, like the task wording. */
  label: LocalizedText
  /** The Bambu wiki page every interval in this schedule was taken from. */
  wikiUrl: string
  /** Set when the schedule stands in for a model that is not in the catalog. */
  generic?: boolean
  tasks: readonly MaintenanceTaskDefinition[]
}

/**
 * The service reminders a printer raises by itself, from the texts Bambu publishes per device type
 * (`e.bambulab.com/query.php?d=<first three characters of the serial>`; Studio's `resources/hms` is an
 * older copy). A code's exact wording differs by model; each schedule lists the ones its models have.
 */
const HMS_SERVICE = {
  /** "Carbon rods need cleaning now." (X1 series) */
  carbonRods: '0501040000030001',
  /** "Threaded rods need lubrication now." */
  leadScrews: '0501040000030002',
  /** "Linear rods need cleaning and lubrication now." (P2S and X2D) */
  linearRods: '0501040000030003',
  /** The X rail with the Y and Z rods; on the H2D and H2C the extruder lift rail as well. */
  axes: '0501040000030004',
  /** H2C: the hotend latch and the rack's rods. H3C and P3C: the rods of the rack, lock pin and idler. */
  hotendChange: '0501040000030005'
} as const

const WIKI = {
  x1: 'https://wiki.bambulab.com/en/x1/maintenance/basic-maintenance',
  p1: 'https://wiki.bambulab.com/en/p1/maintenance/p1p-maintenance',
  a1: 'https://wiki.bambulab.com/en/a1/maintenance/basic-maintenance',
  a2l: 'https://wiki.bambulab.com/en/a2l/maintenance/period-maintenance',
  p2s: 'https://wiki.bambulab.com/en/p2s/maintenance/period-maintenance',
  h2d: 'https://wiki.bambulab.com/en/h2/maintenance/period-maintenance',
  h2c: 'https://wiki.bambulab.com/en/h2c/maintenance/period-maintenance',
  h2s: 'https://wiki.bambulab.com/en/h2s/maintenance/period-maintenance',
  h3c: 'https://wiki.bambulab.com/en/h3c/maintenance/periodic-maintenance',
  p3c: 'https://wiki.bambulab.com/en/p3c/maintenance/periodic-maintenance',
  index: 'https://wiki.bambulab.com/en/general/lead-screws-lubrication'
} as const

const DAYS_PER_MONTH = 30

/** Shared task bodies. Interval fields are supplied per schedule. */
const CUTTER_SUMMARY = text('maintenance.task.filament-cutter.summary')
const EXTRUDER_GEAR_SUMMARY = text('maintenance.task.extruder-gear.summary')
const PTFE_SUMMARY = text('maintenance.task.ptfe-tube.summary')

/**
 * The H3C and P3C share one list: their two wiki pages name the same jobs. Only the air filter has an
 * interval there. The printer watches its axes, rack, lock pin and idler itself, and asks when they
 * need it.
 */
const DIRECT_RACK_TASKS: readonly MaintenanceTaskDefinition[] = [
  {
    key: 'rails-and-rods',
    title: text('maintenance.task.rack-axes.title'),
    summary: text('maintenance.task.rack-axes.summary'),
    lubricant: 'oil',
    intervalNote: text('maintenance.task.rack-axes.interval-note'),
    hmsCodes: [HMS_SERVICE.axes]
  },
  {
    key: 'z-lead-screw',
    title: text('maintenance.task.z-lead-screw.title'),
    summary: text('maintenance.task.z-lead-screw.summary'),
    lubricant: 'grease',
    intervalNote: text('maintenance.task.rack-axes.interval-note'),
    hmsCodes: [HMS_SERVICE.leadScrews]
  },
  {
    key: 'toolhead-lock',
    title: text('maintenance.task.toolhead-lock.title'),
    summary: text('maintenance.task.toolhead-lock.summary'),
    lubricant: 'grease',
    intervalNote: text('maintenance.task.printer-asks-note'),
    hmsCodes: [HMS_SERVICE.hotendChange]
  },
  {
    key: 'hotend-rack',
    title: text('maintenance.task.tool-rack.title'),
    summary: text('maintenance.task.tool-rack.summary'),
    lubricant: 'oil',
    intervalNote: text('maintenance.task.printer-asks-note'),
    hmsCodes: [HMS_SERVICE.hotendChange]
  },
  {
    key: 'hotend-clean',
    title: text('maintenance.task.hotend-clean.title'),
    summary: text('maintenance.task.hotend-clean.summary'),
    lubricant: 'none',
    intervalNote: text('maintenance.task.no-interval-note')
  },
  {
    key: 'extruder-gear',
    title: text('maintenance.task.extruder-gear.title'),
    summary: EXTRUDER_GEAR_SUMMARY,
    lubricant: 'none',
    intervalNote: text('maintenance.task.no-interval-note')
  },
  {
    key: 'air-filter',
    title: text('maintenance.task.air-filter.title'),
    summary: text('maintenance.task.air-filter.summary'),
    lubricant: 'none',
    intervalPrintHours: 1440
  }
]

const SCHEDULES = {
  h3c: {
    id: 'h3c',
    label: text('maintenance.schedule.h3c.label'),
    wikiUrl: WIKI.h3c,
    tasks: DIRECT_RACK_TASKS
  },
  p3c: {
    id: 'p3c',
    label: text('maintenance.schedule.p3c.label'),
    wikiUrl: WIKI.p3c,
    tasks: DIRECT_RACK_TASKS
  },
  x1: {
    id: 'x1',
    label: text('maintenance.schedule.x1.label'),
    wikiUrl: WIKI.x1,
    tasks: [
      {
        key: 'x-axis',
        title: text('maintenance.task.x-axis.title'),
        summary: text('maintenance.task.x-axis.summary'),
        lubricant: 'none',
        intervalDays: DAYS_PER_MONTH,
        intervalNote: text('maintenance.task.x-axis.interval-note'),
        hmsCodes: [HMS_SERVICE.carbonRods]
      },
      {
        key: 'linear-rods-clean',
        title: text('maintenance.task.linear-rods-clean.title'),
        summary: text('maintenance.task.linear-rods-clean.summary'),
        lubricant: 'none',
        intervalDays: DAYS_PER_MONTH,
        intervalNote: text('maintenance.task.linear-rods-clean.interval-note')
      },
      {
        key: 'linear-rods-antirust',
        title: text('maintenance.task.linear-rods-antirust.title'),
        summary: text('maintenance.task.linear-rods-antirust.summary'),
        lubricant: 'oil',
        intervalDays: 3 * DAYS_PER_MONTH
      },
      {
        key: 'z-lead-screw',
        title: text('maintenance.task.z-lead-screw.title'),
        summary: text('maintenance.task.z-lead-screw.summary'),
        lubricant: 'grease',
        intervalDays: 3 * DAYS_PER_MONTH,
        hmsCodes: [HMS_SERVICE.leadScrews]
      },
      {
        key: 'extruder-gear',
        title: text('maintenance.task.extruder-gear.title'),
        summary: EXTRUDER_GEAR_SUMMARY,
        lubricant: 'none',
        intervalDays: 7
      },
      {
        key: 'filament-cutter',
        title: text('maintenance.task.filament-cutter.title'),
        summary: CUTTER_SUMMARY,
        lubricant: 'none',
        intervalFilamentKilograms: 3,
        intervalNote: text('maintenance.task.filament-cutter.interval-note')
      },
      {
        key: 'air-filter',
        title: text('maintenance.task.air-filter.title'),
        summary: text('maintenance.task.air-filter.summary'),
        lubricant: 'none',
        intervalDays: 3 * DAYS_PER_MONTH,
        intervalNote: text('maintenance.task.air-filter.interval-note')
      }
    ]
  },

  p1: {
    id: 'p1',
    label: text('maintenance.schedule.p1.label'),
    wikiUrl: WIKI.p1,
    tasks: [
      {
        key: 'x-axis',
        title: text('maintenance.task.x-axis.title'),
        summary: text('maintenance.task.x-axis.summary'),
        lubricant: 'none',
        intervalDays: DAYS_PER_MONTH
      },
      {
        key: 'linear-rods-clean',
        title: text('maintenance.task.linear-rods-clean.title'),
        summary: text('maintenance.task.linear-rods-clean.summary'),
        lubricant: 'none',
        intervalDays: DAYS_PER_MONTH,
        intervalNote: text('maintenance.task.linear-rods-clean.interval-note')
      },
      {
        key: 'linear-rods-antirust',
        title: text('maintenance.task.linear-rods-antirust.title'),
        summary: text('maintenance.task.linear-rods-antirust.summary'),
        lubricant: 'oil',
        intervalDays: 3 * DAYS_PER_MONTH
      },
      {
        key: 'z-lead-screw',
        title: text('maintenance.task.z-lead-screw.title'),
        summary: text('maintenance.task.z-lead-screw.summary-2'),
        lubricant: 'grease',
        intervalDays: 3 * DAYS_PER_MONTH
      },
      {
        key: 'filament-cutter',
        title: text('maintenance.task.filament-cutter.title'),
        summary: CUTTER_SUMMARY,
        lubricant: 'none',
        intervalFilamentKilograms: 3,
        intervalNote: text('maintenance.task.filament-cutter.interval-note-2')
      },
      {
        key: 'ptfe-tube',
        title: text('maintenance.task.ptfe-tube.title'),
        summary: PTFE_SUMMARY,
        lubricant: 'none',
        intervalFilamentKilograms: 10,
        intervalNote: text('maintenance.task.ptfe-tube.interval-note')
      }
    ]
  },

  a1: {
    id: 'a1',
    label: text('maintenance.schedule.a1.label'),
    wikiUrl: WIKI.a1,
    tasks: [
      {
        key: 'x-axis',
        title: text('maintenance.task.x-axis.title-2'),
        summary: text('maintenance.task.x-axis.summary-2'),
        lubricant: 'oil',
        intervalDays: DAYS_PER_MONTH
      },
      {
        key: 'y-axis',
        title: text('maintenance.task.y-axis.title'),
        summary: text('maintenance.task.y-axis.summary'),
        lubricant: 'oil',
        intervalDays: DAYS_PER_MONTH,
        intervalNote: text('maintenance.task.y-axis.interval-note')
      },
      {
        key: 'z-lead-screw',
        title: text('maintenance.task.z-lead-screw.title'),
        summary: text('maintenance.task.z-lead-screw.summary-3'),
        lubricant: 'grease',
        intervalDays: 3 * DAYS_PER_MONTH
      },
      {
        key: 'idler-pulleys',
        title: text('maintenance.task.idler-pulleys.title'),
        summary: text('maintenance.task.idler-pulleys.summary'),
        lubricant: 'oil',
        intervalDays: 3 * DAYS_PER_MONTH
      },
      {
        key: 'extruder-gear',
        title: text('maintenance.task.extruder-gear.title'),
        summary: EXTRUDER_GEAR_SUMMARY,
        lubricant: 'none',
        intervalFilamentKilograms: 5,
        intervalNote: text('maintenance.task.extruder-gear.interval-note')
      },
      {
        key: 'filament-cutter',
        title: text('maintenance.task.filament-cutter.title'),
        summary: CUTTER_SUMMARY,
        lubricant: 'none',
        intervalFilamentKilograms: 3,
        intervalNote: text('maintenance.task.filament-cutter.interval-note-3')
      },
      {
        key: 'ptfe-tube',
        title: text('maintenance.task.ptfe-tube.title'),
        summary: PTFE_SUMMARY,
        lubricant: 'none',
        intervalFilamentKilograms: 6,
        intervalNote: text('maintenance.task.ptfe-tube.interval-note-2')
      }
    ]
  },

  a2l: {
    id: 'a2l',
    label: text('maintenance.schedule.a2l.label'),
    wikiUrl: WIKI.a2l,
    tasks: [
      {
        key: 'x-axis',
        title: text('maintenance.task.x-axis.title-3'),
        summary: text('maintenance.task.x-axis.summary-3'),
        lubricant: 'oil',
        intervalDays: DAYS_PER_MONTH
      },
      {
        key: 'y-axis',
        title: text('maintenance.task.y-axis.title-2'),
        summary: text('maintenance.task.y-axis.summary-2'),
        lubricant: 'oil',
        intervalPrintHours: 200,
        intervalNote: text('maintenance.task.y-axis.interval-note-2')
      },
      {
        key: 'z-lead-screw',
        title: text('maintenance.task.z-lead-screw.title-2'),
        summary: text('maintenance.task.z-lead-screw.summary-4'),
        lubricant: 'grease',
        intervalDays: 3 * DAYS_PER_MONTH
      },
      {
        key: 'extruder-gear',
        title: text('maintenance.task.extruder-gear.title'),
        summary: EXTRUDER_GEAR_SUMMARY,
        lubricant: 'none',
        intervalFilamentKilograms: 5,
        intervalNote: text('maintenance.task.extruder-gear.interval-note')
      },
      {
        key: 'filament-cutter',
        title: text('maintenance.task.filament-cutter.title'),
        summary: CUTTER_SUMMARY,
        lubricant: 'none',
        intervalFilamentKilograms: 3,
        intervalNote: text('maintenance.task.filament-cutter.interval-note-4')
      },
      {
        key: 'ptfe-tube',
        title: text('maintenance.task.ptfe-tube.title'),
        summary: PTFE_SUMMARY,
        lubricant: 'none',
        intervalFilamentKilograms: 6,
        intervalNote: text('maintenance.task.ptfe-tube.interval-note-3')
      }
    ]
  },

  p2s: {
    id: 'p2s',
    label: text('maintenance.schedule.p2s.label'),
    wikiUrl: WIKI.p2s,
    tasks: [
      {
        key: 'xy-axis',
        title: text('maintenance.task.xy-axis.title'),
        summary: text('maintenance.task.xy-axis.summary'),
        lubricant: 'oil',
        intervalDays: 2 * DAYS_PER_MONTH,
        intervalNote: text('maintenance.task.xy-axis.interval-note'),
        hmsCodes: [HMS_SERVICE.linearRods]
      },
      {
        key: 'z-axis',
        title: text('maintenance.task.z-axis.title'),
        summary: text('maintenance.task.z-axis.summary'),
        lubricant: 'grease',
        intervalDays: 4 * DAYS_PER_MONTH,
        intervalNote: text('maintenance.task.z-axis.interval-note'),
        hmsCodes: [HMS_SERVICE.leadScrews, HMS_SERVICE.linearRods]
      },
      {
        key: 'filament-cutter',
        title: text('maintenance.task.filament-cutter.title'),
        summary: CUTTER_SUMMARY,
        lubricant: 'none',
        intervalFilamentKilograms: 8,
        intervalNote: text('maintenance.task.filament-cutter.interval-note-5')
      }
    ]
  },

  h2d: {
    id: 'h2d',
    label: text('maintenance.schedule.h2d.label'),
    wikiUrl: WIKI.h2d,
    tasks: [
      {
        key: 'x-axis',
        title: text('maintenance.task.x-axis.title-4'),
        summary: text('maintenance.task.x-axis.summary-4'),
        lubricant: 'oil',
        intervalDays: DAYS_PER_MONTH,
        hmsCodes: [HMS_SERVICE.axes]
      },
      {
        key: 'y-axis',
        title: text('maintenance.task.y-axis.title-3'),
        summary: text('maintenance.task.y-axis.summary-3'),
        lubricant: 'oil',
        intervalDays: DAYS_PER_MONTH,
        hmsCodes: [HMS_SERVICE.axes]
      },
      {
        key: 'z-axis',
        title: text('maintenance.task.z-axis.title-2'),
        summary: text('maintenance.task.z-axis.summary-2'),
        lubricant: 'grease',
        intervalDays: DAYS_PER_MONTH,
        hmsCodes: [HMS_SERVICE.leadScrews, HMS_SERVICE.axes]
      },
      {
        key: 'nozzle-lift-rail',
        title: text('maintenance.task.nozzle-lift-rail.title'),
        summary: text('maintenance.task.nozzle-lift-rail.summary'),
        lubricant: 'oil',
        intervalDays: DAYS_PER_MONTH,
        hmsCodes: [HMS_SERVICE.axes]
      },
      {
        key: 'extruder-gear',
        title: text('maintenance.task.extruder-gear.title'),
        summary: EXTRUDER_GEAR_SUMMARY,
        lubricant: 'none',
        intervalDays: 7
      },
      {
        key: 'filament-cutter',
        title: text('maintenance.task.filament-cutter.title'),
        summary: CUTTER_SUMMARY,
        lubricant: 'none',
        intervalFilamentKilograms: 3,
        intervalNote: text('maintenance.task.filament-cutter.interval-note-2')
      }
    ]
  },

  h2c: {
    id: 'h2c',
    label: text('maintenance.schedule.h2c.label'),
    wikiUrl: WIKI.h2c,
    tasks: [
      {
        key: 'x-axis',
        title: text('maintenance.task.x-axis.title-5'),
        summary: text('maintenance.task.x-axis.summary-5'),
        lubricant: 'oil',
        intervalDays: DAYS_PER_MONTH,
        hmsCodes: [HMS_SERVICE.axes]
      },
      {
        key: 'y-axis',
        title: text('maintenance.task.y-axis.title-4'),
        summary: text('maintenance.task.y-axis.summary-4'),
        lubricant: 'oil',
        intervalDays: 3 * DAYS_PER_MONTH,
        hmsCodes: [HMS_SERVICE.axes]
      },
      {
        key: 'z-axis',
        title: text('maintenance.task.z-axis.title-3'),
        summary: text('maintenance.task.z-axis.summary-3'),
        lubricant: 'grease',
        intervalDays: 3 * DAYS_PER_MONTH,
        hmsCodes: [HMS_SERVICE.leadScrews, HMS_SERVICE.axes]
      },
      {
        key: 'nozzle-lift-rail',
        title: text('maintenance.task.nozzle-lift-rail.title-2'),
        summary: text('maintenance.task.nozzle-lift-rail.summary-2'),
        lubricant: 'oil',
        intervalDays: DAYS_PER_MONTH,
        hmsCodes: [HMS_SERVICE.axes]
      },
      {
        key: 'hotend-rack',
        title: text('maintenance.task.hotend-rack.title'),
        summary: text('maintenance.task.hotend-rack.summary'),
        lubricant: 'oil',
        intervalDays: DAYS_PER_MONTH,
        hmsCodes: [HMS_SERVICE.hotendChange]
      },
      {
        key: 'extruder-gear',
        title: text('maintenance.task.extruder-gear.title'),
        summary: EXTRUDER_GEAR_SUMMARY,
        lubricant: 'none',
        intervalDays: 7
      },
      {
        key: 'filament-cutter',
        title: text('maintenance.task.filament-cutter.title'),
        summary: CUTTER_SUMMARY,
        lubricant: 'none',
        intervalFilamentKilograms: 3,
        intervalNote: text('maintenance.task.filament-cutter.interval-note-2')
      }
    ]
  },

  h2s: {
    id: 'h2s',
    label: text('maintenance.schedule.h2s.label'),
    wikiUrl: WIKI.h2s,
    tasks: [
      {
        key: 'x-axis',
        title: text('maintenance.task.x-axis.title-6'),
        summary: text('maintenance.task.x-axis.summary-6'),
        lubricant: 'oil',
        intervalDays: DAYS_PER_MONTH,
        hmsCodes: [HMS_SERVICE.axes]
      },
      {
        key: 'y-axis',
        title: text('maintenance.task.y-axis.title-5'),
        summary: text('maintenance.task.y-axis.summary-4'),
        lubricant: 'oil',
        intervalDays: 3 * DAYS_PER_MONTH,
        hmsCodes: [HMS_SERVICE.axes]
      },
      {
        key: 'z-axis',
        title: text('maintenance.task.z-axis.title-4'),
        summary: text('maintenance.task.z-axis.summary-3'),
        lubricant: 'grease',
        intervalDays: 3 * DAYS_PER_MONTH,
        hmsCodes: [HMS_SERVICE.leadScrews, HMS_SERVICE.axes]
      },
      {
        key: 'extruder-gear',
        title: text('maintenance.task.extruder-gear.title'),
        summary: EXTRUDER_GEAR_SUMMARY,
        lubricant: 'none',
        intervalDays: 7
      },
      {
        key: 'filament-cutter',
        title: text('maintenance.task.filament-cutter.title'),
        summary: CUTTER_SUMMARY,
        lubricant: 'none',
        intervalFilamentKilograms: 3,
        intervalNote: text('maintenance.task.filament-cutter.interval-note-6')
      }
    ]
  },

  generic: {
    id: 'generic',
    label: text('maintenance.schedule.generic.label'),
    wikiUrl: WIKI.index,
    generic: true,
    tasks: [
      {
        key: 'x-axis',
        title: text('maintenance.task.x-axis.title-7'),
        summary: text('maintenance.task.x-axis.summary-7'),
        lubricant: 'none',
        intervalDays: DAYS_PER_MONTH
      },
      {
        key: 'y-axis',
        title: text('maintenance.task.y-axis.title-6'),
        summary: text('maintenance.task.y-axis.summary-5'),
        lubricant: 'none',
        intervalDays: DAYS_PER_MONTH
      },
      {
        key: 'z-lead-screw',
        title: text('maintenance.task.z-lead-screw.title'),
        summary: text('maintenance.task.z-lead-screw.summary-5'),
        lubricant: 'grease',
        intervalDays: 3 * DAYS_PER_MONTH
      },
      {
        key: 'filament-cutter',
        title: text('maintenance.task.filament-cutter.title'),
        summary: CUTTER_SUMMARY,
        lubricant: 'none',
        intervalFilamentKilograms: 3
      }
    ]
  }
} satisfies Record<string, MaintenanceSchedule>

export const PRINTER_MAINTENANCE_SCHEDULES: Readonly<Record<string, MaintenanceSchedule>> = Object.freeze(SCHEDULES)

/**
 * Which schedule each canonical Bambu model key uses. Models share an entry only
 * where Bambu ships them the same wiki page: the H2 models each publish their
 * own table and genuinely differ (H2D wants Y and Z monthly where H2C/H2S want
 * them quarterly), so they are not one family here even though they are one
 * family for slicing.
 */
export const MODEL_MAINTENANCE_SCHEDULE_IDS: Readonly<Record<string, string>> = Object.freeze({
  X1: 'x1',
  X1C: 'x1',
  X1E: 'x1',
  P1P: 'p1',
  P1S: 'p1',
  A1: 'a1',
  A1mini: 'a1',
  A2L: 'a2l',
  P2S: 'p2s',
  X2D: 'p2s',
  H2D: 'h2d',
  H2DPRO: 'h2d',
  H2C: 'h2c',
  H2S: 'h2s',
  H3C: 'h3c',
  P3C: 'p3c'
})

export const GENERIC_MAINTENANCE_SCHEDULE: MaintenanceSchedule = SCHEDULES.generic

const SERVICE_REMINDER_CODES: ReadonlySet<string> = new Set(Object.values(HMS_SERVICE))

/**
 * The service reminders among a printer's active HMS codes, sorted: the part of its status that can
 * make a maintenance task due.
 */
export function maintenanceReminderCodes(activeHmsCodes: readonly string[]): string[] {
  return activeHmsCodes.map((code) => code.toUpperCase()).filter((code) => SERVICE_REMINDER_CODES.has(code)).sort()
}

/**
 * Resolve the schedule for a printer model string (any form
 * `canonicalBambuModelKey` accepts). Falls back to the `generic` schedule,
 * flagged `generic: true`, for an unrecognized or not-yet-classified model, so
 * a printer released after this build still tracks something rather than
 * showing an empty list.
 */
export function resolveMaintenanceSchedule(model: string | null | undefined): MaintenanceSchedule {
  const key = canonicalBambuModelKey(model)
  const scheduleId = key ? MODEL_MAINTENANCE_SCHEDULE_IDS[key] : undefined
  return (scheduleId ? PRINTER_MAINTENANCE_SCHEDULES[scheduleId] : undefined) ?? GENERIC_MAINTENANCE_SCHEDULE
}

/** Model keys with no schedule mapping. Empty in a correct build; the test asserts it. */
export function unclassifiedMaintenanceModelKeys(): string[] {
  return KNOWN_BAMBU_PRINTER_MODEL_KEYS.filter((key) => !(key in MODEL_MAINTENANCE_SCHEDULE_IDS))
}

/** Per-printer user overrides. `null` on an interval clears it; `undefined` keeps the catalog value. */
export interface MaintenanceTaskOverride {
  intervalDays?: number | null
  intervalPrintHours?: number | null
  intervalFilamentKilograms?: number | null
  disabled?: boolean
}

/** The last time this task was marked done, with the usage counters as they read then. */
export interface MaintenanceCompletion {
  completedAt: Date
  printHours: number | null
  filamentKilograms: number | null
}

/** Live usage counters for the printer, straight off `PrinterStats`. */
export interface MaintenanceUsage {
  printHours: number | null
  filamentKilograms: number | null
}

export type MaintenanceStatus = 'disabled' | 'not-logged' | 'ok' | 'due-soon' | 'due'

export interface MaintenanceTrigger {
  kind: MaintenanceTriggerKind
  interval: number
  /** How much has accrued since the last completion, or null when unmeasurable. */
  elapsed: number | null
  /** `elapsed / interval`, or null when unmeasurable. */
  progress: number | null
  /** Calendar date this trigger comes due. Only ever set for the `days` trigger. */
  dueAt: Date | null
  /**
   * Set when the metric this trigger needs is not being recorded: filament mass
   * with no tracked prints, for instance. The trigger is inert rather than
   * treated as zero progress.
   */
  unavailable: boolean
}

export interface MaintenanceEvaluation {
  status: MaintenanceStatus
  /** Highest trigger progress, so 1 means due and 1.5 means half an interval overdue. */
  progress: number | null
  triggers: MaintenanceTrigger[]
  /** The trigger closest to coming due (or furthest past it). */
  leadingTrigger: MaintenanceTrigger | null
  /** Calendar due date, when a days trigger applies. */
  dueAt: Date | null
  /** The printer itself is asking for this job via an active HMS code. */
  printerRequested: boolean
  lastCompletedAt: Date | null
}

/** Fraction of an interval remaining at which a task starts reading as "due soon". */
const DUE_SOON_THRESHOLD = 0.9

const MS_PER_DAY = 24 * 60 * 60 * 1000

function resolveInterval(catalogValue: number | undefined, override: number | null | undefined): number | null {
  if (override === null) return null
  if (override !== undefined) return override > 0 ? override : null
  return catalogValue != null && catalogValue > 0 ? catalogValue : null
}

function buildTrigger(
  kind: MaintenanceTriggerKind,
  interval: number,
  elapsed: number | null,
  dueAt: Date | null
): MaintenanceTrigger {
  return {
    kind,
    interval,
    elapsed,
    progress: elapsed == null ? null : elapsed / interval,
    dueAt,
    unavailable: elapsed == null
  }
}

/**
 * Work out where a maintenance task stands.
 *
 * Due when the FIRST applicable interval elapses, so the reported `progress` is
 * the maximum across triggers rather than an average. An active HMS code forces
 * `due` outright: the printer counts its own service intervals and its counter
 * beats ours.
 *
 * A task that has never been marked done reports `not-logged` rather than
 * `due`: the printer's age is not a completion, and starting every task in a
 * red state on day one trains people to ignore the list. Marking it done once
 * starts the clock.
 */
export function evaluateMaintenanceTask(input: {
  definition: Pick<MaintenanceTaskDefinition, 'intervalDays' | 'intervalPrintHours' | 'intervalFilamentKilograms' | 'hmsCodes'>
  override?: MaintenanceTaskOverride
  completion?: MaintenanceCompletion | null
  usage: MaintenanceUsage
  /** Canonical HMS codes currently active on the printer. */
  activeHmsCodes?: readonly string[]
  now: Date
}): MaintenanceEvaluation {
  const { definition, override, completion, usage, now } = input

  const printerRequested = (definition.hmsCodes ?? []).some((code) =>
    (input.activeHmsCodes ?? []).some((active) => active.toUpperCase() === code.toUpperCase())
  )

  if (override?.disabled) {
    return {
      status: 'disabled',
      progress: null,
      triggers: [],
      leadingTrigger: null,
      dueAt: null,
      printerRequested,
      lastCompletedAt: completion?.completedAt ?? null
    }
  }

  const intervalDays = resolveInterval(definition.intervalDays, override?.intervalDays)
  const intervalPrintHours = resolveInterval(definition.intervalPrintHours, override?.intervalPrintHours)
  const intervalFilamentKilograms = resolveInterval(definition.intervalFilamentKilograms, override?.intervalFilamentKilograms)

  const triggers: MaintenanceTrigger[] = []
  if (intervalDays != null) {
    const elapsed = completion ? (now.getTime() - completion.completedAt.getTime()) / MS_PER_DAY : null
    const dueAt = completion ? new Date(completion.completedAt.getTime() + intervalDays * MS_PER_DAY) : null
    triggers.push(buildTrigger('days', intervalDays, elapsed, dueAt))
  }
  if (intervalPrintHours != null) {
    const elapsed = completion && completion.printHours != null && usage.printHours != null
      ? Math.max(0, usage.printHours - completion.printHours)
      : null
    triggers.push(buildTrigger('printHours', intervalPrintHours, elapsed, null))
  }
  if (intervalFilamentKilograms != null) {
    const elapsed = completion && completion.filamentKilograms != null && usage.filamentKilograms != null
      ? Math.max(0, usage.filamentKilograms - completion.filamentKilograms)
      : null
    triggers.push(buildTrigger('filamentKilograms', intervalFilamentKilograms, elapsed, null))
  }

  const measured = triggers.filter((trigger) => trigger.progress != null)
  const leadingTrigger = measured.length > 0
    ? measured.reduce((best, trigger) => ((trigger.progress ?? 0) > (best.progress ?? 0) ? trigger : best))
    : null
  const progress = leadingTrigger?.progress ?? null
  const dueAt = triggers.find((trigger) => trigger.kind === 'days')?.dueAt ?? null

  let status: MaintenanceStatus
  if (printerRequested) {
    status = 'due'
  } else if (!completion) {
    status = 'not-logged'
  } else if (progress == null) {
    // Every interval on this task is measured in something this printer is not
    // recording, so there is nothing honest to say beyond "you logged it once".
    status = 'ok'
  } else if (progress >= 1) {
    status = 'due'
  } else if (progress >= DUE_SOON_THRESHOLD) {
    status = 'due-soon'
  } else {
    status = 'ok'
  }

  return {
    status,
    progress,
    triggers,
    leadingTrigger,
    dueAt,
    printerRequested,
    lastCompletedAt: completion?.completedAt ?? null
  }
}

/** True for statuses that should draw the user's attention on the printers grid. */
export function isMaintenanceAttentionStatus(status: MaintenanceStatus): boolean {
  return status === 'due' || status === 'due-soon'
}
