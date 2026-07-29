import type { InterceptedResponse, InterceptCallback, InterceptDeps } from '../types.ts';
import { hashRequestBody } from '../analytics/body-hash.ts';

let originalFetch: typeof fetch | null = null;
let interceptCallback: InterceptCallback | null = null;
let interceptDeps: InterceptDeps | null = null;

export function getOriginalFetch(): typeof fetch | null {
  return originalFetch;
}

export function isPatched(): boolean {
  return originalFetch !== null;
}

export function patchFetch(callback: InterceptCallback, deps: InterceptDeps): void {
  if (originalFetch !== null) {
    return;
  }

  originalFetch = window.fetch;
  interceptCallback = callback;
  interceptDeps = deps;

  window.fetch = async function patchedFetch(
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> {
    const startTime = performance.now();
    const url = getUrl(input);
    const method = init?.method ?? 'GET';
    const bodyHash = hashRequestBody(init?.body ?? null);
    const pageAtStart = deps.getCurrentPage();
    const token = deps.pendingRequests.start(url, method, pageAtStart, startTime, bodyHash);

    let response: Response;
    try {
      response = await originalFetch!(input, init);
    } catch (error) {
      throw error;
    }

    try {
      await inspectResponse(response.clone(), url, method, startTime, pageAtStart, token, bodyHash);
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
    interceptDeps = null;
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
  startTime: number,
  pageAtStart: string | null,
  token: symbol,
  bodyHash: string | null
): Promise<void> {
  if (!interceptCallback || !interceptDeps) {
    return;
  }

  const completion = interceptDeps.pendingRequests.complete(token);
  if (completion?.alreadyReportedAbandoned) {
    // Already recorded as abandoned via the unload sweep — skip to avoid double-counting.
    return;
  }

  const pageAtCompletion = interceptDeps.getCurrentPage();
  const abandoned = pageAtStart !== null && pageAtCompletion !== null && pageAtStart !== pageAtCompletion;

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
    page: pageAtStart,
    abandoned,
    bodyHash,
  };

  interceptCallback(intercepted);
}
