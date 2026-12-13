import {
  type MaZiqcSnapshotEntry,
  type ParsedConversationMeta,
  analyzeNetworkPayload,
  detectMaZiqcDeltas,
  extractRpcIdsFromUrl,
  isGeminiDataEndpoint,
} from '../domain/networkSignalParser';

const PROBE_FLAG = '__agtNetProbeInstalled';
const PROBE_SOURCE = 'agt-net-probe';
const CONTENT_SOURCE = 'agt-content';
const MAX_STREAM_BUFFER_CHARS = 1_500_000;
const PASSIVE_MAZIQC_FRESH_MS = 12_000;
const MAZIQC_ERROR_BACKOFF_MS = 300_000;
const MAX_BASELINE_ENTRIES = 200;
const ACCOUNT_PREFIX_RE = /^(\/u\/\d+)(?:\/|$)/;
const MAZIQC_FREQ_PAYLOAD = '[[["MaZiqc","[13,null,[0,null,1]]",null,"generic"]]]';

interface WizGlobalData {
  readonly SNlM0e?: unknown;
  readonly cfb2h?: unknown;
  readonly FdrFJe?: unknown;
}

interface ProbeWindow extends Window {
  [PROBE_FLAG]?: boolean;
  XMLHttpRequest?: typeof XMLHttpRequest;
  WIZ_global_data?: WizGlobalData;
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

interface ProbeState {
  readonly baseline: Map<string, MaZiqcSnapshotEntry>;
  lastMaZiqcSeenAt: number;
  pollInFlight: boolean;
  pollBackoffUntil: number;
  reqSeq: number;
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

function updateBaseline(
  baseline: Map<string, MaZiqcSnapshotEntry>,
  convs: readonly ParsedConversationMeta[],
): void {
  for (const meta of convs) {
    baseline.set(meta.convId, {
      updatedSec: meta.updatedSec,
      tailSig: meta.tailSig,
    });
  }
  if (baseline.size > MAX_BASELINE_ENTRIES) {
    const excess = baseline.size - MAX_BASELINE_ENTRIES;
    let removed = 0;
    for (const key of baseline.keys()) {
      baseline.delete(key);
      removed += 1;
      if (removed >= excess) {
        break;
      }
    }
  }
}

function createResponseStreamTracker(
  win: Window,
  url: string,
  state: ProbeState,
  nowFn: () => number,
): StreamTracker {
  const urlRpcIds = extractRpcIdsFromUrl(url, win.location.origin);
  let pending = '';
  let totalFrames = 0;
  let totalConvs = 0;
  const emittedConvIds = new Set<string>();
  const detectedRpcIds = new Set<string>();
  const knownTitles: Record<string, string> = {};

  const emitConvIds = (
    ids: readonly string[],
    rpcLabel: string,
    extraTitles?: Readonly<Record<string, string>>,
  ): void => {
    const fresh = ids.filter((id) => !emittedConvIds.has(id));
    if (fresh.length === 0) {
      return;
    }
    for (const id of fresh) {
      emittedConvIds.add(id);
    }
    const titles: Record<string, string> = {};
    let hasTitles = false;
    for (const id of fresh) {
      const title = extraTitles?.[id] ?? knownTitles[id];
      if (title) {
        titles[id] = title;
        hasTitles = true;
      }
    }
    const signal: NetworkSignalMessage = hasTitles
      ? { source: PROBE_SOURCE, convIds: fresh, titles, rpcids: rpcLabel }
      : { source: PROBE_SOURCE, convIds: fresh, rpcids: rpcLabel };
    postToWindow(win, signal);
  };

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

    const baseRpc = urlRpcIds || Array.from(detectedRpcIds).join(',').slice(0, 64);

    if (analysis.waitingConvIds.length > 0) {
      emitConvIds(analysis.waitingConvIds, baseRpc);
    }

    if (analysis.conversations.length > 0) {
      const nowMs = nowFn();
      state.lastMaZiqcSeenAt = nowMs;
      const deltas = detectMaZiqcDeltas(
        state.baseline,
        analysis.conversations,
        Math.floor(nowMs / 1_000),
      );
      updateBaseline(state.baseline, analysis.conversations);
      if (deltas.length > 0) {
        const deltaTitles: Record<string, string> = {};
        for (const d of deltas) {
          deltaTitles[d.convId] = d.title;
        }
        emitConvIds(
          deltas.map((d) => d.convId),
          `${baseRpc || 'MaZiqc'}:delta`,
          deltaTitles,
        );
      }
    }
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

async function consumeFetchResponse(
  win: Window,
  url: string,
  response: Response,
  state: ProbeState,
  nowFn: () => number,
): Promise<void> {
  if (!response || typeof response.clone !== 'function') {
    return;
  }
  const cloned = response.clone();
  const tracker = createResponseStreamTracker(win, url, state, nowFn);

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

function readWizTokens(win: ProbeWindow): { at: string; bl: string; fsid: string } | null {
  const wiz = win.WIZ_global_data;
  if (!wiz || typeof wiz !== 'object') {
    return null;
  }
  const at = typeof wiz.SNlM0e === 'string' ? wiz.SNlM0e : '';
  const bl = typeof wiz.cfb2h === 'string' ? wiz.cfb2h : '';
  const fsid =
    typeof wiz.FdrFJe === 'string' || typeof wiz.FdrFJe === 'number' ? String(wiz.FdrFJe) : '';
  if (!at || !bl) {
    return null;
  }
  return { at, bl, fsid };
}

async function runSameOriginMaZiqcPoll(
  win: ProbeWindow,
  originalFetch: typeof window.fetch,
  state: ProbeState,
  nowFn: () => number,
): Promise<void> {
  const now = nowFn();
  if (
    state.pollInFlight ||
    now < state.pollBackoffUntil ||
    now - state.lastMaZiqcSeenAt < PASSIVE_MAZIQC_FRESH_MS
  ) {
    return;
  }
  const tokens = readWizTokens(win);
  if (!tokens) {
    return;
  }
  state.pollInFlight = true;
  state.reqSeq += 1;
  try {
    const prefixMatch = ACCOUNT_PREFIX_RE.exec(win.location.pathname);
    const accountPrefix = prefixMatch?.[1] ?? '';
    const params = new URLSearchParams({
      rpcids: 'MaZiqc',
      'source-path': `${accountPrefix}/app`,
      bl: tokens.bl,
      _reqid: String(100_000 + state.reqSeq * 100_000),
      rt: 'c',
    });
    if (tokens.fsid) {
      params.set('f.sid', tokens.fsid);
    }
    const pollUrl = `${win.location.origin}${accountPrefix}/_/BardChatUi/data/batchexecute?${params.toString()}`;
    const body = new URLSearchParams({
      'f.req': MAZIQC_FREQ_PAYLOAD,
      at: tokens.at,
    }).toString();

    const response = await originalFetch(pollUrl, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
      },
      body,
    });
    if (!response || (typeof response.ok === 'boolean' && !response.ok)) {
      state.pollBackoffUntil = nowFn() + MAZIQC_ERROR_BACKOFF_MS;
      return;
    }
    await consumeFetchResponse(win, pollUrl, response, state, nowFn);
  } catch {
    state.pollBackoffUntil = nowFn() + MAZIQC_ERROR_BACKOFF_MS;
  } finally {
    state.pollInFlight = false;
  }
}

export function installNetworkProbe(win: Window, nowFn: () => number = () => Date.now()): boolean {
  const probeWin = win as ProbeWindow;
  if (probeWin[PROBE_FLAG]) {
    return false;
  }
  probeWin[PROBE_FLAG] = true;

  const state: ProbeState = {
    baseline: new Map(),
    lastMaZiqcSeenAt: 0,
    pollInFlight: false,
    pollBackoffUntil: 0,
    reqSeq: 0,
  };

  const originalFetch = win.fetch?.bind(win);
  if (originalFetch) {
    win.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = resolveRequestUrl(input);
      const resultPromise = originalFetch(input, init);
      if (isGeminiDataEndpoint(url, win.location.origin)) {
        void resultPromise
          .then((response) => consumeFetchResponse(win, url, response, state, nowFn))
          .catch(() => undefined);
      }
      return resultPromise;
    };

    win.addEventListener('message', (event: MessageEvent) => {
      if (event.source !== win || event.origin !== win.location.origin) {
        return;
      }
      const data = event.data as { source?: unknown; kind?: unknown } | null;
      if (data?.source === CONTENT_SOURCE && data.kind === 'poll-maziqc') {
        void runSameOriginMaZiqcPoll(probeWin, originalFetch, state, nowFn);
      }
    });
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
        const tracker = createResponseStreamTracker(win, url, state, nowFn);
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
