/**
 * How long a printer takes by itself at each filament change: loading, unloading and switching
 * between nozzles. No move in the G-code covers this time, so it has to be worked out.
 *
 * Pure and THREE-free, ported from BambuStudio 02.09.02.65 (`GCodeProcessor::process_filament_change`,
 * `GCodeProcessor.cpp:6125-6195`). What a change costs depends on what is already loaded: a rack or
 * two-nozzle printer loads each filament once and afterwards only switches, while a printer with one
 * nozzle unloads and loads every time.
 *
 * Counterpart: `gcodePreview.ts` feeds it the changes while parsing and turns the counts into seconds
 * with the times from the file's own header.
 */

/** What one or more filament changes make the printer do. */
export interface GcodeChangeWork {
  loads: number
  unloads: number
  /** Switches between extruders, or between hotends on a rack printer. */
  switches: number
}

/** Seconds each kind of work takes. */
export interface GcodeChangeTimes {
  load: number
  unload: number
  switchExtruder: number
}

/** The header's name for each AMS type in its per-type times, by `default_ams_type` (`AmsTimeType`). */
const AMS_TIME_SUFFIXES: Readonly<Record<number, string>> = { 1: 'ams', 2: 'ams_lite', 3: 'n3f_s' }

/**
 * Pick the times a file was estimated with, from its header's values by lower-case key.
 *
 * Mirrors `resolve_ams_load_unload` (`MultiNozzleUtils.cpp:1208`): a profile that names an AMS type
 * (the A2L does) uses that type's load and unload times, and any other the printer's own. Type 0 is
 * the external spool, which loads by hand and takes no time. A time the header lacks counts as 0.
 */
export function gcodeChangeTimes(header: Readonly<Record<string, number>>): GcodeChangeTimes {
  const switchExtruder = header.machine_switch_extruder_time ?? 0
  const amsType = header.default_ams_type ?? -1
  if (amsType === 0) return { load: 0, unload: 0, switchExtruder }

  const suffix = AMS_TIME_SUFFIXES[amsType]
  const loadKey = suffix ? `ams_filament_load_time_${suffix}` : 'machine_load_filament_time'
  const unloadKey = suffix ? `ams_filament_unload_time_${suffix}` : 'machine_unload_filament_time'
  return { load: header[loadKey] ?? 0, unload: header[unloadKey] ?? 0, switchExtruder }
}

/** No work at all. */
export function noChangeWork(): GcodeChangeWork {
  return { loads: 0, unloads: 0, switches: 0 }
}

/** Add one change's work to a running total, in place. */
export function addChangeWork(total: GcodeChangeWork, work: GcodeChangeWork): void {
  total.loads += work.loads
  total.unloads += work.unloads
  total.switches += work.switches
}

/** The seconds an amount of work takes. */
export function changeWorkSeconds(work: GcodeChangeWork, times: GcodeChangeTimes): number {
  return work.loads * times.load + work.unloads * times.unload + work.switches * times.switchExtruder
}

/** Follows which filament sits in which nozzle, to tell what the next change involves. */
export interface GcodeChangeTracker {
  /**
   * Record a filament change and return its work.
   *
   * @param nozzle The nozzle it prints with; any one number stands for the nozzle of a printer with one.
   * @param extruder The extruder that nozzle is on.
   * @param hotendsActAsExtruders The header's `handle_hotend_as_extruder`: the rack printers, whose
   *   hotends stay loaded, so picking another is a switch and not an unload and a load.
   */
  change: (filament: number, nozzle: number, extruder: number, hotendsActAsExtruders: boolean) => GcodeChangeWork
}

/** Start with every nozzle empty, as a print does. */
export function createGcodeChangeTracker(): GcodeChangeTracker {
  const filamentInNozzle = new Map<number, number>()
  const nozzleOnExtruder = new Map<number, number>()
  let currentExtruder: number | null = null

  return {
    change(filament, nozzle, extruder, hotendsActAsExtruders) {
      const work = noChangeWork()
      const previousNozzle = nozzleOnExtruder.get(extruder)
      const nozzleSwitched = previousNozzle !== nozzle
      const extruderSwitched = extruder !== currentExtruder || (hotendsActAsExtruders && nozzleSwitched)
      if (extruderSwitched && currentExtruder !== null) work.switches = 1

      const needsLoading = filamentInNozzle.get(nozzle) !== filament || (nozzleSwitched && !hotendsActAsExtruders)
      if (needsLoading) {
        if (previousNozzle !== undefined && filamentInNozzle.has(previousNozzle)) work.unloads = 1
        work.loads = 1
      }

      filamentInNozzle.set(nozzle, filament)
      nozzleOnExtruder.set(extruder, nozzle)
      currentExtruder = extruder
      return work
    }
  }
}
