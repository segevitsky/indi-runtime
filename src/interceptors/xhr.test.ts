import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { indi, interceptedResponses } from '../index.ts';

// Helper to create a mock XHR that simulates real behavior
function createMockXHRClass() {
  return class MockXHR {
    static UNSENT = 0;
    static OPENED = 1;
    static HEADERS_RECEIVED = 2;
    static LOADING = 3;
    static DONE = 4;

    UNSENT = 0;
    OPENED = 1;
    HEADERS_RECEIVED = 2;
    LOADING = 3;
    DONE = 4;

    readyState = 0;
    status = 0;
    statusText = '';
    responseText = '';
    responseType = '';
    response: unknown = null;

    private _method = '';
    private _url = '';
    private _headers: Record<string, string> = {};
    private _responseHeaders: Record<string, string> = {};
    private _listeners: Record<string, Array<() => void>> = {};

    // Mock configuration - set these before calling send()
    _mockStatus = 200;
    _mockResponseText = '';
    _mockResponseHeaders: Record<string, string> = {};
    _mockError = false;

    open(method: string, url: string | URL) {
      this._method = method;
      this._url = typeof url === 'string' ? url : url.toString();
      this.readyState = 1;
    }

    setRequestHeader(name: string, value: string) {
      this._headers[name] = value;
    }

    getResponseHeader(name: string): string | null {
      return this._responseHeaders[name.toLowerCase()] ?? null;
    }

    addEventListener(event: string, callback: () => void) {
      if (!this._listeners[event]) {
        this._listeners[event] = [];
      }
      this._listeners[event].push(callback);
    }

    send() {
      // Simulate async response
      setTimeout(() => {
        if (this._mockError) {
          this._triggerEvent('error');
          return;
        }

        this.status = this._mockStatus;
        this.responseText = this._mockResponseText;
        this.response = this._mockResponseText;
        this._responseHeaders = Object.fromEntries(
          Object.entries(this._mockResponseHeaders).map(([k, v]) => [k.toLowerCase(), v])
        );
        this.readyState = 4;
        this._triggerEvent('load');
      }, 0);
    }

    private _triggerEvent(event: string) {
      const callbacks = this._listeners[event] ?? [];
      for (const cb of callbacks) {
        cb();
      }
    }

    abort() {}
  };
}

