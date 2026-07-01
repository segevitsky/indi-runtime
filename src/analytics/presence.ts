/**
 * Field-presence projection.
 *
 * Turns a learned confidence schema into per-field presence rates for the insights
 * snapshot. The presence rate is exactly what the learner already tracks:
 * `appearances / totalObservations` (e.g. `phoneNumber: 0.95`).
 *
 * Output is names + types + rates only — never field values — so it carries no PII.
 */
import type { ConfidenceSchema } from '../types.ts';

export interface FieldPresence {
  /** Fraction of observed responses in which this field appeared, 0..1. */
  presence: number;
  /** Observed value types for the field (e.g. ['string'], ['number','null']). */
  types: string[];
  /** Set once the schema is locked. */
  requirement?: 'required' | 'optional';
}

/**
 * Project a (typically locked) schema to `{ fieldName: { presence, types, requirement? } }`.
 * Only top-level fields are projected; nested structure is intentionally omitted to keep the
 * snapshot compact.
 */
export function getFieldPresence(schema: ConfidenceSchema): Record<string, FieldPresence> {
  const result: Record<string, FieldPresence> = {};
  const total = schema.totalObservations;

  for (const [name, field] of schema.fields) {
    result[name] = {
      presence: total > 0 ? field.appearances / total : 0,
      types: Array.from(field.types).sort(),
      ...(field.requirement ? { requirement: field.requirement } : {}),
    };
  }

  return result;
}
