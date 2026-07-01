import type { InterceptedResponse, InterceptCallback } from '../types.ts';

let originalFetch: typeof fetch | null = null;
let interceptCallback: InterceptCallback | null = null;

export function getOriginalFetch(): typeof fetch | null {
  return originalFetch;
}

export function isPatched(): boolean {
  return originalFetch !== null;
}

export function patchFetch(callback: InterceptCallback): void {
  if (originalFetch !== null) {
    return;
  }

  originalFetch = window.fetch;
  interceptCallback = callback;

  window.fetch = async function patchedFetch(
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> {
    const startTime = performance.now();
    const url = getUrl(input);
    const method = init?.method ?? 'GET';

    let response: Response;
    try {
      response = await originalFetch!(input, init);
    } catch (error) {
      throw error;
    }

    try {
      await inspectResponse(response.clone(), url, method, startTime);
    } catch {
      // Silently ignore inspection errors - don't affect the app
    }

    return response;
  };
}

export function unpatchFetch(): void {
  if (originalFetch !== null) {
    window.fetch = originalFetch;
    originalFetch = null;
    interceptCallback = null;
  }
}

function getUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

async function inspectResponse(
  clone: Response,
  url: string,
  method: string,
  startTime: number
): Promise<void> {
  if (!interceptCallback) {
    return;
  }

  const responseTime = performance.now() - startTime;
  const contentType = clone.headers.get('content-type');
  const isJson = contentType?.includes('application/json') ?? false;

  let body: unknown = null;
  if (isJson) {
    try {
      body = await clone.json();
    } catch {
      // Not valid JSON despite content-type
      body = null;
    }
  }

  const intercepted: InterceptedResponse = {
    url,
    method,
    status: clone.status,
    responseTime,
    body,
    contentType,
  };

  interceptCallback(intercepted);
}
