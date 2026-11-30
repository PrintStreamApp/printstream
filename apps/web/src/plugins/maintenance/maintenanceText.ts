/**
 * Shows the maintenance catalog in the reader's language. The API sends each task's title, summary
 * and interval note, and the schedule's label, in English (older clients read those); the shared
 * schedules hold the same wording as catalog text, so a catalog task is looked up by its schedule
 * and key and rendered translated. A custom task keeps the title its user typed, and a schedule or
 * task this build does not know (a newer server) keeps the server's English.
 */
import {
  PRINTER_MAINTENANCE_SCHEDULES,
  text,
  type MaintenancePrinterResponse,
  type MaintenanceTaskDto
} from '@printstream/shared'
import { trText } from '../../localization/i18n'

/** One task with its catalog wording in the shown language. */
function localizeTask(scheduleId: string, task: MaintenanceTaskDto): MaintenanceTaskDto {
  if (task.source === 'custom') return { ...task, summary: trText(text('maintenance.task.custom.summary')) }
  const definition = PRINTER_MAINTENANCE_SCHEDULES[scheduleId]?.tasks.find((candidate) => candidate.key === task.key)
  if (!definition) return task
  return {
    ...task,
    title: trText(definition.title),
    summary: trText(definition.summary),
    // Only where the server still sends a note, so a note a newer server dropped stays dropped.
    intervalNote: task.intervalNote && definition.intervalNote ? trText(definition.intervalNote) : task.intervalNote
  }
}

/** The printer's maintenance response with its schedule label and tasks in the shown language. */
export function localizeMaintenanceResponse(response: MaintenancePrinterResponse | undefined): MaintenancePrinterResponse | undefined {
  if (!response) return response
  const schedule = PRINTER_MAINTENANCE_SCHEDULES[response.schedule.id]
  return {
    ...response,
    schedule: schedule ? { ...response.schedule, label: trText(schedule.label) } : response.schedule,
    tasks: response.tasks.map((task) => localizeTask(response.schedule.id, task))
  }
}
