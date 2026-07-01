import { describe, it, expect } from 'vitest';
import { templatePath, type PathRule } from './url-template.ts';

describe('templatePath', () => {
  describe('numeric IDs', () => {
    it('templates a single numeric segment', () => {
      expect(templatePath('/api/users/12345')).toBe('/api/users/:id');
    });

    it('templates multiple numeric segments independently', () => {
      expect(templatePath('/api/users/12345/orders/9')).toBe('/api/users/:id/orders/:id');
    });
  });

  describe('opaque identifiers', () => {
    it('templates a UUID to :uuid', () => {
      expect(templatePath('/api/sessions/550e8400-e29b-41d4-a716-446655440000')).toBe(
        '/api/sessions/:uuid'
      );
    });

    it('templates a 32-char hex token', () => {
      expect(templatePath('/api/keys/9f86d081884c7d659a2feaa0c55ad015')).toBe('/api/keys/:id');
    });

    it('templates a ULID', () => {
      expect(templatePath('/api/events/01ARZ3NDEKTSV4RRFFQ69G5FAV')).toBe('/api/events/:id');
    });

    it('templates a long mixed-alphanumeric token', () => {
      expect(templatePath('/api/t/aGVsbG8xMjM0NTY3ODkwYWJjZGVm')).toBe('/api/t/:id');
    });
  });

  describe('static segments are preserved', () => {
    it('leaves word-like paths untouched', () => {
      expect(templatePath('/api/users')).toBe('/api/users');
    });

    it('does not template short version-like segments', () => {
      expect(templatePath('/api/v1/users')).toBe('/api/v1/users');
    });

    it('does not template short slugs (those need a custom rule)', () => {
      expect(templatePath('/t/abc123')).toBe('/t/abc123');
    });
  });

  describe('query strings and fragments are stripped', () => {
    it('removes the query string', () => {
      expect(templatePath('/api/users?token=secret&page=2')).toBe('/api/users');
    });

    it('removes the hash fragment', () => {
      expect(templatePath('/api/users#section')).toBe('/api/users');
    });

    it('strips both query and hash on an absolute URL', () => {
      expect(templatePath('https://app.example.com/api/users/7?x=1#y')).toBe('/api/users/:id');
    });
  });

  describe('normalization', () => {
    it('reduces an absolute URL to its pathname', () => {
      expect(templatePath('https://app.example.com/api/users/7')).toBe('/api/users/:id');
    });

    it('removes a trailing slash but keeps the root', () => {
      expect(templatePath('/api/users/')).toBe('/api/users');
      expect(templatePath('/')).toBe('/');
    });

    it('handles a bare relative path with no leading slash', () => {
      expect(templatePath('api/users/12345')).toBe('api/users/:id');
    });
  });

  describe('custom path rules', () => {
    it('applies a custom rule before per-segment templating', () => {
      const rules: PathRule[] = [{ pattern: /^\/t\/[^/]+/, replacement: '/t/:slug' }];
      expect(templatePath('/t/abc123', rules)).toBe('/t/:slug');
    });

    it('does not re-template a segment already replaced by a rule', () => {
      const rules: PathRule[] = [{ pattern: /^\/t\/[^/]+/, replacement: '/t/:slug' }];
      expect(templatePath('/t/abc123/details', rules)).toBe('/t/:slug/details');
    });
  });

  describe('privacy: PII never survives templating', () => {
    it('templates an email embedded in a path segment', () => {
      const result = templatePath('/u/user@example.com/profile');
      expect(result).toBe('/u/:id/profile');
      expect(result).not.toContain('user@example.com');
      expect(result).not.toContain('@');
    });

    it('templates a long opaque token away', () => {
      const token = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9';
      const result = templatePath(`/auth/${token}`);
      expect(result).toBe('/auth/:id');
      expect(result).not.toContain(token);
    });
  });

  describe('edge cases', () => {
    it('returns root for an empty string', () => {
      expect(templatePath('')).toBe('/');
    });

    it('does not throw on malformed input', () => {
      expect(() => templatePath('://bad')).not.toThrow();
    });
  });
});
