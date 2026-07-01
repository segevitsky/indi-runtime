import type { ConfidenceSchema, Violation, PrimitiveType } from '../types.ts';

type ValueType = PrimitiveType | 'object' | 'array';

export interface ConfidenceValidationResult {
  valid: boolean;
  violations: Violation[];
}

export function validateWithConfidence(
  response: unknown,
  schema: ConfidenceSchema
): ConfidenceValidationResult {
  const violations: Violation[] = [];

  if (!schema.isLocked) {
    // Still in learning phase - no validation
    return { valid: true, violations: [] };
  }

  if (response === null || response === undefined) {
    return { valid: true, violations: [] };
  }

  if (typeof response !== 'object' || Array.isArray(response)) {
    // Root is not an object - skip validation
    return { valid: true, violations: [] };
  }

  validateObject(response as Record<string, unknown>, schema, '', violations);

  return {
    valid: violations.length === 0,
    violations,
  };
}

function validateObject(
  obj: Record<string, unknown>,
  schema: ConfidenceSchema,
  path: string,
  violations: Violation[]
): void {
  const actualKeys = new Set(Object.keys(obj));

  // Check for missing required fields
  for (const [key, field] of schema.fields) {
    const fieldPath = path ? `${path}.${key}` : key;

    if (!actualKeys.has(key)) {
      // Field is missing
      if (field.requirement === 'required') {
        violations.push({
          type: 'missing_field',
          path: fieldPath,
          message: `Required field '${fieldPath}' is missing (appeared in ${((field.confidence || 0) * 100).toFixed(0)}% of learned responses)`,
          expected: Array.from(field.types).join(' | '),
          actual: undefined,
        });
      }
      // Optional fields missing = no violation
      continue;
    }

    const value = obj[key];
    const actualType = getValueType(value);

    // Check for type mismatch (applies to both required and optional)
    if (!field.types.has(actualType)) {
      violations.push({
        type: 'type_mismatch',
        path: fieldPath,
        message: `Type mismatch at '${fieldPath}': expected ${Array.from(field.types).join(' | ')}, got ${actualType}`,
        expected: Array.from(field.types),
        actual: actualType,
      });
    }

    // Validate nested objects
    if (actualType === 'object' && field.children && field.children.isLocked) {
      validateObject(
        value as Record<string, unknown>,
        field.children,
        fieldPath,
        violations
      );
    }

    // Validate array items
    if (actualType === 'array' && field.arrayItemSchema && field.arrayItemSchema.isLocked) {
      const arr = value as unknown[];
      for (let i = 0; i < arr.length; i++) {
        const item = arr[i];
        if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
          validateObject(
            item as Record<string, unknown>,
            field.arrayItemSchema,
            `${fieldPath}[${i}]`,
            violations
          );
        }
      }
    }

    // Remove from set to track what we've checked
    actualKeys.delete(key);
  }

  // Check for schema drift (new fields not seen during learning)
  for (const key of actualKeys) {
    const fieldPath = path ? `${path}.${key}` : key;
    violations.push({
      type: 'schema_drift',
      path: fieldPath,
      message: `New field '${fieldPath}' was not seen during learning phase`,
      expected: undefined,
      actual: getValueType(obj[key]),
    });
  }
}

function getValueType(value: unknown): ValueType {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) return 'array';
  const t = typeof value;
  if (t === 'object') return 'object';
  return t as PrimitiveType;
}
