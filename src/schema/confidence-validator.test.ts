import { describe, it, expect } from 'vitest';
import { validateWithConfidence } from './confidence-validator.ts';
import { createEmptySchema, observeResponse } from './confidence-learner.ts';

describe('Confidence-based Validator', () => {
  // Helper to create a locked schema from sample responses
  function createLockedSchema(
    responses: Record<string, unknown>[],
    requiredThreshold = 0.95
  ) {
    let schema = createEmptySchema();
    const learningPeriod = responses.length;

    for (const response of responses) {
      const result = observeResponse(schema, response, learningPeriod, requiredThreshold);
      schema = result.schema;
    }

    return schema;
  }

  describe('no violations during learning phase', () => {
    it('should return valid during learning phase', () => {
      let schema = createEmptySchema();

      // Only observe 5 responses (not enough to lock with default 20)
      for (let i = 0; i < 5; i++) {
        const result = observeResponse(schema, { id: i }, 20, 0.95);
        schema = result.schema;
      }

      expect(schema.isLocked).toBe(false);

      // Validate with a completely different response - should pass during learning
      const validationResult = validateWithConfidence(
        { completelyDifferent: true, newField: 'value' },
        schema
      );

      expect(validationResult.valid).toBe(true);
      expect(validationResult.violations).toHaveLength(0);
    });
  });

  describe('required fields trigger missing_field after learning', () => {
    it('should report missing required field', () => {
      // All 10 responses have "id" and "name"
      const responses = Array.from({ length: 10 }, (_, i) => ({
        id: i,
        name: `User ${i}`,
      }));

      const schema = createLockedSchema(responses);
      expect(schema.isLocked).toBe(true);

      // Response missing "name" (required field)
      const result = validateWithConfidence({ id: 1 }, schema);

      expect(result.valid).toBe(false);
      expect(result.violations).toHaveLength(1);
      expect(result.violations[0].type).toBe('missing_field');
      expect(result.violations[0].path).toBe('name');
    });

    it('should report multiple missing required fields', () => {
      const responses = Array.from({ length: 10 }, (_, i) => ({
        id: i,
        name: `User ${i}`,
        email: `user${i}@test.com`,
      }));

      const schema = createLockedSchema(responses);

      // Response missing both "name" and "email"
      const result = validateWithConfidence({ id: 1 }, schema);

      expect(result.valid).toBe(false);
      const missingFields = result.violations.filter((v) => v.type === 'missing_field');
      expect(missingFields.length).toBe(2);
      expect(missingFields.map((v) => v.path)).toContain('name');
      expect(missingFields.map((v) => v.path)).toContain('email');
    });
  });

  describe('optional fields do NOT trigger missing_field after learning', () => {
    it('should not report missing optional field', () => {
      // Only 5 of 10 responses have "nickname" (50% - below 95%)
      const responses = Array.from({ length: 10 }, (_, i) => {
        const data: Record<string, unknown> = { id: i, name: `User ${i}` };
        if (i < 5) {
          data.nickname = `nick${i}`;
        }
        return data;
      });

      const schema = createLockedSchema(responses);

      // Verify nickname is optional
      const nicknameField = schema.fields.get('nickname');
      expect(nicknameField!.requirement).toBe('optional');

      // Response without nickname should be valid
      const result = validateWithConfidence({ id: 1, name: 'Test' }, schema);

      expect(result.valid).toBe(true);
      expect(result.violations).toHaveLength(0);
    });

    it('should not report missing optional field even when present sometimes', () => {
      // "middleName" appears in 90% (below 95% threshold)
      const responses = Array.from({ length: 10 }, (_, i) => {
        const data: Record<string, unknown> = { id: i };
        if (i < 9) {
          data.middleName = 'Middle';
        }
        return data;
      });

      const schema = createLockedSchema(responses);

      const middleNameField = schema.fields.get('middleName');
      expect(middleNameField!.confidence).toBe(0.9);
      expect(middleNameField!.requirement).toBe('optional');

      // Response without middleName should be valid
      const result = validateWithConfidence({ id: 1 }, schema);
      expect(result.valid).toBe(true);
    });
  });

  describe('type changes trigger violations for both required and optional fields', () => {
    it('should report type mismatch for required field', () => {
      const responses = Array.from({ length: 10 }, (_, i) => ({
        id: i, // always number
      }));

      const schema = createLockedSchema(responses);

      // id is now a string instead of number
      const result = validateWithConfidence({ id: 'not-a-number' }, schema);

      expect(result.valid).toBe(false);
      expect(result.violations[0].type).toBe('type_mismatch');
      expect(result.violations[0].path).toBe('id');
    });

    it('should report type mismatch for optional field', () => {
      const responses = Array.from({ length: 10 }, (_, i) => {
        const data: Record<string, unknown> = { id: i };
        if (i < 5) {
          data.score = i * 10; // number when present
        }
        return data;
      });

      const schema = createLockedSchema(responses);

      // score is optional but when present should be number
      const result = validateWithConfidence({ id: 1, score: 'not-a-number' }, schema);

      expect(result.valid).toBe(false);
      expect(result.violations.some((v) => v.type === 'type_mismatch' && v.path === 'score')).toBe(
        true
      );
    });

    it('should allow type if it was seen during learning', () => {
      const responses = Array.from({ length: 10 }, (_, i) => ({
        // id alternates between number and string
        id: i % 2 === 0 ? i : `id-${i}`,
      }));

      const schema = createLockedSchema(responses);

      // Both number and string should be valid
      const result1 = validateWithConfidence({ id: 123 }, schema);
      const result2 = validateWithConfidence({ id: 'abc' }, schema);

      expect(result1.valid).toBe(true);
      expect(result2.valid).toBe(true);
    });
  });

  describe('new unseen fields trigger schema_drift after learning', () => {
    it('should report schema drift for completely new field', () => {
      const responses = Array.from({ length: 10 }, (_, i) => ({
        id: i,
        name: `User ${i}`,
      }));

      const schema = createLockedSchema(responses);

      // Response with a field never seen during learning
      const result = validateWithConfidence(
        { id: 1, name: 'Test', newField: 'surprise!' },
        schema
      );

      expect(result.valid).toBe(false);
      expect(result.violations[0].type).toBe('schema_drift');
      expect(result.violations[0].path).toBe('newField');
      expect(result.violations[0].message).toContain('not seen during learning');
    });

    it('should report multiple schema drift violations', () => {
      const responses = Array.from({ length: 10 }, (_, i) => ({
        id: i,
      }));

      const schema = createLockedSchema(responses);

      const result = validateWithConfidence(
        { id: 1, field1: 'new', field2: 'also new' },
        schema
      );

      const driftViolations = result.violations.filter((v) => v.type === 'schema_drift');
      expect(driftViolations.length).toBe(2);
    });
  });

  describe('custom requiredThreshold', () => {
    it('should use custom threshold for required determination', () => {
      // "optional" appears 80% of the time
      const responses = Array.from({ length: 10 }, (_, i) => {
        const data: Record<string, unknown> = { id: i };
        if (i < 8) {
          data.optional = 'value';
        }
        return data;
      });

      // With 70% threshold, "optional" should be required
      const schemaLowThreshold = createLockedSchema(responses, 0.7);
      const optionalFieldLow = schemaLowThreshold.fields.get('optional');
      expect(optionalFieldLow!.requirement).toBe('required');

      // With 90% threshold, "optional" should be optional
      const schemaHighThreshold = createLockedSchema(responses, 0.9);
      const optionalFieldHigh = schemaHighThreshold.fields.get('optional');
      expect(optionalFieldHigh!.requirement).toBe('optional');
    });
  });

  describe('nested object validation', () => {
    it('should validate nested required fields', () => {
      const responses = Array.from({ length: 10 }, (_, i) => ({
        user: {
          id: i,
          name: `User ${i}`,
        },
      }));

      const schema = createLockedSchema(responses);

      // Missing nested required field
      const result = validateWithConfidence({ user: { id: 1 } }, schema);

      expect(result.valid).toBe(false);
      expect(result.violations[0].type).toBe('missing_field');
      expect(result.violations[0].path).toBe('user.name');
    });

    it('should not flag missing nested optional fields', () => {
      const responses = Array.from({ length: 10 }, (_, i) => {
        const user: Record<string, unknown> = { id: i };
        if (i < 5) {
          user.nickname = `nick${i}`;
        }
        return { user };
      });

      const schema = createLockedSchema(responses);

      // nickname is optional, should not flag
      const result = validateWithConfidence({ user: { id: 1 } }, schema);
      expect(result.valid).toBe(true);
    });

    it('should detect schema drift in nested objects', () => {
      const responses = Array.from({ length: 10 }, (_, i) => ({
        user: { id: i },
      }));

      const schema = createLockedSchema(responses);

      const result = validateWithConfidence({ user: { id: 1, newField: 'test' } }, schema);

      expect(result.valid).toBe(false);
      expect(result.violations[0].type).toBe('schema_drift');
      expect(result.violations[0].path).toBe('user.newField');
    });
  });

  describe('array item validation', () => {
    it('should validate items in arrays', () => {
      const responses = Array.from({ length: 10 }, () => ({
        users: [
          { id: 1, name: 'Alice' },
          { id: 2, name: 'Bob' },
        ],
      }));

      const schema = createLockedSchema(responses);

      // Array item missing required field
      const result = validateWithConfidence(
        {
          users: [{ id: 1 }], // missing "name"
        },
        schema
      );

      expect(result.valid).toBe(false);
      expect(result.violations[0].type).toBe('missing_field');
      expect(result.violations[0].path).toBe('users[0].name');
    });

    it('should detect schema drift in array items', () => {
      const responses = Array.from({ length: 10 }, () => ({
        items: [{ id: 1 }],
      }));

      const schema = createLockedSchema(responses);

      const result = validateWithConfidence(
        {
          items: [{ id: 1, newField: 'test' }],
        },
        schema
      );

      expect(result.valid).toBe(false);
      expect(result.violations[0].type).toBe('schema_drift');
      expect(result.violations[0].path).toBe('items[0].newField');
    });
  });
});