describe('XHR Interceptor', () => {
  let MockXHR: ReturnType<typeof createMockXHRClass>;
  let originalXHR: typeof XMLHttpRequest;

  beforeEach(() => {
    originalXHR = globalThis.XMLHttpRequest;
    MockXHR = createMockXHRClass();
    globalThis.XMLHttpRequest = MockXHR as unknown as typeof XMLHttpRequest;
  });

  afterEach(() => {
    indi.destroy();
    globalThis.XMLHttpRequest = originalXHR;
  });

  describe('XMLHttpRequest is patched correctly', () => {
    it('should replace XMLHttpRequest after init', () => {
      const xhrBefore = globalThis.XMLHttpRequest;
      indi.init();
      expect(globalThis.XMLHttpRequest).not.toBe(xhrBefore);
    });

    it('should preserve original XHR behavior', async () => {
      indi.init();

      const xhr = new XMLHttpRequest();
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockStatus = 200;
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseText = JSON.stringify({ id: 1 });
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseHeaders = {
        'content-type': 'application/json',
      };

      const loadPromise = new Promise<void>((resolve) => {
        xhr.addEventListener('load', () => resolve());
      });

      xhr.open('GET', '/api/users');
      xhr.send();

      await loadPromise;

      expect(xhr.status).toBe(200);
      expect(xhr.responseText).toBe(JSON.stringify({ id: 1 }));
    });
  });

  describe('XHR response is cloned and inspected', () => {
    it('should capture the response in the interceptor', async () => {
      const body = { id: 1, name: 'John' };

      indi.init();

      const xhr = new XMLHttpRequest();
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockStatus = 200;
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseText = JSON.stringify(body);
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseHeaders = {
        'content-type': 'application/json',
      };

      const loadPromise = new Promise<void>((resolve) => {
        xhr.addEventListener('load', () => resolve());
      });

      xhr.open('GET', '/api/users');
      xhr.send();

      await loadPromise;
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses).toHaveLength(1);
      expect(interceptedResponses[0].body).toEqual(body);
    });

    it('should capture the correct URL and method', async () => {
      indi.init();

      const xhr = new XMLHttpRequest();
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockStatus = 201;
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseText = JSON.stringify({ success: true });
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseHeaders = {
        'content-type': 'application/json',
      };

      const loadPromise = new Promise<void>((resolve) => {
        xhr.addEventListener('load', () => resolve());
      });

      xhr.open('POST', '/api/orders');
      xhr.send();

      await loadPromise;
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses[0].url).toBe('/api/orders');
      expect(interceptedResponses[0].method).toBe('POST');
    });

    it('should capture the status code', async () => {
      indi.init();

      const xhr = new XMLHttpRequest();
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockStatus = 404;
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseText = JSON.stringify({ error: 'Not found' });
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseHeaders = {
        'content-type': 'application/json',
      };

      const loadPromise = new Promise<void>((resolve) => {
        xhr.addEventListener('load', () => resolve());
      });

      xhr.open('GET', '/api/missing');
      xhr.send();

      await loadPromise;
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses[0].status).toBe(404);
    });

    it('should capture response time', async () => {
      indi.init();

      const xhr = new XMLHttpRequest();
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockStatus = 200;
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseText = JSON.stringify({ id: 1 });
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseHeaders = {
        'content-type': 'application/json',
      };

      const loadPromise = new Promise<void>((resolve) => {
        xhr.addEventListener('load', () => resolve());
      });

      xhr.open('GET', '/api/users');
      xhr.send();

      await loadPromise;
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses[0].responseTime).toBeGreaterThanOrEqual(0);
    });
  });

  describe('XHR works with different methods', () => {
    it('should intercept GET requests', async () => {
      indi.init();

      const xhr = new XMLHttpRequest();
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockStatus = 200;
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseText = JSON.stringify({});
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseHeaders = {
        'content-type': 'application/json',
      };

      const loadPromise = new Promise<void>((resolve) => {
        xhr.addEventListener('load', () => resolve());
      });

      xhr.open('GET', '/api/users');
      xhr.send();

      await loadPromise;
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses[0].method).toBe('GET');
    });

    it('should intercept POST requests', async () => {
      indi.init();

      const xhr = new XMLHttpRequest();
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockStatus = 201;
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseText = JSON.stringify({});
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseHeaders = {
        'content-type': 'application/json',
      };

      const loadPromise = new Promise<void>((resolve) => {
        xhr.addEventListener('load', () => resolve());
      });

      xhr.open('POST', '/api/users');
      xhr.send(JSON.stringify({ name: 'John' }));

      await loadPromise;
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses[0].method).toBe('POST');
    });

    it('should intercept PUT requests', async () => {
      indi.init();

      const xhr = new XMLHttpRequest();
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockStatus = 200;
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseText = JSON.stringify({});
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseHeaders = {
        'content-type': 'application/json',
      };

      const loadPromise = new Promise<void>((resolve) => {
        xhr.addEventListener('load', () => resolve());
      });

      xhr.open('PUT', '/api/users/1');
      xhr.send(JSON.stringify({ name: 'John' }));

      await loadPromise;
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses[0].method).toBe('PUT');
    });

    it('should intercept DELETE requests', async () => {
      indi.init();

      const xhr = new XMLHttpRequest();
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockStatus = 204;
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseText = '';
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseHeaders = {};

      const loadPromise = new Promise<void>((resolve) => {
        xhr.addEventListener('load', () => resolve());
      });

      xhr.open('DELETE', '/api/users/1');
      xhr.send();

      await loadPromise;
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses[0].method).toBe('DELETE');
    });

    it('should normalize method to uppercase', async () => {
      indi.init();

      const xhr = new XMLHttpRequest();
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockStatus = 200;
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseText = JSON.stringify({});
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseHeaders = {
        'content-type': 'application/json',
      };

      const loadPromise = new Promise<void>((resolve) => {
        xhr.addEventListener('load', () => resolve());
      });

      xhr.open('get', '/api/users');
      xhr.send();

      await loadPromise;
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses[0].method).toBe('GET');
    });
  });

  describe('XHR errors are passed through', () => {
    it('should not crash on network errors', async () => {
      indi.init();

      const xhr = new XMLHttpRequest();
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockError = true;

      const errorPromise = new Promise<void>((resolve) => {
        xhr.addEventListener('error', () => resolve());
      });

      xhr.open('GET', '/api/users');
      xhr.send();

      await errorPromise;

      // Should not throw, interceptor handles errors gracefully
      expect(true).toBe(true);
    });

    it('should handle HTTP error responses (4xx, 5xx) without crashing', async () => {
      indi.init();

      const xhr = new XMLHttpRequest();
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockStatus = 500;
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseText = JSON.stringify({ error: 'Server error' });
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseHeaders = {
        'content-type': 'application/json',
      };

      const loadPromise = new Promise<void>((resolve) => {
        xhr.addEventListener('load', () => resolve());
      });

      xhr.open('GET', '/api/users');
      xhr.send();

      await loadPromise;
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(xhr.status).toBe(500);
      expect(interceptedResponses[0].status).toBe(500);
    });
  });

  describe('non-JSON responses are handled gracefully', () => {
    it('should not crash on HTML responses', async () => {
      indi.init();

      const xhr = new XMLHttpRequest();
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockStatus = 200;
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseText = '<html><body>Hello</body></html>';
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseHeaders = {
        'content-type': 'text/html',
      };

      const loadPromise = new Promise<void>((resolve) => {
        xhr.addEventListener('load', () => resolve());
      });

      xhr.open('GET', '/page.html');
      xhr.send();

      await loadPromise;
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(xhr.responseText).toBe('<html><body>Hello</body></html>');
      expect(interceptedResponses[0].body).toBeNull();
    });

    it('should set body to null for non-JSON responses', async () => {
      indi.init();

      const xhr = new XMLHttpRequest();
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockStatus = 200;
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseText = 'plain text';
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseHeaders = {
        'content-type': 'text/plain',
      };

      const loadPromise = new Promise<void>((resolve) => {
        xhr.addEventListener('load', () => resolve());
      });

      xhr.open('GET', '/file.txt');
      xhr.send();

      await loadPromise;
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses[0].body).toBeNull();
      expect(interceptedResponses[0].contentType).toBe('text/plain');
    });

    it('should handle invalid JSON with json content-type gracefully', async () => {
      indi.init();

      const xhr = new XMLHttpRequest();
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockStatus = 200;
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseText = 'not valid json {';
      (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseHeaders = {
        'content-type': 'application/json',
      };

      const loadPromise = new Promise<void>((resolve) => {
        xhr.addEventListener('load', () => resolve());
      });

      xhr.open('GET', '/api/broken');
      xhr.send();

      await loadPromise;
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses[0].body).toBeNull();
    });
  });

  describe('multiple XHR calls are all intercepted', () => {
    it('should intercept multiple sequential XHR calls', async () => {
      indi.init();

      for (let i = 0; i < 3; i++) {
        const xhr = new XMLHttpRequest();
        (xhr as unknown as InstanceType<typeof MockXHR>)._mockStatus = 200;
        (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseText = JSON.stringify({ id: i });
        (xhr as unknown as InstanceType<typeof MockXHR>)._mockResponseHeaders = {
          'content-type': 'application/json',
        };

        const loadPromise = new Promise<void>((resolve) => {
          xhr.addEventListener('load', () => resolve());
        });

        xhr.open('GET', `/api/users/${i}`);
        xhr.send();

        await loadPromise;
      }

      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(interceptedResponses).toHaveLength(3);
      expect(interceptedResponses[0].url).toBe('/api/users/0');
      expect(interceptedResponses[2].url).toBe('/api/users/2');
    });
  });
});
