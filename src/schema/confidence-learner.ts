import type {
  ConfidenceSchema,
  ConfidenceField,
  PrimitiveType,
} from '../types.ts';

export const DEFAULT_LEARNING_PERIOD = 20;
export const DEFAULT_REQUIRED_THRESHOLD = 0.95;

export function createEmptySchema(): ConfidenceSchema {
  return {
    fields: new Map(),
    totalObservations: 0,
    isLocked: false,
  };
}

export function observeResponse(
  schema: ConfidenceSchema,
  response: unknown,
  learningPeriod: number,
  requiredThreshold: number
): { schema: ConfidenceSchema; justLocked: boolean } {
  if (schema.isLocked) {
    return { schema, justLocked: false };
  }

  const newSchema = observeValue(schema, response, '');
  newSchema.totalObservations++;

  // Check if learning period is complete
  if (newSchema.totalObservations >= learningPeriod) {
    lockSchema(newSchema, requiredThreshold);
    return { schema: newSchema, justLocked: true };
  }

  return { schema: newSchema, justLocked: false };
}

function observeValue(
  schema: ConfidenceSchema,
  value: unknown,
  _path: string
): ConfidenceSchema {
  if (value === null || value === undefined) {
    return schema;
  }

  if (typeof value !== 'object') {
    return schema;
  }

  if (Array.isArray(value)) {
    // Observe array items
    for (const item of value) {
      if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
        observeObject(schema, item as Record<string, unknown>);
      }
    }
    return schema;
  }

  // It's an object
  observeObject(schema, value as Record<string, unknown>);
  return schema;
}

function observeObject(
  schema: ConfidenceSchema,
  obj: Record<string, unknown>
): void {
  for (const [key, value] of Object.entries(obj)) {
    observeField(schema, key, value);
  }
}

function observeField(
  schema: ConfidenceSchema,
  key: string,
  value: unknown
): void {
  let field = schema.fields.get(key);

  if (!field) {
    field = {
      types: new Set(),
      appearances: 0,
    };
    schema.fields.set(key, field);
  }

  field.appearances++;
  const valueType = getValueType(value);
  field.types.add(valueType);

  // Handle nested objects
  if (valueType === 'object' && value !== null) {
    if (!field.children) {
      field.children = createEmptySchema();
    }
    observeObject(field.children, value as Record<string, unknown>);
    field.children.totalObservations++;
  }

  // Handle arrays of objects
  if (valueType === 'array' && Array.isArray(value)) {
    for (const item of value) {
      if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
        if (!field.arrayItemSchema) {
          field.arrayItemSchema = createEmptySchema();
        }
        observeObject(field.arrayItemSchema, item as Record<string, unknown>);
        field.arrayItemSchema.totalObservations++;
      }
    }
  }
}

function getValueType(value: unknown): PrimitiveType | 'object' | 'array' {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) return 'array';
  const t = typeof value;
  if (t === 'object') return 'object';
  return t as PrimitiveType;
}

function lockSchema(schema: ConfidenceSchema, requiredThreshold: number): void {
  schema.isLocked = true;
  let requiredCount = 0;
  let optionalCount = 0;

  for (const [_key, field] of schema.fields) {
    const confidence = field.appearances / schema.totalObservations;
    field.confidence = confidence;
    field.requirement = confidence >= requiredThreshold ? 'required' : 'optional';

    if (field.requirement === 'required') {
      requiredCount++;
    } else {
      optionalCount++;
    }

    // Lock nested schemas
    if (field.children && field.children.totalObservations > 0) {
      lockSchema(field.children, requiredThreshold);
    }
    if (field.arrayItemSchema && field.arrayItemSchema.totalObservations > 0) {
      lockSchema(field.arrayItemSchema, requiredThreshold);
    }
  }

  schema.requiredFieldCount = requiredCount;
  schema.optionalFieldCount = optionalCount;
}

export function getSchemaStats(schema: ConfidenceSchema): {
  requiredFields: string[];
  optionalFields: string[];
} {
  const requiredFields: string[] = [];
  const optionalFields: string[] = [];

  for (const [key, field] of schema.fields) {
    if (field.requirement === 'required') {
      requiredFields.push(key);
    } else if (field.requirement === 'optional') {
      optionalFields.push(key);
    }
  }

  return { requiredFields, optionalFields };
}

export function getFieldInfo(
  schema: ConfidenceSchema,
  path: string
): ConfidenceField | null {
  const parts = path.split('.');
  let currentSchema = schema;
  let field: ConfidenceField | undefined;

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    field = currentSchema.fields.get(part);

    if (!field) {
      return null;
    }

    // Navigate into nested schema if not the last part
    if (i < parts.length - 1) {
      if (field.children) {
        currentSchema = field.children;
      } else {
        return null;
      }
    }
  }

  return field || null;
}
