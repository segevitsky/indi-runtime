import { describe, it, expect } from 'vitest';
import { learnSchema, isPrimitive, isObjectSchema, isArraySchema } from './learner.ts';
import type { SchemaArray, SchemaObject } from '../types.ts';

describe('Schema Learner', () => {
  describe('learns schema from simple flat object', () => {
    it('should learn schema from object with string, number, and email fields', () => {
      const response = { id: 1, name: 'John', email: 'john@test.com' };
      const schema = learnSchema(response);

      expect(schema).toEqual({
        id: 'number',
        name: 'string',
        email: 'string',
      });
    });

    it('should learn schema with boolean fields', () => {
      const response = { id: 1, active: true, verified: false };
      const schema = learnSchema(response);

      expect(schema).toEqual({
        id: 'number',
        active: 'boolean',
        verified: 'boolean',
      });
    });

    it('should learn schema with mixed primitive types', () => {
      const response = {
        count: 42,
        label: 'items',
        enabled: true,
      };
      const schema = learnSchema(response);

      expect(schema).toEqual({
        count: 'number',
        label: 'string',
        enabled: 'boolean',
      });
    });
  });

  describe('learns schema from nested object', () => {
    it('should capture nested structure', () => {
      const response = {
        user: {
          id: 1,
          profile: {
            age: 30,
          },
        },
      };
      const schema = learnSchema(response);

      expect(schema).toEqual({
        user: {
          id: 'number',
          profile: {
            age: 'number',
          },
        },
      });
    });

    it('should handle deeply nested objects', () => {
      const response = {
        level1: {
          level2: {
            level3: {
              level4: {
                value: 'deep',
              },
            },
          },
        },
      };
      const schema = learnSchema(response);

      expect(schema).toEqual({
        level1: {
          level2: {
            level3: {
              level4: {
                value: 'string',
              },
            },
          },
        },
      });
    });

    it('should handle multiple nested branches', () => {
      const response = {
        user: {
          name: 'John',
          age: 30,
        },
        metadata: {
          created: 'date-string',
          version: 2,
        },
      };
      const schema = learnSchema(response);

      expect(schema).toEqual({
        user: {
          name: 'string',
          age: 'number',
        },
        metadata: {
          created: 'string',
          version: 'number',
        },
      });
    });
  });

  describe('learns schema from arrays', () => {
    it('should capture array item structure for objects', () => {
      const response = {
        users: [{ id: 1, name: 'John' }],
      };
      const schema = learnSchema(response) as SchemaObject;

      expect(schema.users).toEqual({
        type: 'array',
        items: {
          id: 'number',
          name: 'string',
        },
      });
    });

    it('should handle array of primitives', () => {
      const response = {
        tags: ['red', 'green', 'blue'],
      };
      const schema = learnSchema(response) as SchemaObject;

      expect(schema.tags).toEqual({
        type: 'array',
        items: 'string',
      });
    });

    it('should handle array of numbers', () => {
      const response = {
        scores: [95, 87, 92, 78],
      };
      const schema = learnSchema(response) as SchemaObject;

      expect(schema.scores).toEqual({
        type: 'array',
        items: 'number',
      });
    });

    it('should handle nested arrays', () => {
      const response = {
        matrix: [[1, 2], [3, 4]],
      };
      const schema = learnSchema(response) as SchemaObject;

      expect(schema.matrix).toEqual({
        type: 'array',
        items: {
          type: 'array',
          items: 'number',
        },
      });
    });

    it('should handle array of objects with nested arrays', () => {
      const response = {
        users: [
          {
            id: 1,
            roles: ['admin', 'user'],
          },
        ],
      };
      const schema = learnSchema(response) as SchemaObject;

      expect(schema.users).toEqual({
        type: 'array',
        items: {
          id: 'number',
          roles: {
            type: 'array',
            items: 'string',
          },
        },
      });
    });
  });

  describe('handles null values', () => {
    it('should record null as "null"', () => {
      const response = { id: 1, middleName: null };
      const schema = learnSchema(response);

      expect(schema).toEqual({
        id: 'number',
        middleName: 'null',
      });
    });

    it('should handle multiple null fields', () => {
      const response = {
        name: 'John',
        nickname: null,
        suffix: null,
      };
      const schema = learnSchema(response);

      expect(schema).toEqual({
        name: 'string',
        nickname: 'null',
        suffix: 'null',
      });
    });

    it('should handle null in nested objects', () => {
      const response = {
        user: {
          name: 'John',
          avatar: null,
        },
      };
      const schema = learnSchema(response);

      expect(schema).toEqual({
        user: {
          name: 'string',
          avatar: 'null',
        },
      });
    });
  });

  describe('handles empty arrays', () => {
    it('should record empty array with null items', () => {
      const response = { items: [] };
      const schema = learnSchema(response) as SchemaObject;

      expect(schema.items).toEqual({
        type: 'array',
        items: null,
      });
    });

    it('should handle multiple empty arrays', () => {
      const response = {
        users: [],
        posts: [],
        comments: [],
      };
      const schema = learnSchema(response) as SchemaObject;

      expect(schema.users).toEqual({ type: 'array', items: null });
      expect(schema.posts).toEqual({ type: 'array', items: null });
      expect(schema.comments).toEqual({ type: 'array', items: null });
    });
  });

  describe('handles mixed types in arrays', () => {
    it('should capture mixed primitive types', () => {
      const response = { data: [1, 'two', true] };
      const schema = learnSchema(response) as SchemaObject;

      const arraySchema = schema.data as SchemaArray;
      expect(arraySchema.type).toBe('array');
      expect(Array.isArray(arraySchema.items)).toBe(true);
      expect(arraySchema.items).toContain('number');
      expect(arraySchema.items).toContain('string');
      expect(arraySchema.items).toContain('boolean');
    });

    it('should capture mixed types including null', () => {
      const response = { values: [1, null, 'text'] };
      const schema = learnSchema(response) as SchemaObject;

      const arraySchema = schema.values as SchemaArray;
      expect(arraySchema.type).toBe('array');
      expect(Array.isArray(arraySchema.items)).toBe(true);
      expect(arraySchema.items).toContain('number');
      expect(arraySchema.items).toContain('null');
      expect(arraySchema.items).toContain('string');
    });

    it('should dedupe same types in mixed arrays', () => {
      const response = { data: [1, 2, 'a', 'b', 3] };
      const schema = learnSchema(response) as SchemaObject;

      const arraySchema = schema.data as SchemaArray;
      expect(arraySchema.type).toBe('array');
      expect(Array.isArray(arraySchema.items)).toBe(true);
      expect(arraySchema.items).toHaveLength(2);
      expect(arraySchema.items).toContain('number');
      expect(arraySchema.items).toContain('string');
    });
  });

  describe('primitive values at root', () => {
    it('should handle string at root', () => {
      expect(learnSchema('hello')).toBe('string');
    });

    it('should handle number at root', () => {
      expect(learnSchema(42)).toBe('number');
    });

    it('should handle boolean at root', () => {
      expect(learnSchema(true)).toBe('boolean');
    });

    it('should handle null at root', () => {
      expect(learnSchema(null)).toBe('null');
    });

    it('should handle undefined at root', () => {
      expect(learnSchema(undefined)).toBe('undefined');
    });

    it('should handle array at root', () => {
      const schema = learnSchema([1, 2, 3]) as SchemaArray;
      expect(schema.type).toBe('array');
      expect(schema.items).toBe('number');
    });
  });

  describe('helper functions', () => {
    it('isPrimitive should identify primitive types', () => {
      expect(isPrimitive('string')).toBe(true);
      expect(isPrimitive('number')).toBe(true);
      expect(isPrimitive('boolean')).toBe(true);
      expect(isPrimitive('null')).toBe(true);
      expect(isPrimitive({ id: 'number' })).toBe(false);
      expect(isPrimitive({ type: 'array', items: 'string' })).toBe(false);
    });

    it('isObjectSchema should identify object schemas', () => {
      expect(isObjectSchema({ id: 'number', name: 'string' })).toBe(true);
      expect(isObjectSchema({ nested: { value: 'number' } })).toBe(true);
      expect(isObjectSchema('string')).toBe(false);
      expect(isObjectSchema({ type: 'array', items: 'string' })).toBe(false);
    });

    it('isArraySchema should identify array schemas', () => {
      expect(isArraySchema({ type: 'array', items: 'string' })).toBe(true);
      expect(isArraySchema({ type: 'array', items: null })).toBe(true);
      expect(isArraySchema({ id: 'number' })).toBe(false);
      expect(isArraySchema('string')).toBe(false);
    });
  });

  describe('real-world API response examples', () => {
    it('should handle typical user API response', () => {
      const response = {
        id: 1,
        name: 'Leanne Graham',
        username: 'Bret',
        email: 'Sincere@april.biz',
        address: {
          street: 'Kulas Light',
          suite: 'Apt. 556',
          city: 'Gwenborough',
          zipcode: '92998-3874',
          geo: {
            lat: '-37.3159',
            lng: '81.1496',
          },
        },
        phone: '1-770-736-8031 x56442',
        website: 'hildegard.org',
        company: {
          name: 'Romaguera-Crona',
          catchPhrase: 'Multi-layered client-server neural-net',
          bs: 'harness real-time e-markets',
        },
      };

      const schema = learnSchema(response);

      expect(schema).toEqual({
        id: 'number',
        name: 'string',
        username: 'string',
        email: 'string',
        address: {
          street: 'string',
          suite: 'string',
          city: 'string',
          zipcode: 'string',
          geo: {
            lat: 'string',
            lng: 'string',
          },
        },
        phone: 'string',
        website: 'string',
        company: {
          name: 'string',
          catchPhrase: 'string',
          bs: 'string',
        },
      });
    });

    it('should handle typical posts list response', () => {
      const response = [
        {
          userId: 1,
          id: 1,
          title: 'Post title',
          body: 'Post body content',
        },
        {
          userId: 1,
          id: 2,
          title: 'Another post',
          body: 'More content',
        },
      ];

      const schema = learnSchema(response) as SchemaArray;

      expect(schema.type).toBe('array');
      expect(schema.items).toEqual({
        userId: 'number',
        id: 'number',
        title: 'string',
        body: 'string',
      });
    });
  });
});
