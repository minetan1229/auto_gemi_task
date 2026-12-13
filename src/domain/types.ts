export type SupportedLocale = 'en' | 'ja' | 'zh' | 'ko' | 'es' | 'fr' | 'de' | 'da';

export type UiLocale = 'en' | 'ja' | 'zh_CN' | 'zh_TW' | 'ko' | 'es' | 'fr' | 'de';

export type UiLocalePreference = 'auto' | UiLocale;

export interface LocaleRuleSet {
  readonly locale: SupportedLocale;
  readonly alwaysAllowPatterns: readonly RegExp[];
  readonly fallbackAllowPatterns: readonly RegExp[];
  readonly denyPatterns: readonly RegExp[];
  readonly emptyTaskTitles: readonly string[];
}

export interface ButtonCandidate {
  readonly id: string;
  readonly rawText: string;
  readonly disabled: boolean;
  readonly visible: boolean;
}

export type ApprovalActionType = 'always_allow' | 'fallback_allow';

export type ApprovalDecision =
  | {
      readonly matched: true;
      readonly candidateId: string;
      readonly actionType: ApprovalActionType;
      readonly matchedLocale: SupportedLocale;
      readonly normalizedText: string;
    }
  | {
      readonly matched: false;
      readonly reason: 'no_deny_guard' | 'blocklisted' | 'no_allow_button';
    };

export interface ApprovalMatchOptions {
  readonly allowFallback: boolean;
  readonly blocklist: readonly string[];
  readonly preferredLocale?: SupportedLocale;
}

export interface ExtensionSettings {
  readonly enabled: boolean;
  readonly patrolEnabled: boolean;
  readonly allowFallback: boolean;
  readonly flushStuckInput: boolean;
  readonly notifyOnApprove: boolean;
  readonly debugMode: boolean;
  readonly uiLocale: UiLocalePreference;
  readonly blocklist: readonly string[];
}

export const DEFAULT_SETTINGS: ExtensionSettings = {
  enabled: true,
  patrolEnabled: true,
  allowFallback: true,
  flushStuckInput: false,
  notifyOnApprove: true,
  debugMode: false,
  uiLocale: 'auto',
  blocklist: [],
};

export interface ApprovalLogEntry {
  readonly ts: number;
  readonly convId: string;
  readonly actionType: ApprovalActionType | 'flush_input';
  readonly ok: boolean;
}

export type DebugLogSource = 'content' | 'sw' | 'popup';

export interface DebugLogEntry {
  readonly ts: number;
  readonly source: DebugLogSource;
  readonly event: string;
  readonly detail: string;
}

export interface MutedFlagEntry {
  readonly mutedUntil: number;
  readonly strikes: number;
  readonly lastFlaggedAt: number;
}

export interface AutoTabState {
  readonly tabId: number;
  readonly convId: string;
  readonly createdAt: number;
  readonly domReadyAt: number | null;
  readonly lastActivityAt: number | null;
  readonly closeAt: number;
  readonly acted: boolean;
}

export interface FlaggedConversation {
  readonly convId: string;
  readonly url: string;
  readonly title: string;
}

export interface PatrolSessionState {
  readonly autoTabs: Readonly<Record<string, AutoTabState>>;
  readonly latchedFlags: Readonly<Record<string, number>>;
  readonly recentOpened: Readonly<Record<string, number>>;
  readonly lastTabOpenedAt: number;
}

export interface StoragePort {
  getSettings(): Promise<ExtensionSettings>;
  saveSettings(partial: Partial<ExtensionSettings>): Promise<ExtensionSettings>;
  getApprovalLogs(): Promise<ApprovalLogEntry[]>;
  appendApprovalLog(entry: ApprovalLogEntry): Promise<ApprovalLogEntry[]>;
  getDebugLogs(): Promise<DebugLogEntry[]>;
  appendDebugLog(entry: DebugLogEntry): Promise<DebugLogEntry[]>;
  clearDebugLogs(): Promise<void>;
  getMutedFlags(): Promise<Record<string, MutedFlagEntry>>;
  setMutedFlags(flags: Record<string, MutedFlagEntry>): Promise<void>;
  clearMutedFlags(): Promise<void>;
  getSessionState(): Promise<PatrolSessionState>;
  setSessionState(state: PatrolSessionState): Promise<void>;
}

export interface TabInfo {
  readonly id: number;
  readonly url?: string;
  readonly pendingUrl?: string;
  readonly active: boolean;
}

export interface TabPort {
  queryGeminiTabs(): Promise<TabInfo[]>;
  createBackgroundTab(url: string): Promise<TabInfo>;
  closeTab(tabId: number): Promise<void>;
  getTab(tabId: number): Promise<TabInfo | null>;
  setAutoDiscardable?: (tabId: number, autoDiscardable: boolean) => Promise<void>;
  sendPingToTab?: (tabId: number) => Promise<void>;
}

export type TabCommandMessage = {
  readonly type: 'PING_SCAN';
};

export type RuntimeMessage =
  | {
      readonly type: 'FLAGGED_CONVS';
      readonly convs: readonly FlaggedConversation[];
      readonly sidebarReady: boolean;
    }
  | {
      readonly type: 'NET_FLAGGED_CONVS';
      readonly convs: readonly FlaggedConversation[];
      readonly rpcids?: string;
    }
  | {
      readonly type: 'HEARTBEAT_STATUS';
      readonly convId: string;
      readonly domReady: boolean;
      readonly generating: boolean;
      readonly hasCard: boolean;
      readonly cardSkipped?: boolean;
      readonly acted: boolean;
    }
  | {
      readonly type: 'LOG_APPROVAL';
      readonly entry: ApprovalLogEntry;
    }
  | {
      readonly type: 'LOG_DEBUG';
      readonly entry: DebugLogEntry;
    }
  | {
      readonly type: 'CLEAR_DEBUG_LOGS';
    }
  | {
      readonly type: 'IS_AUTO_TAB';
    }
  | {
      readonly type: 'GET_STATE';
    }
  | {
      readonly type: 'RESET_MUTED_FLAGS';
    };

export interface IsAutoTabResponse {
  readonly isAutoTab: boolean;
  readonly convId: string | null;
}

export interface PopupStateResponse {
  readonly settings: ExtensionSettings;
  readonly logs: readonly ApprovalLogEntry[];
  readonly debugLogs: readonly DebugLogEntry[];
  readonly mutedCount: number;
  readonly activeAutoTabs: number;
}
