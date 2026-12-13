import {
  extractRpcIdsFromUrl,
  extractWaitingConvIdsFromPayload,
  isGeminiDataEndpoint,
} from '../domain/networkSignalParser';

const PROBE_FLAG = '__agtNetProbeInstalled';
const PROBE_SOURCE = 'agt-net-probe';

interface ProbeWindow extends Window {
  [PROBE_FLAG]?: boolean;
  XMLHttpRequest?: typeof XMLHttpRequest;
}

export interface NetworkSignalMessage {
  readonly source: typeof PROBE_SOURCE;
  readonly convIds: readonly string[];
  readonly rpcids: string;
}

function resolveRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  return typeof input.url === 'string' ? input.url : '';
}

function dispatchSignal(win: Window, url: string, bodyText: string): void {
  const convIds = extractWaitingConvIdsFromPayload(bodyText);
  if (convIds.length === 0) {
    return;
  }
  const message: NetworkSignalMessage = {
    source: PROBE_SOURCE,
    convIds,
    rpcids: extractRpcIdsFromUrl(url, win.location.origin),
  };
  try {
    win.postMessage(message, win.location.origin);
  } catch {
    void 0;
  }
}

export function installNetworkProbe(win: Window): boolean {
  const probeWin = win as ProbeWindow;
  if (probeWin[PROBE_FLAG]) {
    return false;
  }
  probeWin[PROBE_FLAG] = true;

  const originalFetch = win.fetch?.bind(win);
  if (originalFetch) {
    win.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = resolveRequestUrl(input);
      const resultPromise = originalFetch(input, init);
      if (isGeminiDataEndpoint(url, win.location.origin)) {
        void resultPromise
          .then((response) => {
            if (!response || typeof response.clone !== 'function') {
              return;
            }
            return response
              .clone()
              .text()
              .then((text) => {
                dispatchSignal(win, url, text);
              });
          })
          .catch(() => undefined);
      }
      return resultPromise;
    };
  }

  const XhrCtor = probeWin.XMLHttpRequest;
  if (XhrCtor?.prototype) {
    const xhrUrls = new WeakMap<XMLHttpRequest, string>();
    const originalOpen = XhrCtor.prototype.open;
    const originalSend = XhrCtor.prototype.send;

    XhrCtor.prototype.open = function openPatched(
      method: string,
      url: string | URL,
      async?: boolean,
      username?: string | null,
      password?: string | null,
    ): void {
      try {
        xhrUrls.set(this, typeof url === 'string' ? url : url.href);
      } catch {
        void 0;
      }
      if (async === undefined) {
        originalOpen.call(this, method, url, true);
      } else {
        originalOpen.call(this, method, url, async, username ?? null, password ?? null);
      }
    };

    XhrCtor.prototype.send = function sendPatched(
      body?: Document | XMLHttpRequestBodyInit | null,
    ): void {
      const url = xhrUrls.get(this) ?? '';
      if (isGeminiDataEndpoint(url, win.location.origin)) {
        this.addEventListener(
          'load',
          () => {
            try {
              if (
                (this.responseType === '' || this.responseType === 'text') &&
                typeof this.responseText === 'string'
              ) {
                dispatchSignal(win, url, this.responseText);
              }
            } catch {
              void 0;
            }
          },
          { once: true },
        );
      }
      originalSend.call(this, body);
    };
  }

  return true;
}

if (typeof window !== 'undefined') {
  installNetworkProbe(window);
}
