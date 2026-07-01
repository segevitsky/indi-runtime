import { describe, it, expect } from 'vitest';
import {
  createEmptySchema,
  observeResponse,
  getSchemaStats,
  DEFAULT_LEARNING_PERIOD,
  DEFAULT_REQUIRED_THRESHOLD,
} from './confidence-learner.ts';

describe('Confidence-based Schema Learner', () => {
  describe('createEmptySchema', () => {
    it('should create an empty schema', () => {
      const schema = createEmptySchema();
      expect(schema.fields.size).toBe(0);
      expect(schema.totalObservations).toBe(0);
      expect(schema.isLocked).toBe(false);
    });
  });

  describe('observeResponse', () => {
    it('should increment totalObservations', () => {
      let schema = createEmptySchema();
      const result = observeResponse(schema, { id: 1 }, 20, 0.95);
      expect(result.schema.totalObservations).toBe(1);
    });

    it('should track field appearances', () => {
      let schema = createEmptySchema();

      // Observe 3 responses with "id" field
      for (let i = 0; i < 3; i++) {
        const result = observeResponse(schema, { id: i }, 20, 0.95);
        schema = result.schema;
      }

      const idField = schema.fields.get('id');
      expect(idField).toBeDefined();
      expect(idField!.appearances).toBe(3);
    });

    it('should track multiple field types', () => {
      let schema = createEmptySchema();

      // First response: id is number
      let result = observeResponse(schema, { id: 1 }, 20, 0.95);
      schema = result.schema;

      // Second response: id is string (type change)
      result = observeResponse(schema, { id: 'abc' }, 20, 0.95);
      schema = result.schema;

      const idField = schema.fields.get('id');
      expect(idField!.types.has('number')).toBe(true);
      expect(idField!.types.has('string')).toBe(true);
    });

    it('should not lock schema before learning period completes', () => {
      let schema = createEmptySchema();

      for (let i = 0; i < 19; i++) {
        const result = observeResponse(schema, { id: i }, 20, 0.95);
        schema = result.schema;
        expect(result.justLocked).toBe(false);
      }

      expect(schema.isLocked).toBe(false);
    });

    it('should lock schema when learning period completes', () => {
      let schema = createEmptySchema();

      for (let i = 0; i < 19; i++) {
        const result = observeResponse(schema, { id: i }, 20, 0.95);
        schema = result.schema;
      }

      // 20th response should lock
      const result = observeResponse(schema, { id: 20 }, 20, 0.95);
      expect(result.justLocked).toBe(true);
      expect(result.schema.isLocked).toBe(true);
    });

    it('should not modify locked schema', () => {
      let schema = createEmptySchema();

      // Complete learning period
      for (let i = 0; i < 20; i++) {
        const result = observeResponse(schema, { id: i }, 20, 0.95);
        schema = result.schema;
      }

      const fieldCountBefore = schema.fields.size;

      // Try to observe new response with new field
      const result = observeResponse(schema, { id: 21, newField: 'test' }, 20, 0.95);

      expect(result.justLocked).toBe(false);
      expect(result.schema.fields.size).toBe(fieldCountBefore);
    });
  });

  describe('field confidence and requirements', () => {
    it('should mark fields appearing 95%+ as required', () => {
      let schema = createEmptySchema();

      // All 20 responses have "id" field
      for (let i = 0; i < 20; i++) {
        const result = observeResponse(schema, { id: i }, 20, 0.95);
        schema = result.schema;
      }

      const idField = schema.fields.get('id');
      expect(idField!.requirement).toBe('required');
      expect(idField!.confidence).toBe(1.0); // 20/20 = 100%
    });

    it('should mark fields appearing below 95% as optional', () => {
      let schema = createEmptySchema();

      // 19 responses have "id", only 10 have "nickname"
      for (let i = 0; i < 20; i++) {
        const data: Record<string, unknown> = { id: i };
        if (i < 10) {
          data.nickname = `nick${i}`;
        }
        const result = observeResponse(schema, data, 20, 0.95);
        schema = result.schema;
      }

      const idField = schema.fields.get('id');
      const nicknameField = schema.fields.get('nickname');

      expect(idField!.requirement).toBe('required');
      expect(nicknameField!.requirement).toBe('optional');
      expect(nicknameField!.confidence).toBe(0.5); // 10/20 = 50%
    });

    it('should respect custom requiredThreshold', () => {
      let schema = createEmptySchema();

      // 15 responses have "id" (75%)
      for (let i = 0; i < 20; i++) {
        const data: Record<string, unknown> = i < 15 ? { id: i } : {};
        const result = observeResponse(schema, data, 20, 0.7); // 70% threshold
        schema = result.schema;
      }

      const idField = schema.fields.get('id');
      expect(idField!.requirement).toBe('required'); // 75% >= 70%
    });

    it('should handle edge case at exactly threshold', () => {
      let schema = createEmptySchema();

      // 19 responses have "id" (95%)
      for (let i = 0; i < 20; i++) {
        const data: Record<string, unknown> = i < 19 ? { id: i } : {};
        const result = observeResponse(schema, data, 20, 0.95);
        schema = result.schema;
      }

      const idField = schema.fields.get('id');
      expect(idField!.confidence).toBe(0.95);
      expect(idField!.requirement).toBe('required'); // 95% >= 95%
    });
  });

  describe('nested objects', () => {
    it('should track nested object fields', () => {
      let schema = createEmptySchema();

      for (let i = 0; i < 20; i++) {
        const result = observeResponse(
          schema,
          {
            user: {
              id: i,
              name: `User ${i}`,
            },
          },
          20,
          0.95
        );
        schema = result.schema;
      }

      const userField = schema.fields.get('user');
      expect(userField).toBeDefined();
      expect(userField!.children).toBeDefined();
      expect(userField!.children!.fields.has('id')).toBe(true);
      expect(userField!.children!.fields.has('name')).toBe(true);
    });

    it('should track confidence in nested fields', () => {
      let schema = createEmptySchema();

      for (let i = 0; i < 20; i++) {
        const user: Record<string, unknown> = { id: i };
        if (i < 10) {
          user.middleName = 'Middle';
        }
        const result = observeResponse(schema, { user }, 20, 0.95);
        schema = result.schema;
      }

      const userField = schema.fields.get('user');
      const idField = userField!.children!.fields.get('id');
      const middleNameField = userField!.children!.fields.get('middleName');

      expect(idField!.requirement).toBe('required');
      expect(middleNameField!.requirement).toBe('optional');
    });
  });

  describe('arrays of objects', () => {
    it('should track array item schemas', () => {
      let schema = createEmptySchema();

      for (let i = 0; i < 20; i++) {
        const result = observeResponse(
          schema,
          {
            users: [
              { id: 1, name: 'Alice' },
              { id: 2, name: 'Bob' },
            ],
          },
          20,
          0.95
        );
        schema = result.schema;
      }

      const usersField = schema.fields.get('users');
      expect(usersField).toBeDefined();
      expect(usersField!.arrayItemSchema).toBeDefined();
      expect(usersField!.arrayItemSchema!.fields.has('id')).toBe(true);
      expect(usersField!.arrayItemSchema!.fields.has('name')).toBe(true);
    });
  });

  describe('getSchemaStats', () => {
    it('should return required and optional field lists', () => {
      let schema = createEmptySchema();

      for (let i = 0; i < 20; i++) {
        const data: Record<string, unknown> = { id: i, name: `Name ${i}` };
        if (i < 10) {
          data.optional = 'sometimes';
        }
        const result = observeResponse(schema, data, 20, 0.95);
        schema = result.schema;
      }

      const stats = getSchemaStats(schema);
      expect(stats.requiredFields).toContain('id');
      expect(stats.requiredFields).toContain('name');
      expect(stats.optionalFields).toContain('optional');
    });
  });

  describe('custom learning period', () => {
    it('should lock after custom learning period', () => {
      let schema = createEmptySchema();

      // Custom learning period of 5
      for (let i = 0; i < 4; i++) {
        const result = observeResponse(schema, { id: i }, 5, 0.95);
        schema = result.schema;
        expect(result.justLocked).toBe(false);
      }

      // 5th response should lock
      const result = observeResponse(schema, { id: 5 }, 5, 0.95);
      expect(result.justLocked).toBe(true);
      expect(result.schema.isLocked).toBe(true);
    });

    it('should calculate confidence correctly with custom period', () => {
      let schema = createEmptySchema();

      // 5 responses, "optional" only in 2 (40%)
      for (let i = 0; i < 5; i++) {
        const data: Record<string, unknown> = { id: i };
        if (i < 2) {
          data.optional = 'value';
        }
        const result = observeResponse(schema, data, 5, 0.95);
        schema = result.schema;
      }

      const optionalField = schema.fields.get('optional');
      expect(optionalField!.confidence).toBe(0.4); // 2/5
      expect(optionalField!.requirement).toBe('optional');
    });
  });

  describe('defaults', () => {
    it('should have correct default learning period', () => {
      expect(DEFAULT_LEARNING_PERIOD).toBe(20);
    });

    it('should have correct default required threshold', () => {
      expect(DEFAULT_REQUIRED_THRESHOLD).toBe(0.95);
    });
  });
});
