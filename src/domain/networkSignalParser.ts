const GEMINI_ORIGIN = 'https://gemini.google.com';
const GEMINI_DATA_PATH_RE =
  /(?:\/_\/BardChatUi\/data\/|\/batchexecute(?:[/?#]|$)|\/StreamGenerate(?:[/?#]|$)|BardFrontendService)/i;
const CONV_ID_TOKEN_RE = /(?:\\?["'])c_([a-zA-Z0-9_-]{8,})(?:\\?["'])/g;
const CONV_ID_EXACT_RE = /^c_([a-zA-Z0-9_-]{8,})$/;
const WAITING_SIGNAL_RE =
  /(?:waiting[_\s-]?for[_\s-]?user|action[_\s-]?required|needs?[_\s-]?(?:approval|confirmation|attention)|confirmation[_\s-]?(?:card|required|prompt)|tool[_\s-]?(?:confirmation|approval)|approval[_\s-]?required|requires[_\s-]?(?:confirmation|approval)|pending[_\s-]?(?:approval|confirmation)|awaiting[_\s-]?(?:user|approval|confirmation)|permission[_\s-]?request|user[_\s-]?confirmation|remy-confirmation-card(?:-v2)?|spark-waiting-for-user)/i;
const LENGTH_LINE_RE = /^\d+$/;

const RESERVED_CONV_IDS: ReadonlySet<string> = new Set([
  'settings',
  'extensions',
  'saved-info',
  'download',
]);

const MAX_PAYLOAD_SCAN_CHARS = 1_500_000;
const LOCAL_WINDOW_CHARS = 700;
const MAX_WALK_DEPTH = 14;
const MAX_WALK_NODES = 8_000;
const MIN_EPOCH_SEC = 1_600_000_000;
const RECENT_NEW_CONV_WINDOW_SEC = 120;
const MAX_DELTA_BATCH = 3;

export interface WrbFrame {
  readonly rpcId: string;
  readonly payload: unknown;
  readonly rawInner: string;
}

export interface ParsedConversationMeta {
  readonly convId: string;
  readonly title: string;
  readonly updatedSec: number | null;
  readonly tailSig: string;
}

export interface MaZiqcSnapshotEntry {
  readonly updatedSec: number | null;
  readonly tailSig: string;
}

export interface NetworkPayloadAnalysis {
  readonly frameCount: number;
  readonly rpcIds: readonly string[];
  readonly conversations: readonly ParsedConversationMeta[];
  readonly waitingConvIds: readonly string[];
}

function isValidConvId(convId: string): boolean {
  return convId.length >= 8 && !RESERVED_CONV_IDS.has(convId.toLowerCase());
}

function tryJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function isGeminiDataEndpoint(rawUrl: string, baseOrigin = GEMINI_ORIGIN): boolean {
  if (!rawUrl) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl, baseOrigin);
  } catch {
    return false;
  }
  if (parsed.origin !== GEMINI_ORIGIN) {
    return false;
  }
  return GEMINI_DATA_PATH_RE.test(parsed.pathname);
}

export function extractRpcIdsFromUrl(rawUrl: string, baseOrigin = GEMINI_ORIGIN): string {
  try {
    const parsed = new URL(rawUrl, baseOrigin);
    return (parsed.searchParams.get('rpcids') ?? '').slice(0, 64);
  } catch {
    return '';
  }
}

function stripXssiPrefix(raw: string): string {
  const trimmed = raw.trimStart();
  if (trimmed.startsWith(")]}'")) {
    return trimmed.slice(4).trimStart();
  }
  return trimmed;
}

function collectWrbFromEnvelope(parsed: unknown, frames: WrbFrame[]): void {
  if (!Array.isArray(parsed)) {
    return;
  }
  for (const row of parsed) {
    if (!Array.isArray(row) || row[0] !== 'wrb.fr' || typeof row[1] !== 'string') {
      continue;
    }
    const rpcId = row[1];
    const rawInner = typeof row[2] === 'string' ? row[2] : '';
    const payload = rawInner.length > 0 ? (tryJsonParse(rawInner) ?? null) : null;
    frames.push({ rpcId, payload, rawInner });
  }
}

export function parseBatchexecuteFrames(raw: string): WrbFrame[] {
  if (!raw) {
    return [];
  }
  const bounded = raw.length > MAX_PAYLOAD_SCAN_CHARS ? raw.slice(0, MAX_PAYLOAD_SCAN_CHARS) : raw;
  const cleaned = stripXssiPrefix(bounded);
  if (!cleaned) {
    return [];
  }

  const frames: WrbFrame[] = [];
  const lines = cleaned.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || LENGTH_LINE_RE.test(line) || line[0] !== '[') {
      continue;
    }
    const parsed = tryJsonParse(line);
    if (parsed !== undefined) {
      collectWrbFromEnvelope(parsed, frames);
    }
  }
  return frames;
}

function extractEpochSecFromTuple(tuple: readonly unknown[]): number | null {
  for (const field of tuple) {
    if (
      Array.isArray(field) &&
      field.length >= 1 &&
      typeof field[0] === 'number' &&
      Number.isFinite(field[0]) &&
      field[0] >= MIN_EPOCH_SEC
    ) {
      return Math.floor(field[0]);
    }
  }
  return null;
}

function buildTailSignature(tuple: readonly unknown[]): string {
  if (tuple.length <= 6) {
    return '';
  }
  try {
    return JSON.stringify(tuple.slice(6)).slice(0, 128);
  } catch {
    return '';
  }
}

export function extractMaZiqcConversations(payload: unknown): ParsedConversationMeta[] {
  if (!Array.isArray(payload)) {
    return [];
  }
  const results: ParsedConversationMeta[] = [];
  const seen = new Set<string>();
  let visited = 0;

  const visit = (node: unknown, depth: number): void => {
    if (depth > MAX_WALK_DEPTH || visited >= MAX_WALK_NODES || !Array.isArray(node)) {
      return;
    }
    visited += 1;

    if (node.length >= 2 && typeof node[0] === 'string') {
      const idMatch = CONV_ID_EXACT_RE.exec(node[0]);
      const convId = idMatch?.[1];
      if (convId && isValidConvId(convId) && !seen.has(convId)) {
        seen.add(convId);
        const title =
          typeof node[1] === 'string' && node[1].trim().length > 0 ? node[1].trim() : convId;
        const updatedSec = extractEpochSecFromTuple(node);
        const tailSig = buildTailSignature(node);
        results.push({ convId, title, updatedSec, tailSig });
        return;
      }
    }

    for (const child of node) {
      if (Array.isArray(child)) {
        visit(child, depth + 1);
      }
    }
  };

  visit(payload, 0);
  return results;
}

export function detectMaZiqcDeltas(
  baseline: ReadonlyMap<string, MaZiqcSnapshotEntry>,
  current: readonly ParsedConversationMeta[],
  nowSec: number,
): ParsedConversationMeta[] {
  if (baseline.size === 0 || current.length === 0) {
    return [];
  }

  const changed: ParsedConversationMeta[] = [];
  for (const meta of current) {
    const prev = baseline.get(meta.convId);
    if (prev !== undefined) {
      const timeAdvanced =
        meta.updatedSec !== null && (prev.updatedSec === null || meta.updatedSec > prev.updatedSec);
      const statusChanged = meta.tailSig !== prev.tailSig;
      if (timeAdvanced || statusChanged) {
        changed.push(meta);
      }
    } else if (
      meta.updatedSec !== null &&
      nowSec - meta.updatedSec >= -60 &&
      nowSec - meta.updatedSec <= RECENT_NEW_CONV_WINDOW_SEC
    ) {
      changed.push(meta);
    }
    if (changed.length >= MAX_DELTA_BATCH) {
      break;
    }
  }
  return changed;
}

interface SubtreeScanResult {
  readonly convIds: readonly string[];
  readonly hasWaiting: boolean;
}

function extractWaitingFromStructuredPayload(payload: unknown): string[] {
  if (payload === null || payload === undefined) {
    return [];
  }
  const matched = new Set<string>();
  const allConvIds = new Set<string>();
  let anyWaiting = false;
  let visited = 0;

  const walk = (node: unknown, depth: number): SubtreeScanResult => {
    if (
      depth > MAX_WALK_DEPTH ||
      visited >= MAX_WALK_NODES ||
      node === null ||
      node === undefined
    ) {
      return { convIds: [], hasWaiting: false };
    }
    visited += 1;

    if (typeof node === 'string') {
      const idMatch = CONV_ID_EXACT_RE.exec(node);
      const convId = idMatch?.[1];
      const convIds: string[] = [];
      if (convId && isValidConvId(convId)) {
        allConvIds.add(convId);
        convIds.push(convId);
      }
      const hasWaiting = WAITING_SIGNAL_RE.test(node);
      if (hasWaiting) {
        anyWaiting = true;
      }
      return { convIds, hasWaiting };
    }

    if (typeof node !== 'object') {
      return { convIds: [], hasWaiting: false };
    }

    const entries = Array.isArray(node) ? node : Object.values(node as Record<string, unknown>);
    const localConvIds = new Set<string>();
    let localWaiting = false;

    for (const entry of entries) {
      const child = walk(entry, depth + 1);
      for (const id of child.convIds) {
        localConvIds.add(id);
      }
      if (child.hasWaiting) {
        localWaiting = true;
      }
    }

    if (localWaiting && localConvIds.size === 1) {
      for (const id of localConvIds) {
        matched.add(id);
      }
    }

    return {
      convIds: Array.from(localConvIds),
      hasWaiting: localWaiting,
    };
  };

  walk(payload, 0);

  if (anyWaiting && allConvIds.size === 1) {
    for (const id of allConvIds) {
      matched.add(id);
    }
  }

  return Array.from(matched);
}

function extractWaitingConvIdsFromRawText(bounded: string): string[] {
  if (!WAITING_SIGNAL_RE.test(bounded)) {
    return [];
  }

  const occurrences: Array<{ readonly convId: string; readonly index: number }> = [];
  const uniqueAll = new Set<string>();

  CONV_ID_TOKEN_RE.lastIndex = 0;
  let match = CONV_ID_TOKEN_RE.exec(bounded);
  while (match !== null) {
    const convId = match[1];
    if (convId && isValidConvId(convId)) {
      uniqueAll.add(convId);
      occurrences.push({ convId, index: match.index });
    }
    match = CONV_ID_TOKEN_RE.exec(bounded);
  }

  if (uniqueAll.size === 0) {
    return [];
  }

  if (uniqueAll.size === 1) {
    return Array.from(uniqueAll);
  }

  const matchedIds = new Set<string>();
  for (const item of occurrences) {
    const start = Math.max(0, item.index - LOCAL_WINDOW_CHARS);
    const end = Math.min(bounded.length, item.index + LOCAL_WINDOW_CHARS);
    if (WAITING_SIGNAL_RE.test(bounded.slice(start, end))) {
      matchedIds.add(item.convId);
    }
  }

  return Array.from(matchedIds);
}

export function analyzeNetworkPayload(payload: string): NetworkPayloadAnalysis {
  if (!payload) {
    return {
      frameCount: 0,
      rpcIds: [],
      conversations: [],
      waitingConvIds: [],
    };
  }

  const bounded =
    payload.length > MAX_PAYLOAD_SCAN_CHARS ? payload.slice(0, MAX_PAYLOAD_SCAN_CHARS) : payload;
  const frames = parseBatchexecuteFrames(bounded);

  if (frames.length === 0) {
    return {
      frameCount: 0,
      rpcIds: [],
      conversations: [],
      waitingConvIds: extractWaitingConvIdsFromRawText(bounded),
    };
  }

  const rpcIdSet = new Set<string>();
  const convMap = new Map<string, ParsedConversationMeta>();
  const waitingSet = new Set<string>();

  for (const frame of frames) {
    rpcIdSet.add(frame.rpcId);

    const metaList = extractMaZiqcConversations(frame.payload);
    for (const meta of metaList) {
      if (!convMap.has(meta.convId)) {
        convMap.set(meta.convId, meta);
      }
    }

    const structuredWaiting = extractWaitingFromStructuredPayload(frame.payload);
    for (const convId of structuredWaiting) {
      waitingSet.add(convId);
    }

    if (structuredWaiting.length === 0 && frame.rawInner.length > 0) {
      for (const convId of extractWaitingConvIdsFromRawText(frame.rawInner)) {
        waitingSet.add(convId);
      }
    }
  }

  return {
    frameCount: frames.length,
    rpcIds: Array.from(rpcIdSet),
    conversations: Array.from(convMap.values()),
    waitingConvIds: Array.from(waitingSet),
  };
}

export function extractWaitingConvIdsFromPayload(payload: string): string[] {
  return [...analyzeNetworkPayload(payload).waitingConvIds];
}
