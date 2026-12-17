// The names under which schemas appear in the generated JSON Schema documents (`$defs`), so that a
// client in another language gets one named type for each message and each shared object.
import { z } from 'zod';

/** Every named schema of the protocol. The JSON Schema export reads the names from here. */
export const schemaNames = z.registry<{ id: string }>();

/** Gives `schema` its name in the generated documents. */
export function named<S extends z.ZodType>(id: string, schema: S): S {
  schemaNames.add(schema, { id });
  return schema;
}
