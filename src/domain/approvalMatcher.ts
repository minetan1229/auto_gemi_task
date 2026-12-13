import type {
  ApprovalActionType,
  ApprovalDecision,
  ApprovalMatchOptions,
  ButtonCandidate,
  LocaleRuleSet,
  SupportedLocale,
} from './types';

const ZERO_WIDTH_PATTERN = /(?:\u200B|\u200C|\u200D|\uFEFF)/g;
const NBSP_PATTERN = /[\u00A0\u202F]/g;
const RIGHT_SINGLE_QUOTE_PATTERN = /\u2019/g;
const WHITESPACE_PATTERN = /\s+/g;

const DESTRUCTIVE_VERB_PATTERN =
  /(?:\b(?:delete|löschen|supprimer|eliminar|sign\s+out|remove\s+all|format\s+disk|slet|fjern\s+alle|log\s+ud|rm\s+-rf|drop\s+(?:table|database)|truncate\s+table|wipe\s+(?:disk|data|all)|erase\s+all|destroy|factory\s+reset)\b|削除|消去|破棄|初期化|删除|刪除|삭제|ログアウト|サインアウト)/i;

interface NormalizedCandidate {
  readonly candidate: ButtonCandidate;
  readonly normalizedText: string;
}

export function normalizeText(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(ZERO_WIDTH_PATTERN, '')
    .replace(NBSP_PATTERN, ' ')
    .replace(RIGHT_SINGLE_QUOTE_PATTERN, "'")
    .replace(WHITESPACE_PATTERN, ' ')
    .trim();
}

export function isBlocklisted(containerText: string, blocklist: readonly string[]): boolean {
  if (blocklist.length === 0) {
    return false;
  }
  const normalizedContainer = normalizeText(containerText).toLowerCase();
  if (normalizedContainer.length === 0) {
    return false;
  }
  for (const entry of blocklist) {
    const normalizedEntry = normalizeText(entry).toLowerCase();
    if (normalizedEntry.length === 0) {
      continue;
    }
    if (normalizedContainer.includes(normalizedEntry)) {
      return true;
    }
  }
  return false;
}

export function hasDestructiveVerb(normalizedText: string): boolean {
  return DESTRUCTIVE_VERB_PATTERN.test(normalizedText);
}

function matchesAnyPattern(text: string, patterns: readonly RegExp[]): boolean {
  for (const pattern of patterns) {
    if (pattern.test(text)) {
      return true;
    }
  }
  return false;
}

function matchesAnyDeny(normalizedText: string, ruleSets: readonly LocaleRuleSet[]): boolean {
  for (const ruleSet of ruleSets) {
    if (matchesAnyPattern(normalizedText, ruleSet.denyPatterns)) {
      return true;
    }
  }
  return false;
}

function selectActiveRuleSets(
  ruleSets: readonly LocaleRuleSet[],
  preferredLocale?: SupportedLocale,
): readonly LocaleRuleSet[] {
  if (preferredLocale === undefined) {
    return ruleSets;
  }
  const preferred = ruleSets.find((ruleSet) => ruleSet.locale === preferredLocale);
  if (preferred === undefined) {
    return ruleSets;
  }
  if (preferredLocale === 'en') {
    return [preferred];
  }
  const english = ruleSets.find((ruleSet) => ruleSet.locale === 'en');
  return english !== undefined ? [preferred, english] : [preferred];
}

function findMatchingCandidate(
  candidates: readonly NormalizedCandidate[],
  activeRuleSets: readonly LocaleRuleSet[],
  actionType: ApprovalActionType,
): ApprovalDecision | null {
  for (const ruleSet of activeRuleSets) {
    const patterns =
      actionType === 'always_allow' ? ruleSet.alwaysAllowPatterns : ruleSet.fallbackAllowPatterns;
    for (const item of candidates) {
      if (matchesAnyPattern(item.normalizedText, patterns)) {
        return {
          matched: true,
          candidateId: item.candidate.id,
          actionType,
          matchedLocale: ruleSet.locale,
          normalizedText: item.normalizedText,
        };
      }
    }
  }
  return null;
}

export function matchesAnyAllowText(rawText: string, ruleSets: readonly LocaleRuleSet[]): boolean {
  const normalized = normalizeText(rawText);
  if (normalized.length === 0 || ruleSets.length === 0) {
    return false;
  }
  if (matchesAnyDeny(normalized, ruleSets) || hasDestructiveVerb(normalized)) {
    return false;
  }
  for (const ruleSet of ruleSets) {
    if (
      matchesAnyPattern(normalized, ruleSet.alwaysAllowPatterns) ||
      matchesAnyPattern(normalized, ruleSet.fallbackAllowPatterns)
    ) {
      return true;
    }
  }
  return false;
}

export function matchApprovalButton(
  containerText: string,
  candidates: readonly ButtonCandidate[],
  ruleSets: readonly LocaleRuleSet[],
  options: ApprovalMatchOptions,
): ApprovalDecision {
  if (ruleSets.length === 0) {
    throw new Error('At least one LocaleRuleSet is required');
  }

  if (
    isBlocklisted(containerText, options.blocklist) ||
    hasDestructiveVerb(normalizeText(containerText))
  ) {
    return { matched: false, reason: 'blocklisted' };
  }

  const activeRuleSets = selectActiveRuleSets(ruleSets, options.preferredLocale);
  const normalizedCandidates: readonly NormalizedCandidate[] = candidates.map((candidate) => ({
    candidate,
    normalizedText: normalizeText(candidate.rawText),
  }));

  const hasDenyCandidate = normalizedCandidates.some((item) =>
    matchesAnyDeny(item.normalizedText, activeRuleSets),
  );
  if (!hasDenyCandidate) {
    return { matched: false, reason: 'no_deny_guard' };
  }

  const safeCandidates = normalizedCandidates.filter(
    (item) =>
      !matchesAnyDeny(item.normalizedText, activeRuleSets) &&
      !hasDestructiveVerb(item.normalizedText),
  );

  const eligibleCandidates = safeCandidates.filter(
    (item) => !item.candidate.disabled && item.candidate.visible,
  );

  const alwaysMatch = findMatchingCandidate(eligibleCandidates, activeRuleSets, 'always_allow');
  if (alwaysMatch !== null) {
    return alwaysMatch;
  }

  if (options.allowFallback) {
    const fallbackMatch = findMatchingCandidate(
      eligibleCandidates,
      activeRuleSets,
      'fallback_allow',
    );
    if (fallbackMatch !== null) {
      return fallbackMatch;
    }
  }

  return { matched: false, reason: 'no_allow_button' };
}
