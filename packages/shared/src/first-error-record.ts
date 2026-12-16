import { z } from 'zod'

/**
 * A string-keyed record that stops checking at its first bad entry.
 *
 * One bad entry is enough to refuse the record and to say why. Otherwise it behaves like `z.record`,
 * including applying the value schema's own transforms.
 */
export function firstErrorRecord<Value extends z.ZodTypeAny>(
  keySchema: z.ZodType<string>,
  valueSchema: Value
): z.ZodType<Record<string, z.output<Value>>, z.ZodTypeDef, Record<string, z.input<Value>>> {
  return z.record(z.string(), z.unknown()).transform((source, context) => {
    const result: Record<string, z.output<Value>> = {}
    for (const [key, value] of Object.entries(source)) {
      const parsedKey = keySchema.safeParse(key)
      const parsedValue = parsedKey.success ? valueSchema.safeParse(value) : null
      const failure = parsedKey.success ? parsedValue : parsedKey
      if (failure?.success === false) {
        for (const issue of failure.error.issues) context.addIssue({ ...issue, path: [key, ...issue.path] })
        return z.NEVER
      }
      if (parsedKey.success && parsedValue?.success) result[parsedKey.data] = parsedValue.data as z.output<Value>
    }
    return result
  }) as unknown as z.ZodType<Record<string, z.output<Value>>, z.ZodTypeDef, Record<string, z.input<Value>>>
}
