import { describe, it, expect } from 'vitest';
import { hashRequestBody } from './body-hash.ts';

describe('hashRequestBody', () => {
  it('returns null for no body', () => {
    expect(hashRequestBody(undefined)).toBeNull();
    expect(hashRequestBody(null)).toBeNull();
  });

  it('returns null for an empty string', () => {
    expect(hashRequestBody('')).toBeNull();
  });

  describe('string bodies (JSON payloads)', () => {
    it('hashes equal for identical strings', () => {
      const a = hashRequestBody('{"name":"cats"}');
      const b = hashRequestBody('{"name":"cats"}');
      expect(a).not.toBeNull();
      expect(a).toBe(b);
    });

    it('hashes differ for different strings', () => {
      const a = hashRequestBody('{"name":"cats"}');
      const b = hashRequestBody('{"name":"dogs"}');
      expect(a).not.toBe(b);
    });
  });

  describe('File bodies', () => {
    it('hashes equal for the same file re-submitted', () => {
      const file1 = new File(['content'], 'resume.pdf', { type: 'application/pdf', lastModified: 1000 });
      const file2 = new File(['content'], 'resume.pdf', { type: 'application/pdf', lastModified: 1000 });
      expect(hashRequestBody(file1)).toBe(hashRequestBody(file2));
    });

    it('hashes differ for a different file', () => {
      const file1 = new File(['content'], 'resume.pdf', { type: 'application/pdf', lastModified: 1000 });
      const file2 = new File(['content'], 'resume-v2.pdf', { type: 'application/pdf', lastModified: 2000 });
      expect(hashRequestBody(file1)).not.toBe(hashRequestBody(file2));
    });
  });

  describe('Blob bodies', () => {
    it('hashes equal for blobs with the same size/type', () => {
      const blob1 = new Blob(['a'.repeat(100)], { type: 'video/mp4' });
      const blob2 = new Blob(['b'.repeat(100)], { type: 'video/mp4' });
      expect(hashRequestBody(blob1)).toBe(hashRequestBody(blob2));
    });

    it('hashes differ for blobs with different sizes', () => {
      const blob1 = new Blob(['a'.repeat(100)], { type: 'video/mp4' });
      const blob2 = new Blob(['a'.repeat(200)], { type: 'video/mp4' });
      expect(hashRequestBody(blob1)).not.toBe(hashRequestBody(blob2));
    });
  });

  describe('FormData bodies', () => {
    it('hashes equal for the same fields regardless of insertion order', () => {
      const fd1 = new FormData();
      fd1.append('name', 'Alice');
      fd1.append('role', 'HR');

      const fd2 = new FormData();
      fd2.append('role', 'HR');
      fd2.append('name', 'Alice');

      expect(hashRequestBody(fd1)).toBe(hashRequestBody(fd2));
    });

    it('hashes differ for different field values', () => {
      const fd1 = new FormData();
      fd1.append('name', 'Alice');
      const fd2 = new FormData();
      fd2.append('name', 'Bob');

      expect(hashRequestBody(fd1)).not.toBe(hashRequestBody(fd2));
    });
  });

  describe('URLSearchParams bodies', () => {
    it('hashes equal regardless of param order', () => {
      const a = hashRequestBody(new URLSearchParams('b=2&a=1'));
      const b = hashRequestBody(new URLSearchParams('a=1&b=2'));
      expect(a).toBe(b);
    });
  });

  it('returns null for an unreadable body type instead of throwing', () => {
    const stream = new ReadableStream();
    expect(() => hashRequestBody(stream)).not.toThrow();
    expect(hashRequestBody(stream)).toBeNull();
  });
});
