import type { SchemaType, SchemaObject, SchemaArray, Violation } from '../types.ts';
import { learnSchema, isArraySchema, isObjectSchema, isPrimitive } from './learner.ts';

export interface ValidationContext {
  maxResponseTime?: number;
  expectedStatus?: number[];
}

export interface ValidationResult {
  valid: boolean;
  violations: Violation[];
}

export function validate(
  response: unknown,
  schema: SchemaType,
  _context: ValidationContext = {}
): ValidationResult {
  const violations: Violation[] = [];

  validateValue(response, schema, '', violations);

  return {
    valid: violations.length === 0,
    violations,
  };
}

export function validateResponseTime(
  actualTime: number,
  maxTime: number
): Violation | null {
  if (actualTime > maxTime) {
    return {
      type: 'slow_response',
      path: '',
      message: `Response time ${actualTime.toFixed(0)}ms exceeded maximum ${maxTime}ms`,
      expected: maxTime,
      actual: actualTime,
    };
  }
  return null;
}

export function validateStatus(
  actualStatus: number,
  expectedStatuses: number[]
): Violation | null {
  if (!expectedStatuses.includes(actualStatus)) {
    return {
      type: 'unexpected_status',
      path: '',
      message: `Status ${actualStatus} not in expected statuses [${expectedStatuses.join(', ')}]`,
      expected: expectedStatuses,
      actual: actualStatus,
    };
  }
  return null;
}

function validateValue(
  value: unknown,
  schema: SchemaType,
  path: string,
  violations: Violation[]
): void {
  // Handle primitive schemas
  if (isPrimitive(schema)) {
    validatePrimitive(value, schema, path, violations);
    return;
  }

  // Handle array schemas
  if (isArraySchema(schema)) {
    validateArray(value, schema, path, violations);
    return;
  }

  // Handle object schemas
  if (isObjectSchema(schema)) {
    validateObject(value, schema, path, violations);
    return;
  }
}

function validatePrimitive(
  value: unknown,
  expectedType: string,
  path: string,
  violations: Violation[]
): void {
  const actualType = getValueType(value);

  if (actualType !== expectedType) {
    violations.push({
      type: 'type_mismatch',
      path: path || '(root)',
      message: `Expected ${expectedType} but got ${actualType}${path ? ` at '${path}'` : ''}`,
      expected: expectedType,
      actual: actualType,
    });
  }
}

function validateArray(
  value: unknown,
  schema: SchemaArray,
  path: string,
  violations: Violation[]
): void {
  if (!Array.isArray(value)) {
    violations.push({
      type: 'type_mismatch',
      path: path || '(root)',
      message: `Expected array but got ${getValueType(value)}${path ? ` at '${path}'` : ''}`,
      expected: 'array',
      actual: getValueType(value),
    });
    return;
  }

  // If schema has no item type info (empty array learned), skip item validation
  if (schema.items === null) {
    return;
  }

  // Validate each item
  for (let i = 0; i < value.length; i++) {
    const itemPath = path ? `${path}[${i}]` : `[${i}]`;
    const item = value[i];

    if (Array.isArray(schema.items)) {
      // Mixed types - item must match one of the schemas
      const itemType = learnSchema(item);
      const matches = schema.items.some((s) => schemasMatch(itemType, s));

      if (!matches) {
        violations.push({
          type: 'type_mismatch',
          path: itemPath,
          message: `Item at '${itemPath}' doesn't match any expected type`,
          expected: schema.items,
          actual: itemType,
        });
      }
    } else {
      // Single type - all items must match
      validateValue(item, schema.items, itemPath, violations);
    }
  }
}

function validateObject(
  value: unknown,
  schema: SchemaObject,
  path: string,
  violations: Violation[]
): void {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    violations.push({
      type: 'type_mismatch',
      path: path || '(root)',
      message: `Expected object but got ${getValueType(value)}${path ? ` at '${path}'` : ''}`,
      expected: 'object',
      actual: getValueType(value),
    });
    return;
  }

  const obj = value as Record<string, unknown>;
  const schemaKeys = Object.keys(schema);
  const actualKeys = Object.keys(obj);

  // Check for missing fields
  for (const key of schemaKeys) {
    if (!(key in obj)) {
      const fieldPath = path ? `${path}.${key}` : key;
      violations.push({
        type: 'missing_field',
        path: fieldPath,
        message: `Missing field '${fieldPath}'`,
        expected: schema[key],
        actual: undefined,
      });
    }
  }

  // Check for new fields (schema drift)
  for (const key of actualKeys) {
    if (!(key in schema)) {
      const fieldPath = path ? `${path}.${key}` : key;
      violations.push({
        type: 'schema_drift',
        path: fieldPath,
        message: `New field '${fieldPath}' not in expected schema`,
        expected: undefined,
        actual: learnSchema(obj[key]),
      });
    }
  }

  // Validate existing fields
  for (const key of schemaKeys) {
    if (key in obj) {
      const fieldPath = path ? `${path}.${key}` : key;
      validateValue(obj[key], schema[key], fieldPath, violations);
    }
  }
}

function getValueType(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function schemasMatch(actual: SchemaType, expected: SchemaType): boolean {
  // Primitive comparison
  if (isPrimitive(actual) && isPrimitive(expected)) {
    return actual === expected;
  }

  // Both arrays
  if (isArraySchema(actual) && isArraySchema(expected)) {
    if (actual.items === null || expected.items === null) {
      return true; // Empty array matches any array schema
    }
    // Simplified: just check if both are arrays
    return true;
  }

  // Both objects
  if (isObjectSchema(actual) && isObjectSchema(expected)) {
    const actualKeys = Object.keys(actual);
    const expectedKeys = Object.keys(expected);

    if (actualKeys.length !== expectedKeys.length) {
      return false;
    }

    return actualKeys.every(
      (key) =>
        key in expected && schemasMatch(actual[key], expected[key])
    );
  }

  return false;
}
