import type { InterceptedResponse, InterceptCallback } from '../types.ts';

let OriginalXHR: typeof XMLHttpRequest | null = null;
let interceptCallback: InterceptCallback | null = null;

export function getOriginalXHR(): typeof XMLHttpRequest | null {
  return OriginalXHR;
}

export function isXHRPatched(): boolean {
  return OriginalXHR !== null;
}

export function patchXHR(callback: InterceptCallback): void {
  if (OriginalXHR !== null) {
    return;
  }

  OriginalXHR = window.XMLHttpRequest;
  interceptCallback = callback;

  const original = OriginalXHR;

  window.XMLHttpRequest = function PatchedXHR() {
    const xhr = new original();
    let method = 'GET';
    let url = '';
    let startTime = 0;

    const originalOpen = xhr.open.bind(xhr);
    xhr.open = function (
      reqMethod: string,
      reqUrl: string | URL,
      async: boolean = true,
      username?: string | null,
      password?: string | null
    ) {
      method = reqMethod.toUpperCase();
      url = typeof reqUrl === 'string' ? reqUrl : reqUrl.toString();
      return originalOpen(reqMethod, reqUrl, async, username, password);
    };

    const originalSend = xhr.send.bind(xhr);
    xhr.send = function (body?: Document | XMLHttpRequestBodyInit | null) {
      startTime = performance.now();

      xhr.addEventListener('load', function () {
        try {
          inspectXHRResponse(xhr, url, method, startTime);
        } catch {
          // Silently ignore inspection errors
        }
      });

      xhr.addEventListener('error', function () {
        // Network errors - we don't intercept these, just let them pass through
      });

      return originalSend(body);
    };

    return xhr;
  } as unknown as typeof XMLHttpRequest;

  // Copy prototype and static properties
  const PatchedXHR = window.XMLHttpRequest as unknown as Record<string, unknown>;
  PatchedXHR.prototype = original.prototype;
  PatchedXHR.UNSENT = original.UNSENT;
  PatchedXHR.OPENED = original.OPENED;
  PatchedXHR.HEADERS_RECEIVED = original.HEADERS_RECEIVED;
  PatchedXHR.LOADING = original.LOADING;
  PatchedXHR.DONE = original.DONE;
}

export function unpatchXHR(): void {
  if (OriginalXHR !== null) {
    window.XMLHttpRequest = OriginalXHR;
    OriginalXHR = null;
    interceptCallback = null;
  }
}

function inspectXHRResponse(
  xhr: XMLHttpRequest,
  url: string,
  method: string,
  startTime: number
): void {
  if (!interceptCallback) {
    return;
  }

  const responseTime = performance.now() - startTime;
  const contentType = xhr.getResponseHeader('content-type');
  const isJson = contentType?.includes('application/json') ?? false;

  let body: unknown = null;
  if (isJson && xhr.responseText) {
    try {
      body = JSON.parse(xhr.responseText);
    } catch {
      // Not valid JSON despite content-type
      body = null;
    }
  }

  const intercepted: InterceptedResponse = {
    url,
    method,
    status: xhr.status,
    responseTime,
    body,
    contentType,
  };

  interceptCallback(intercepted);
}
