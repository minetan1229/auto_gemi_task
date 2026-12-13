import type { LocaleRuleSet, SupportedLocale } from '../types';
import { DA_LOCALE_RULES } from './da';
import { DE_LOCALE_RULES } from './de';
import { EN_LOCALE_RULES } from './en';
import { ES_LOCALE_RULES } from './es';
import { FR_LOCALE_RULES } from './fr';
import { JA_LOCALE_RULES } from './ja';
import { KO_LOCALE_RULES } from './ko';
import { ZH_LOCALE_RULES } from './zh';

export const LOCALE_RULE_MAP: Readonly<Record<SupportedLocale, LocaleRuleSet>> = {
  en: EN_LOCALE_RULES,
  ja: JA_LOCALE_RULES,
  zh: ZH_LOCALE_RULES,
  ko: KO_LOCALE_RULES,
  es: ES_LOCALE_RULES,
  fr: FR_LOCALE_RULES,
  de: DE_LOCALE_RULES,
  da: DA_LOCALE_RULES,
};

export const ALL_LOCALE_RULE_SETS: readonly LocaleRuleSet[] = [
  EN_LOCALE_RULES,
  JA_LOCALE_RULES,
  ZH_LOCALE_RULES,
  KO_LOCALE_RULES,
  ES_LOCALE_RULES,
  FR_LOCALE_RULES,
  DE_LOCALE_RULES,
  DA_LOCALE_RULES,
];

function isSupportedLocale(value: string): value is SupportedLocale {
  return Object.prototype.hasOwnProperty.call(LOCALE_RULE_MAP, value);
}

function normalizeTitle(title: string): string {
  return title
    .normalize('NFKC')
    .replace(/\u200B|\u200C|\u200D|\uFEFF/g, '')
    .replace(/[\u00A0\u202F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const NORMALIZED_EMPTY_TASK_TITLES: ReadonlySet<string> = new Set(
  ALL_LOCALE_RULE_SETS.flatMap((ruleSet) =>
    ruleSet.emptyTaskTitles.map((title) => normalizeTitle(title)),
  ),
);

export function resolveLocaleFromLang(lang: string | undefined): SupportedLocale | undefined {
  if (!lang) {
    return undefined;
  }
  const trimmed = lang.trim().toLowerCase();
  if (!trimmed) {
    return undefined;
  }
  const primarySubtag = trimmed.split(/[-_]/)[0];
  if (!primarySubtag || !isSupportedLocale(primarySubtag)) {
    return undefined;
  }
  return primarySubtag;
}

export function getOrderedLocaleRuleSets(
  preferredLocale?: SupportedLocale,
): readonly LocaleRuleSet[] {
  if (!preferredLocale) {
    return ALL_LOCALE_RULE_SETS;
  }
  const preferredRuleSet = LOCALE_RULE_MAP[preferredLocale];
  if (preferredLocale === 'en') {
    return [preferredRuleSet];
  }
  return [preferredRuleSet, LOCALE_RULE_MAP.en];
}

export function isEmptyTaskTitle(title: string): boolean {
  const normalized = normalizeTitle(title);
  if (!normalized) {
    return true;
  }
  return NORMALIZED_EMPTY_TASK_TITLES.has(normalized);
}
