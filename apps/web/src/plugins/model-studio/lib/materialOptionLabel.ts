/**
 * Row text for a project material in the editor's menus and pickers.
 */
import type { FilamentOption } from '../EditorView'
import { tr } from '../../../localization/i18n'
import { filamentColorDisplayName } from '../../../lib/filamentColor'

/**
 * A project material's row text: "Material 2", plus its name and color name when it has them, in
 * the shown language. Shared by the context menus and the object list's material picker.
 */
export function materialOptionLabel(option: Pick<FilamentOption, 'number' | 'label' | 'colorName'>): string {
  const colorName = filamentColorDisplayName(option.colorName)
  if (option.label && colorName) {
    return tr('editor.material.row-with-label-and-color', { number: option.number, label: option.label, color: colorName })
  }
  if (option.label) return tr('editor.material.row-with-label', { number: option.number, label: option.label })
  if (colorName) return tr('editor.material.row-with-color', { number: option.number, color: colorName })
  return tr('editor.material.row', { number: option.number })
}
