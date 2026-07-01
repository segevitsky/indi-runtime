import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { indi, interceptedResponses } from '../index.ts';

describe('Fetch Interceptor', () => {
  let mockFetch: ReturnType<typeof vi.fn>;
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    mockFetch = vi.fn();
    globalThis.fetch = mockFetch;
  });

  afterEach(() => {
    indi.destroy();
    globalThis.fetch = originalFetch;
  });

  describe('fetch is patched correctly', () => {
    it('should replace window.fetch after init', () => {
      const fetchBefore = globalThis.fetch;
      indi.init();
      expect(globalThis.fetch).not.toBe(fetchBefore);
    });

    it('should still call the original fetch', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );

      indi.init();
      await fetch('/api/users');

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch).toHaveBeenCalledWith('/api/users', undefined);
    });
  });

  describe('fetch response is unchanged', () => {
    it('should return the same status to the app', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1 }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        })
      );

      indi.init();
      const response = await fetch('/api/users');

      expect(response.status).toBe(201);
    });

    it('should return the same body to the app', async () => {
      const body = { id: 1, name: 'John', email: 'john@test.com' };
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );

      indi.init();
      const response = await fetch('/api/users');
      const data = await response.json();

      expect(data).toEqual(body);
    });

    it('should return the same headers to the app', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1 }), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'x-custom-header': 'custom-value',
          },
        })
      );

      indi.init();
      const response = await fetch('/api/users');

      expect(response.headers.get('x-custom-header')).toBe('custom-value');
    });
  });

  describe('fetch response is cloned and inspected', () => {
    it('should capture the response in the interceptor', async () => {
      const body = { id: 1, name: 'John' };
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );

      indi.init();
      await fetch('/api/users');

      // Wait for async inspection to complete
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses).toHaveLength(1);
      expect(interceptedResponses[0].body).toEqual(body);
    });

    it('should capture the correct URL and method', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );

      indi.init();
      await fetch('/api/orders', { method: 'POST' });

      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses[0].url).toBe('/api/orders');
      expect(interceptedResponses[0].method).toBe('POST');
    });

    it('should capture the status code', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Not found' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        })
      );

      indi.init();
      await fetch('/api/missing');

      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses[0].status).toBe(404);
    });

    it('should capture response time', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );

      indi.init();
      await fetch('/api/users');

      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses[0].responseTime).toBeGreaterThanOrEqual(0);
    });
  });

  describe('non-JSON responses are skipped', () => {
    it('should not crash on HTML responses', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response('<html><body>Hello</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        })
      );

      indi.init();
      const response = await fetch('/page.html');
      const html = await response.text();

      expect(html).toBe('<html><body>Hello</body></html>');
    });

    it('should not crash on image responses', async () => {
      const imageBlob = new Blob([new Uint8Array([137, 80, 78, 71])], {
        type: 'image/png',
      });
      mockFetch.mockResolvedValueOnce(
        new Response(imageBlob, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        })
      );

      indi.init();
      const response = await fetch('/image.png');
      const blob = await response.blob();

      expect(blob.type).toBe('image/png');
    });

    it('should set body to null for non-JSON responses', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response('<html></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        })
      );

      indi.init();
      await fetch('/page.html');

      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses[0].body).toBeNull();
      expect(interceptedResponses[0].contentType).toBe('text/html');
    });

    it('should handle invalid JSON with json content-type gracefully', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response('not valid json {', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );

      indi.init();
      const response = await fetch('/api/broken');

      // App should still get the response
      expect(response.status).toBe(200);

      await new Promise((resolve) => setTimeout(resolve, 0));

      // Interceptor should handle the error gracefully
      expect(interceptedResponses[0].body).toBeNull();
    });
  });

  describe('fetch errors are passed through', () => {
    it('should throw network errors to the app', async () => {
      const networkError = new TypeError('Failed to fetch');
      mockFetch.mockRejectedValueOnce(networkError);

      indi.init();

      await expect(fetch('/api/users')).rejects.toThrow('Failed to fetch');
    });

    it('should not swallow errors', async () => {
      const error = new Error('Network timeout');
      mockFetch.mockRejectedValueOnce(error);

      indi.init();

      let caughtError: Error | null = null;
      try {
        await fetch('/api/users');
      } catch (e) {
        caughtError = e as Error;
      }

      expect(caughtError).toBe(error);
    });

    it('should handle HTTP error responses (4xx, 5xx) without throwing', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Server error' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        })
      );

      indi.init();
      const response = await fetch('/api/users');

      expect(response.status).toBe(500);
      const body = await response.json();
      expect(body).toEqual({ error: 'Server error' });
    });
  });

  describe('multiple fetch calls are all intercepted', () => {
    it('should intercept 5 sequential fetch calls', async () => {
      for (let i = 0; i < 5; i++) {
        mockFetch.mockResolvedValueOnce(
          new Response(JSON.stringify({ id: i }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
      }

      indi.init();

      for (let i = 0; i < 5; i++) {
        await fetch(`/api/users/${i}`);
      }

      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses).toHaveLength(5);
      expect(interceptedResponses[0].url).toBe('/api/users/0');
      expect(interceptedResponses[4].url).toBe('/api/users/4');
    });

    it('should intercept parallel fetch calls', async () => {
      for (let i = 0; i < 5; i++) {
        mockFetch.mockResolvedValueOnce(
          new Response(JSON.stringify({ id: i }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
      }

      indi.init();

      await Promise.all([
        fetch('/api/users/0'),
        fetch('/api/users/1'),
        fetch('/api/users/2'),
        fetch('/api/users/3'),
        fetch('/api/users/4'),
      ]);

      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses).toHaveLength(5);
    });

    it('should capture correct data for each intercepted call', async () => {
      const responses = [
        { id: 1, name: 'Alice' },
        { id: 2, name: 'Bob' },
        { id: 3, name: 'Charlie' },
      ];

      for (const resp of responses) {
        mockFetch.mockResolvedValueOnce(
          new Response(JSON.stringify(resp), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
      }

      indi.init();

      for (let i = 0; i < responses.length; i++) {
        await fetch(`/api/users/${responses[i].id}`);
      }

      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses).toHaveLength(3);
      expect(interceptedResponses[0].body).toEqual(responses[0]);
      expect(interceptedResponses[1].body).toEqual(responses[1]);
      expect(interceptedResponses[2].body).toEqual(responses[2]);
    });
  });

  describe('URL handling', () => {
    it('should handle string URLs', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );

      indi.init();
      await fetch('https://api.example.com/users');

      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses[0].url).toBe('https://api.example.com/users');
    });

    it('should handle URL objects', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );

      indi.init();
      await fetch(new URL('https://api.example.com/orders'));

      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses[0].url).toBe('https://api.example.com/orders');
    });

    it('should handle Request objects', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );

      indi.init();
      const request = new Request('https://api.example.com/products', {
        method: 'POST',
      });
      await fetch(request);

      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses[0].url).toBe('https://api.example.com/products');
    });
  });

  describe('method detection', () => {
    it('should default to GET when no method specified', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );

      indi.init();
      await fetch('/api/users');

      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses[0].method).toBe('GET');
    });

    it('should detect POST method', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        })
      );

      indi.init();
      await fetch('/api/users', { method: 'POST', body: JSON.stringify({}) });

      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses[0].method).toBe('POST');
    });

    it('should detect PUT method', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );

      indi.init();
      await fetch('/api/users/1', { method: 'PUT', body: JSON.stringify({}) });

      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses[0].method).toBe('PUT');
    });

    it('should detect DELETE method', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(null, {
          status: 204,
        })
      );

      indi.init();
      await fetch('/api/users/1', { method: 'DELETE' });

      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses[0].method).toBe('DELETE');
    });
  });
});
