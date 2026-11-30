/**
 * Wire schema for {@link LocalizedText}: catalog text sent between the API and the web, so a client
 * renders it in the reader's language. Values may be numbers, strings, nested texts or lists of them,
 * as `renderText` accepts.
 */
import { z } from 'zod'
import type { LocalizedText, MessageParam } from './catalogs.js'

const messageParamSchema: z.ZodType<MessageParam> = z.lazy(() =>
  z.union([z.string(), z.number(), localizedTextSchema, z.array(localizedTextSchema)])
)

export const localizedTextSchema: z.ZodType<LocalizedText> = z.object({
  key: z.string().min(1),
  params: z.record(z.string(), messageParamSchema).optional()
})
