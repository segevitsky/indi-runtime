import type { SchemaType, SchemaObject, SchemaArray, PrimitiveType } from '../types.ts';

export function learnSchema(value: unknown): SchemaType {
  if (value === null) {
    return 'null';
  }

  if (value === undefined) {
    return 'undefined';
  }

  const type = typeof value;

  if (type === 'string') {
    return 'string';
  }

  if (type === 'number') {
    return 'number';
  }

  if (type === 'boolean') {
    return 'boolean';
  }

  if (Array.isArray(value)) {
    return learnArraySchema(value);
  }

  if (type === 'object') {
    return learnObjectSchema(value as Record<string, unknown>);
  }

  // Fallback for functions, symbols, etc.
  return 'undefined';
}

function learnObjectSchema(obj: Record<string, unknown>): SchemaObject {
  const schema: SchemaObject = {};

  for (const key of Object.keys(obj)) {
    schema[key] = learnSchema(obj[key]);
  }

  return schema;
}

function learnArraySchema(arr: unknown[]): SchemaArray {
  if (arr.length === 0) {
    return { type: 'array', items: null };
  }

  const itemSchemas = arr.map((item) => learnSchema(item));

  // Check if all items have the same type
  if (allSameType(itemSchemas)) {
    return { type: 'array', items: itemSchemas[0] };
  }

  // Mixed types - store all unique schemas
  return { type: 'array', items: dedupeSchemas(itemSchemas) };
}

function allSameType(schemas: SchemaType[]): boolean {
  if (schemas.length <= 1) {
    return true;
  }

  const first = schemas[0];
  return schemas.every((s) => schemasEqual(s, first));
}

function schemasEqual(a: SchemaType, b: SchemaType): boolean {
  // Primitive comparison
  if (typeof a === 'string' && typeof b === 'string') {
    return a === b;
  }

  // Both must be objects or arrays
  if (typeof a === 'string' || typeof b === 'string') {
    return false;
  }

  // Array comparison
  if (isSchemaArray(a) && isSchemaArray(b)) {
    if (a.items === null && b.items === null) {
      return true;
    }
    if (a.items === null || b.items === null) {
      return false;
    }
    if (Array.isArray(a.items) && Array.isArray(b.items)) {
      if (a.items.length !== b.items.length) {
        return false;
      }
      return a.items.every((item, i) =>
        schemasEqual(item, (b.items as SchemaType[])[i])
      );
    }
    if (!Array.isArray(a.items) && !Array.isArray(b.items)) {
      return schemasEqual(a.items, b.items);
    }
    return false;
  }

  // Object comparison
  if (!isSchemaArray(a) && !isSchemaArray(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);

    if (keysA.length !== keysB.length) {
      return false;
    }

    return keysA.every(
      (key) => key in b && schemasEqual(a[key], (b as SchemaObject)[key])
    );
  }

  return false;
}

function isSchemaArray(schema: SchemaType): schema is SchemaArray {
  return (
    typeof schema === 'object' &&
    schema !== null &&
    'type' in schema &&
    schema.type === 'array'
  );
}

function dedupeSchemas(schemas: SchemaType[]): SchemaType[] {
  const unique: SchemaType[] = [];

  for (const schema of schemas) {
    if (!unique.some((u) => schemasEqual(u, schema))) {
      unique.push(schema);
    }
  }

  return unique;
}

// Helper to check if a schema is a primitive type
export function isPrimitive(schema: SchemaType): schema is PrimitiveType {
  return typeof schema === 'string';
}

// Helper to check if a schema is an object schema
export function isObjectSchema(schema: SchemaType): schema is SchemaObject {
  return typeof schema === 'object' && !isSchemaArray(schema);
}

// Helper to check if a schema is an array schema
export function isArraySchema(schema: SchemaType): schema is SchemaArray {
  return isSchemaArray(schema);
}
