/**
 * A translated sentence with inline markup, such as a bold name or a link inside running text, so
 * a sentence is never assembled from translated fragments a translator cannot reorder.
 *
 * The catalog text marks the styled runs with tags named by the caller:
 * `"Uninstalling <strong>{{name}}</strong> will deactivate it."` with
 * `tags={{ strong: (children) => <strong>{children}</strong> }}`. Tags are found in the catalog
 * template before any value is inserted, so a value (a printer or file name containing `<b>`) is
 * always plain text and never becomes markup. A tag the caller did not supply is shown as its
 * plain inner text. Tags do not nest.
 */
import { Fragment } from 'react'
import { useTranslation } from 'react-i18next'
import { richTextParts, type RichTextTag } from './richTextParts'

export type { RichTextTag } from './richTextParts'

export interface RichTextProps {
  /** The catalog key. Named `i18nKey` so `check:l10n` sees it as a key. */
  i18nKey: string
  values?: Record<string, string | number>
  tags: Record<string, RichTextTag>
}

/** A translated sentence with inline markup (see the module comment). */
export function RichText({ i18nKey, values = {}, tags }: RichTextProps) {
  const { t } = useTranslation()
  // The raw template, plural form chosen by `count`, with nothing inserted yet.
  const template = t(i18nKey, { ...values, skipInterpolation: true }) as string
  return (
    <>
      {richTextParts(template, values, tags).map((part, index) => (
        <Fragment key={index}>{part}</Fragment>
      ))}
    </>
  )
}
