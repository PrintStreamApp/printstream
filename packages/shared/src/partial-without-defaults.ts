/**
 * Owns turning a request or record schema into one where every field may be left out.
 *
 * Callers rely on "left out" surviving the parse: a re-print replays the options its job recorded
 * only for the fields the request did not name, and a job shows only the options it recorded.
 */
import { z } from 'zod'

/** Each field of `Shape`, optional and without its default. */
type PartialWithoutDefaultsShape<Shape extends z.ZodRawShape> = {
  [Key in keyof Shape]: z.ZodOptional<Shape[Key] extends z.ZodDefault<infer Inner> ? Inner : Shape[Key]>
}

/**
 * Makes every field of an object schema optional, so that a field left out stays left out.
 *
 * `schema.partial()` keeps each field's default and fills it in, which would turn "not recorded" or
 * "not changed" into a value nobody chose. Only a field's outermost default is removed; one nested
 * deeper, under `.nullable()` for example, would still fill in.
 */
export function partialWithoutDefaults<Shape extends z.ZodRawShape>(
  schema: z.ZodObject<Shape>
): z.ZodObject<PartialWithoutDefaultsShape<Shape>> {
  const fields = Object.entries(schema.shape).map(([key, field]) => {
    const withoutDefault = field instanceof z.ZodDefault ? field.unwrap() : field
    return [key, z.optional(withoutDefault)]
  })
  return z.object(Object.fromEntries(fields)) as unknown as z.ZodObject<PartialWithoutDefaultsShape<Shape>>
}
