const GEMINI_ORIGIN = 'https://gemini.google.com';
const GEMINI_DATA_PATH_RE =
  /(?:\/_\/BardChatUi\/data\/|\/batchexecute(?:[/?#]|$)|\/StreamGenerate(?:[/?#]|$)|BardFrontendService)/i;
const CONV_ID_TOKEN_RE = /(?:\\?["'])c_([a-zA-Z0-9_-]{8,})(?:\\?["'])/g;
const WAITING_SIGNAL_RE =
  /(?:waiting[_\s-]?for[_\s-]?user|action[_\s-]?required|needs?[_\s-]?(?:approval|confirmation|attention)|confirmation[_\s-]?(?:card|required|prompt)|tool[_\s-]?(?:confirmation|approval)|approval[_\s-]?required|requires[_\s-]?(?:confirmation|approval)|pending[_\s-]?(?:approval|confirmation)|awaiting[_\s-]?(?:user|approval|confirmation)|permission[_\s-]?request|user[_\s-]?confirmation|remy-confirmation-card|spark-waiting-for-user)/i;

const RESERVED_CONV_IDS: ReadonlySet<string> = new Set([
  'settings',
  'extensions',
  'saved-info',
  'download',
]);

const MAX_PAYLOAD_SCAN_CHARS = 1_500_000;
const LOCAL_WINDOW_CHARS = 700;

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

export function extractWaitingConvIdsFromPayload(payload: string): string[] {
  if (!payload) {
    return [];
  }
  const bounded =
    payload.length > MAX_PAYLOAD_SCAN_CHARS ? payload.slice(0, MAX_PAYLOAD_SCAN_CHARS) : payload;

  if (!WAITING_SIGNAL_RE.test(bounded)) {
    return [];
  }

  const occurrences: Array<{ readonly convId: string; readonly index: number }> = [];
  const uniqueAll = new Set<string>();

  CONV_ID_TOKEN_RE.lastIndex = 0;
  let match = CONV_ID_TOKEN_RE.exec(bounded);
  while (match !== null) {
    const convId = match[1];
    if (convId && !RESERVED_CONV_IDS.has(convId.toLowerCase())) {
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
