import { describe, it, expect } from 'vitest';
import { createEmptySchema, observeResponse } from '../schema/confidence-learner.ts';
import { getFieldPresence } from './presence.ts';

/** Observe a sequence of responses with a 5-response learning period and return the locked schema. */
function learn(responses: unknown[]) {
  let schema = createEmptySchema();
  for (const r of responses) {
    schema = observeResponse(schema, r, responses.length, 0.8).schema;
  }
  return schema;
}

describe('getFieldPresence', () => {
  it('computes presence rates from appearances / observations', () => {
    // nickname appears in 3 of 5 responses -> 0.6; the rest are always present -> 1.0
    const schema = learn([
      { id: 1, name: 'a', email: 'a@x.com', nickname: 'n1' },
      { id: 2, name: 'b', email: 'b@x.com', nickname: 'n2' },
      { id: 3, name: 'c', email: 'c@x.com', nickname: 'n3' },
      { id: 4, name: 'd', email: 'd@x.com' },
      { id: 5, name: 'e', email: 'e@x.com' },
    ]);

    const presence = getFieldPresence(schema);
    expect(presence.id.presence).toBe(1);
    expect(presence.name.presence).toBe(1);
    expect(presence.email.presence).toBe(1);
    expect(presence.nickname.presence).toBeCloseTo(0.6, 5);
  });

  it('marks required vs optional once the schema is locked', () => {
    const schema = learn([
      { id: 1, name: 'a', nickname: 'n1' },
      { id: 2, name: 'b', nickname: 'n2' },
      { id: 3, name: 'c', nickname: 'n3' },
      { id: 4, name: 'd' },
      { id: 5, name: 'e' },
    ]);
    expect(schema.isLocked).toBe(true);

    const presence = getFieldPresence(schema);
    // threshold 0.8: id/name at 1.0 are required; nickname at 0.6 is optional.
    expect(presence.id.requirement).toBe('required');
    expect(presence.name.requirement).toBe('required');
    expect(presence.nickname.requirement).toBe('optional');
  });

  it('reports observed types', () => {
    const schema = learn([
      { id: 1, active: true },
      { id: 2, active: false },
    ]);
    const presence = getFieldPresence(schema);
    expect(presence.id.types).toEqual(['number']);
    expect(presence.active.types).toEqual(['boolean']);
  });

  it('carries no field values (no PII)', () => {
    const schema = learn([
      { id: 1, email: 'secret@example.com', name: 'Jane Doe' },
      { id: 2, email: 'other@example.com', name: 'John Roe' },
    ]);

    const serialized = JSON.stringify(getFieldPresence(schema));
    expect(serialized).not.toContain('secret@example.com');
    expect(serialized).not.toContain('Jane Doe');
    expect(serialized).not.toContain('@');
    // Field names are present; values are not.
    expect(serialized).toContain('email');
  });

  it('returns an empty object for an unobserved schema', () => {
    expect(getFieldPresence(createEmptySchema())).toEqual({});
  });
});
