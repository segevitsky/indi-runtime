import { describe, it, expect } from 'vitest';
import { validate, validateResponseTime, validateStatus } from './validator.ts';
import { learnSchema } from './learner.ts';
import type { SchemaType } from '../types.ts';

describe('Validation Engine', () => {
  describe('passes when response matches schema', () => {
    it('should return valid when flat object matches', () => {
      const schema = learnSchema({ id: 1, name: 'John' });
      const response = { id: 2, name: 'Jane' };

      const result = validate(response, schema);

      expect(result.valid).toBe(true);
      expect(result.violations).toHaveLength(0);
    });

    it('should return valid when nested object matches', () => {
      const schema = learnSchema({
        user: { id: 1, profile: { age: 30 } },
      });
      const response = {
        user: { id: 2, profile: { age: 25 } },
      };

      const result = validate(response, schema);

      expect(result.valid).toBe(true);
      expect(result.violations).toHaveLength(0);
    });

    it('should return valid when array matches', () => {
      const schema = learnSchema({ items: [{ id: 1 }] });
      const response = { items: [{ id: 2 }, { id: 3 }] };

      const result = validate(response, schema);

      expect(result.valid).toBe(true);
      expect(result.violations).toHaveLength(0);
    });
  });

  describe('detects new field (schema_drift)', () => {
    it('should detect new field in flat object', () => {
      const schema = learnSchema({ id: 1, name: 'John' });
      const response = { id: 2, name: 'Jane', middleName: 'Lee' };

      const result = validate(response, schema);

      expect(result.valid).toBe(false);
      expect(result.violations).toHaveLength(1);
      expect(result.violations[0].type).toBe('schema_drift');
      expect(result.violations[0].path).toBe('middleName');
      expect(result.violations[0].message).toContain('middleName');
    });

    it('should detect new field in nested object', () => {
      const schema = learnSchema({ user: { id: 1 } });
      const response = { user: { id: 2, email: 'test@test.com' } };

      const result = validate(response, schema);

      expect(result.valid).toBe(false);
      expect(result.violations).toHaveLength(1);
      expect(result.violations[0].type).toBe('schema_drift');
      expect(result.violations[0].path).toBe('user.email');
    });

    it('should detect multiple new fields', () => {
      const schema = learnSchema({ id: 1 });
      const response = { id: 2, name: 'Jane', age: 30 };

      const result = validate(response, schema);

      expect(result.valid).toBe(false);
      expect(result.violations).toHaveLength(2);
      expect(result.violations.every((v) => v.type === 'schema_drift')).toBe(true);
    });
  });

  describe('detects missing field (missing_field)', () => {
    it('should detect missing field in flat object', () => {
      const schema = learnSchema({ id: 1, name: 'John', email: 'john@test.com' });
      const response = { id: 2, name: 'Jane' };

      const result = validate(response, schema);

      expect(result.valid).toBe(false);
      expect(result.violations).toHaveLength(1);
      expect(result.violations[0].type).toBe('missing_field');
      expect(result.violations[0].path).toBe('email');
      expect(result.violations[0].message).toContain('email');
    });

    it('should detect missing field in nested object', () => {
      const schema = learnSchema({ user: { id: 1, name: 'John' } });
      const response = { user: { id: 2 } };

      const result = validate(response, schema);

      expect(result.valid).toBe(false);
      expect(result.violations).toHaveLength(1);
      expect(result.violations[0].type).toBe('missing_field');
      expect(result.violations[0].path).toBe('user.name');
    });

    it('should detect missing nested object entirely', () => {
      const schema = learnSchema({ user: { profile: { age: 30 } } });
      const response = { user: {} };

      const result = validate(response, schema);

      expect(result.valid).toBe(false);
      expect(result.violations.some((v) => v.path === 'user.profile')).toBe(true);
    });
  });

  describe('detects type mismatch (type_mismatch)', () => {
    it('should detect number to string mismatch', () => {
      const schema = learnSchema({ id: 1, name: 'John' });
      const response = { id: 'not-a-number', name: 'Jane' };

      const result = validate(response, schema);

      expect(result.valid).toBe(false);
      expect(result.violations).toHaveLength(1);
      expect(result.violations[0].type).toBe('type_mismatch');
      expect(result.violations[0].path).toBe('id');
      expect(result.violations[0].message).toContain('id');
      expect(result.violations[0].expected).toBe('number');
      expect(result.violations[0].actual).toBe('string');
    });

    it('should detect string to number mismatch', () => {
      const schema = learnSchema({ name: 'John' });
      const response = { name: 123 };

      const result = validate(response, schema);

      expect(result.valid).toBe(false);
      expect(result.violations[0].type).toBe('type_mismatch');
      expect(result.violations[0].expected).toBe('string');
      expect(result.violations[0].actual).toBe('number');
    });

    it('should detect boolean to string mismatch', () => {
      const schema = learnSchema({ active: true });
      const response = { active: 'yes' };

      const result = validate(response, schema);

      expect(result.valid).toBe(false);
      expect(result.violations[0].type).toBe('type_mismatch');
      expect(result.violations[0].expected).toBe('boolean');
      expect(result.violations[0].actual).toBe('string');
    });

    it('should detect object to primitive mismatch', () => {
      const schema = learnSchema({ data: { value: 1 } });
      const response = { data: 'string' };

      const result = validate(response, schema);

      expect(result.valid).toBe(false);
      expect(result.violations[0].type).toBe('type_mismatch');
    });

    it('should detect array to object mismatch', () => {
      const schema = learnSchema({ items: [1, 2, 3] });
      const response = { items: { a: 1 } };

      const result = validate(response, schema);

      expect(result.valid).toBe(false);
      expect(result.violations[0].type).toBe('type_mismatch');
    });
  });

  describe('detects unexpected status code (unexpected_status)', () => {
    it('should detect status not in expected list', () => {
      const violation = validateStatus(500, [200, 201]);

      expect(violation).not.toBeNull();
      expect(violation!.type).toBe('unexpected_status');
      expect(violation!.expected).toEqual([200, 201]);
      expect(violation!.actual).toBe(500);
    });

    it('should return null when status is expected', () => {
      const violation = validateStatus(200, [200, 201]);

      expect(violation).toBeNull();
    });

    it('should detect 404 as unexpected', () => {
      const violation = validateStatus(404, [200]);

      expect(violation).not.toBeNull();
      expect(violation!.type).toBe('unexpected_status');
      expect(violation!.message).toContain('404');
    });

    it('should accept any status in the list', () => {
      expect(validateStatus(200, [200, 201, 204])).toBeNull();
      expect(validateStatus(201, [200, 201, 204])).toBeNull();
      expect(validateStatus(204, [200, 201, 204])).toBeNull();
    });
  });

  describe('detects slow response (slow_response)', () => {
    it('should detect response exceeding max time', () => {
      const violation = validateResponseTime(800, 500);

      expect(violation).not.toBeNull();
      expect(violation!.type).toBe('slow_response');
      expect(violation!.expected).toBe(500);
      expect(violation!.actual).toBe(800);
    });

    it('should return null when response is fast enough', () => {
      const violation = validateResponseTime(300, 500);

      expect(violation).toBeNull();
    });

    it('should return null when response equals max time', () => {
      const violation = validateResponseTime(500, 500);

      expect(violation).toBeNull();
    });

    it('should include times in message', () => {
      const violation = validateResponseTime(1234, 1000);

      expect(violation!.message).toContain('1234');
      expect(violation!.message).toContain('1000');
    });
  });

  describe('nested object validation works', () => {
    it('should detect type mismatch in deeply nested field', () => {
      const schema = learnSchema({
        user: { id: 1, profile: { age: 30 } },
      });
      const response = {
        user: { id: 1, profile: { age: 'thirty' } },
      };

      const result = validate(response, schema);

      expect(result.valid).toBe(false);
      expect(result.violations).toHaveLength(1);
      expect(result.violations[0].type).toBe('type_mismatch');
      expect(result.violations[0].path).toBe('user.profile.age');
    });

    it('should validate through multiple nesting levels', () => {
      const schema = learnSchema({
        a: { b: { c: { d: { value: 1 } } } },
      });
      const response = {
        a: { b: { c: { d: { value: 'wrong' } } } },
      };

      const result = validate(response, schema);

      expect(result.valid).toBe(false);
      expect(result.violations[0].path).toBe('a.b.c.d.value');
    });
  });

  describe('multiple violations in one response', () => {
    it('should report both missing field and type mismatch', () => {
      const schema = learnSchema({ id: 1, name: 'John', email: 'j@t.com' });
      const response = { id: 'wrong-type', name: 'Jane' };

      const result = validate(response, schema);

      expect(result.valid).toBe(false);
      expect(result.violations.length).toBeGreaterThanOrEqual(2);

      const types = result.violations.map((v) => v.type);
      expect(types).toContain('missing_field');
      expect(types).toContain('type_mismatch');
    });

    it('should report missing field and schema drift together', () => {
      const schema = learnSchema({ id: 1, name: 'John' });
      const response = { id: 2, extra: 'new' };

      const result = validate(response, schema);

      expect(result.valid).toBe(false);

      const types = result.violations.map((v) => v.type);
      expect(types).toContain('missing_field');
      expect(types).toContain('schema_drift');
    });

    it('should report all violations in nested structures', () => {
      const schema = learnSchema({
        user: { id: 1, name: 'John' },
        meta: { version: 1 },
      });
      const response = {
        user: { id: 'wrong', extra: 'drift' },
        meta: { version: 'wrong' },
      };

      const result = validate(response, schema);

      expect(result.valid).toBe(false);
      // Should have: user.name missing, user.id type mismatch, user.extra drift, meta.version type mismatch
      expect(result.violations.length).toBeGreaterThanOrEqual(4);
    });
  });

  describe('array item validation', () => {
    it('should detect type mismatch in array items', () => {
      const schema = learnSchema({ scores: [1, 2, 3] });
      const response = { scores: [1, 'two', 3] };

      const result = validate(response, schema);

      expect(result.valid).toBe(false);
      expect(result.violations[0].type).toBe('type_mismatch');
      expect(result.violations[0].path).toBe('scores[1]');
    });

    it('should detect issues in array of objects', () => {
      const schema = learnSchema({ users: [{ id: 1, name: 'John' }] });
      const response = { users: [{ id: 1, name: 'Jane' }, { id: 'wrong', name: 'Bob' }] };

      const result = validate(response, schema);

      expect(result.valid).toBe(false);
      expect(result.violations[0].path).toContain('users[1]');
    });

    it('should handle empty array matching any schema', () => {
      const schema = learnSchema({ items: [{ id: 1 }] });
      const response = { items: [] };

      const result = validate(response, schema);

      expect(result.valid).toBe(true);
    });

    it('should validate mixed-type arrays correctly', () => {
      const schema = learnSchema({ data: [1, 'two', true] });
      const response = { data: ['a', 2, false] };

      const result = validate(response, schema);

      expect(result.valid).toBe(true);
    });

    it('should detect invalid type in mixed-type array', () => {
      const schema = learnSchema({ data: [1, 'two'] }) as { data: any };
      const response = { data: [true] }; // boolean not in original mixed types

      const result = validate(response, schema);

      expect(result.valid).toBe(false);
      expect(result.violations[0].type).toBe('type_mismatch');
    });
  });

  describe('edge cases', () => {
    it('should handle null values correctly', () => {
      const schema = learnSchema({ value: null });
      const response = { value: null };

      const result = validate(response, schema);

      expect(result.valid).toBe(true);
    });

    it('should detect null where non-null expected', () => {
      const schema = learnSchema({ value: 'string' });
      const response = { value: null };

      const result = validate(response, schema);

      expect(result.valid).toBe(false);
      expect(result.violations[0].type).toBe('type_mismatch');
    });

    it('should handle empty objects', () => {
      const schema = learnSchema({});
      const response = {};

      const result = validate(response, schema);

      expect(result.valid).toBe(true);
    });

    it('should detect new field in empty object schema', () => {
      const schema = learnSchema({});
      const response = { newField: 'value' };

      const result = validate(response, schema);

      expect(result.valid).toBe(false);
      expect(result.violations[0].type).toBe('schema_drift');
    });
  });
});
