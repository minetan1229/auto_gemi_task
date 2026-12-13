import {
  analyzeNetworkPayload,
  extractRpcIdsFromUrl,
  isGeminiDataEndpoint,
} from '../domain/networkSignalParser';

const PROBE_FLAG = '__agtNetProbeInstalled';
const PROBE_SOURCE = 'agt-net-probe';
const MAX_STREAM_BUFFER_CHARS = 1_500_000;

interface ProbeWindow extends Window {
  [PROBE_FLAG]?: boolean;
  XMLHttpRequest?: typeof XMLHttpRequest;
}

export interface NetworkSignalMessage {
  readonly source: typeof PROBE_SOURCE;
  readonly kind?: 'signal';
  readonly convIds: readonly string[];
  readonly titles?: Readonly<Record<string, string>>;
  readonly rpcids: string;
}

export interface NetworkTelemetryMessage {
  readonly source: typeof PROBE_SOURCE;
  readonly kind: 'telemetry';
  readonly rpcids: string;
  readonly frameCount: number;
  readonly convCount: number;
  readonly matchedCount: number;
}

interface StreamTracker {
  pushText(chunk: string): void;
  finish(): void;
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

function postToWindow(win: Window, message: NetworkSignalMessage | NetworkTelemetryMessage): void {
  try {
    win.postMessage(message, win.location.origin);
  } catch {
    void 0;
  }
}

function createResponseStreamTracker(win: Window, url: string): StreamTracker {
  const urlRpcIds = extractRpcIdsFromUrl(url, win.location.origin);
  let pending = '';
  let totalFrames = 0;
  let totalConvs = 0;
  const emittedConvIds = new Set<string>();
  const detectedRpcIds = new Set<string>();
  const knownTitles: Record<string, string> = {};

  const processSegment = (segment: string): void => {
    if (!segment.trim()) {
      return;
    }
    const analysis = analyzeNetworkPayload(segment);
    totalFrames += analysis.frameCount;
    totalConvs += analysis.conversations.length;
    for (const id of analysis.rpcIds) {
      detectedRpcIds.add(id);
    }
    for (const meta of analysis.conversations) {
      knownTitles[meta.convId] = meta.title;
    }

    const freshWaiting = analysis.waitingConvIds.filter((id) => !emittedConvIds.has(id));
    if (freshWaiting.length === 0) {
      return;
    }
    for (const id of freshWaiting) {
      emittedConvIds.add(id);
    }

    const titles: Record<string, string> = {};
    let hasTitles = false;
    for (const id of freshWaiting) {
      const title = knownTitles[id];
      if (title) {
        titles[id] = title;
        hasTitles = true;
      }
    }

    const rpcids = urlRpcIds || Array.from(detectedRpcIds).join(',').slice(0, 64);
    const signal: NetworkSignalMessage = hasTitles
      ? { source: PROBE_SOURCE, convIds: freshWaiting, titles, rpcids }
      : { source: PROBE_SOURCE, convIds: freshWaiting, rpcids };
    postToWindow(win, signal);
  };

  return {
    pushText(chunk: string): void {
      if (!chunk) {
        return;
      }
      pending += chunk;
      if (pending.length > MAX_STREAM_BUFFER_CHARS) {
        pending = pending.slice(pending.length - MAX_STREAM_BUFFER_CHARS);
      }
      const lastNewline = pending.lastIndexOf('\n');
      if (lastNewline < 0) {
        return;
      }
      const completeLines = pending.slice(0, lastNewline);
      pending = pending.slice(lastNewline + 1);
      processSegment(completeLines);
    },
    finish(): void {
      if (pending.length > 0) {
        const remaining = pending;
        pending = '';
        processSegment(remaining);
      }
      if (totalFrames > 0 || emittedConvIds.size > 0 || urlRpcIds.length > 0) {
        const rpcids = urlRpcIds || Array.from(detectedRpcIds).join(',').slice(0, 64);
        postToWindow(win, {
          source: PROBE_SOURCE,
          kind: 'telemetry',
          rpcids,
          frameCount: totalFrames,
          convCount: totalConvs,
          matchedCount: emittedConvIds.size,
        });
      }
    },
  };
}

async function consumeFetchResponse(win: Window, url: string, response: Response): Promise<void> {
  if (!response || typeof response.clone !== 'function') {
    return;
  }
  const cloned = response.clone();
  const tracker = createResponseStreamTracker(win, url);

  if (cloned.body && typeof cloned.body.getReader === 'function') {
    const reader = cloned.body.getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (value) {
          tracker.pushText(decoder.decode(value, { stream: true }));
        }
      }
      const tail = decoder.decode();
      if (tail) {
        tracker.pushText(tail);
      }
    } finally {
      tracker.finish();
    }
    return;
  }

  if (typeof cloned.text === 'function') {
    const text = await cloned.text();
    tracker.pushText(text);
    tracker.finish();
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
          .then((response) => consumeFetchResponse(win, url, response))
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
        const tracker = createResponseStreamTracker(win, url);
        let processedLength = 0;

        const readIncremental = (): void => {
          try {
            if (
              (this.responseType === '' || this.responseType === 'text') &&
              typeof this.responseText === 'string' &&
              this.responseText.length > processedLength
            ) {
              const delta = this.responseText.slice(processedLength);
              processedLength = this.responseText.length;
              tracker.pushText(delta);
            }
          } catch {
            void 0;
          }
        };

        this.addEventListener('progress', readIncremental);
        this.addEventListener(
          'load',
          () => {
            readIncremental();
            tracker.finish();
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
