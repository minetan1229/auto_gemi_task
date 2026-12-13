import { describe, expect, it } from 'vitest';
import {
  ALL_LOCALE_RULE_SETS,
  LOCALE_RULE_MAP,
  getOrderedLocaleRuleSets,
  isEmptyTaskTitle,
  resolveLocaleFromLang,
} from '../../src/domain/locales/index';
import type { SupportedLocale } from '../../src/domain/types';

function matchesAny(patterns: readonly RegExp[], text: string): boolean {
  return patterns.some((pattern) => pattern.test(text));
}

describe('domain/locales registry and helpers', () => {
  const expectedLocales: readonly SupportedLocale[] = [
    'en',
    'ja',
    'zh',
    'ko',
    'es',
    'fr',
    'de',
    'da',
  ];

  it('registers all 8 supported locale rule sets without duplicates', () => {
    const locales = ALL_LOCALE_RULE_SETS.map((ruleSet) => ruleSet.locale);
    expect(locales).toHaveLength(expectedLocales.length);
    expect(new Set(locales)).toEqual(new Set(expectedLocales));

    for (const locale of expectedLocales) {
      const ruleSet = LOCALE_RULE_MAP[locale];
      expect(ruleSet.locale).toBe(locale);
      expect(ruleSet.alwaysAllowPatterns.length).toBeGreaterThan(0);
      expect(ruleSet.fallbackAllowPatterns.length).toBeGreaterThan(0);
      expect(ruleSet.denyPatterns.length).toBeGreaterThan(0);
      expect(ruleSet.emptyTaskTitles.length).toBeGreaterThan(0);
    }
  });

  it('resolves BCP 47 language tags to supported locales', () => {
    expect(resolveLocaleFromLang('en')).toBe('en');
    expect(resolveLocaleFromLang('en-US')).toBe('en');
    expect(resolveLocaleFromLang('en_GB')).toBe('en');
    expect(resolveLocaleFromLang('ja')).toBe('ja');
    expect(resolveLocaleFromLang('ja-JP')).toBe('ja');
    expect(resolveLocaleFromLang('JA-jp')).toBe('ja');
    expect(resolveLocaleFromLang('zh')).toBe('zh');
    expect(resolveLocaleFromLang('zh-CN')).toBe('zh');
    expect(resolveLocaleFromLang('zh-TW')).toBe('zh');
    expect(resolveLocaleFromLang('zh-Hant')).toBe('zh');
    expect(resolveLocaleFromLang('zh-Hans-CN')).toBe('zh');
    expect(resolveLocaleFromLang('ko-KR')).toBe('ko');
    expect(resolveLocaleFromLang('es-ES')).toBe('es');
    expect(resolveLocaleFromLang('es-419')).toBe('es');
    expect(resolveLocaleFromLang('fr-FR')).toBe('fr');
    expect(resolveLocaleFromLang('fr-CA')).toBe('fr');
    expect(resolveLocaleFromLang('de-DE')).toBe('de');
    expect(resolveLocaleFromLang('  de-AT  ')).toBe('de');
  });

  it('returns undefined for empty or unsupported language tags', () => {
    expect(resolveLocaleFromLang(undefined)).toBeUndefined();
    expect(resolveLocaleFromLang('')).toBeUndefined();
    expect(resolveLocaleFromLang('   ')).toBeUndefined();
    expect(resolveLocaleFromLang('pt-BR')).toBeUndefined();
    expect(resolveLocaleFromLang('it-IT')).toBeUndefined();
    expect(resolveLocaleFromLang('ru')).toBeUndefined();
  });

  it('returns ordered locale rule sets with preferred + en fallback and deduplication', () => {
    expect(getOrderedLocaleRuleSets(undefined)).toEqual(ALL_LOCALE_RULE_SETS);
    expect(getOrderedLocaleRuleSets()).toEqual(ALL_LOCALE_RULE_SETS);

    expect(getOrderedLocaleRuleSets('en')).toEqual([LOCALE_RULE_MAP.en]);
    expect(getOrderedLocaleRuleSets('ja')).toEqual([LOCALE_RULE_MAP.ja, LOCALE_RULE_MAP.en]);
    expect(getOrderedLocaleRuleSets('zh')).toEqual([LOCALE_RULE_MAP.zh, LOCALE_RULE_MAP.en]);
    expect(getOrderedLocaleRuleSets('ko')).toEqual([LOCALE_RULE_MAP.ko, LOCALE_RULE_MAP.en]);
    expect(getOrderedLocaleRuleSets('es')).toEqual([LOCALE_RULE_MAP.es, LOCALE_RULE_MAP.en]);
    expect(getOrderedLocaleRuleSets('fr')).toEqual([LOCALE_RULE_MAP.fr, LOCALE_RULE_MAP.en]);
    expect(getOrderedLocaleRuleSets('de')).toEqual([LOCALE_RULE_MAP.de, LOCALE_RULE_MAP.en]);
  });

  it('detects empty and placeholder task titles across all 8 locales with NFKC normalization', () => {
    const emptyTitles = [
      '',
      '   ',
      '\u00A0',
      '\u200B',
      'New chat',
      'new chat',
      'NEW CHAT',
      'Ｎｅｗ　ｃｈａｔ',
      'Untitled',
      '新しいチャット',
      '無題',
      '新对话',
      '无标题',
      '新對話',
      '無標題',
      '새 채팅',
      '제목 없음',
      'Nuevo chat',
      'Sin título',
      'Nouvelle discussion',
      'Sans titre',
      'Neuer Chat',
      'Unbenannt',
    ];

    for (const title of emptyTitles) {
      expect(isEmptyTaskTitle(title), `expected "${title}" to be empty`).toBe(true);
    }

    const nonEmptyTitles = [
      'Refactor domain layer',
      '旅行計画の相談',
      'API 設計レビュー',
      'Budget 2026',
    ];

    for (const title of nonEmptyTitles) {
      expect(isEmptyTaskTitle(title), `expected "${title}" to be non-empty`).toBe(false);
    }
  });
});

describe('per-locale confirmation button patterns', () => {
  it('matches English always-allow, fallback-allow, and deny patterns', () => {
    const en = LOCALE_RULE_MAP.en;
    expect(matchesAny(en.alwaysAllowPatterns, 'Always allow')).toBe(true);
    expect(matchesAny(en.alwaysAllowPatterns, 'Always allow this tool')).toBe(true);
    expect(matchesAny(en.fallbackAllowPatterns, 'Allow')).toBe(true);
    expect(matchesAny(en.fallbackAllowPatterns, 'Allow once')).toBe(true);
    expect(matchesAny(en.fallbackAllowPatterns, 'Continue')).toBe(true);
    expect(matchesAny(en.fallbackAllowPatterns, 'Confirm')).toBe(true);
    expect(matchesAny(en.denyPatterns, "Don't allow")).toBe(true);
    expect(matchesAny(en.denyPatterns, 'Do not allow')).toBe(true);
    expect(matchesAny(en.denyPatterns, 'Deny')).toBe(true);
    expect(matchesAny(en.denyPatterns, 'Decline')).toBe(true);
    expect(matchesAny(en.denyPatterns, 'Cancel')).toBe(true);
    expect(matchesAny(en.denyPatterns, 'No')).toBe(true);
    expect(matchesAny(en.fallbackAllowPatterns, "Don't allow")).toBe(false);
  });

  it('handles Japanese 許可しない vs 許可 and 常に許可する inflection', () => {
    const ja = LOCALE_RULE_MAP.ja;
    expect(matchesAny(ja.alwaysAllowPatterns, '常に許可')).toBe(true);
    expect(matchesAny(ja.alwaysAllowPatterns, '常に許可する')).toBe(true);
    expect(matchesAny(ja.alwaysAllowPatterns, '常に許可する (このツール)')).toBe(true);
    expect(matchesAny(ja.fallbackAllowPatterns, '許可')).toBe(true);
    expect(matchesAny(ja.fallbackAllowPatterns, '許可する')).toBe(true);
    expect(matchesAny(ja.fallbackAllowPatterns, '1回だけ許可')).toBe(true);
    expect(matchesAny(ja.fallbackAllowPatterns, '続行')).toBe(true);
    expect(matchesAny(ja.denyPatterns, '許可しない')).toBe(true);
    expect(matchesAny(ja.denyPatterns, '常に許可しない')).toBe(true);
    expect(matchesAny(ja.denyPatterns, '拒否')).toBe(true);
    expect(matchesAny(ja.denyPatterns, 'キャンセル')).toBe(true);
    expect(matchesAny(ja.fallbackAllowPatterns, '許可しない')).toBe(false);
    expect(matchesAny(ja.alwaysAllowPatterns, '常に許可しない')).toBe(false);
  });

  it('handles Chinese Simplified and Traditional patterns', () => {
    const zh = LOCALE_RULE_MAP.zh;
    expect(matchesAny(zh.alwaysAllowPatterns, '始终允许')).toBe(true);
    expect(matchesAny(zh.alwaysAllowPatterns, '总是允许')).toBe(true);
    expect(matchesAny(zh.alwaysAllowPatterns, '一律允許')).toBe(true);
    expect(matchesAny(zh.alwaysAllowPatterns, '始終允許')).toBe(true);
    expect(matchesAny(zh.fallbackAllowPatterns, '允许')).toBe(true);
    expect(matchesAny(zh.fallbackAllowPatterns, '仅允许一次')).toBe(true);
    expect(matchesAny(zh.fallbackAllowPatterns, '允許')).toBe(true);
    expect(matchesAny(zh.fallbackAllowPatterns, '僅允許一次')).toBe(true);
    expect(matchesAny(zh.denyPatterns, '不允许')).toBe(true);
    expect(matchesAny(zh.denyPatterns, '拒绝')).toBe(true);
    expect(matchesAny(zh.denyPatterns, '不允許')).toBe(true);
    expect(matchesAny(zh.denyPatterns, '拒絕')).toBe(true);
    expect(matchesAny(zh.denyPatterns, '取消')).toBe(true);
  });

  it('handles Korean 허용 안 함 and 허용하지 않음 negations', () => {
    const ko = LOCALE_RULE_MAP.ko;
    expect(matchesAny(ko.alwaysAllowPatterns, '항상 허용')).toBe(true);
    expect(matchesAny(ko.fallbackAllowPatterns, '허용')).toBe(true);
    expect(matchesAny(ko.fallbackAllowPatterns, '한 번만 허용')).toBe(true);
    expect(matchesAny(ko.fallbackAllowPatterns, '계속')).toBe(true);
    expect(matchesAny(ko.denyPatterns, '허용 안 함')).toBe(true);
    expect(matchesAny(ko.denyPatterns, '허용하지 않음')).toBe(true);
    expect(matchesAny(ko.denyPatterns, '거부')).toBe(true);
    expect(matchesAny(ko.denyPatterns, '취소')).toBe(true);
    expect(matchesAny(ko.fallbackAllowPatterns, '허용 안 함')).toBe(false);
    expect(matchesAny(ko.fallbackAllowPatterns, '허용하지 않음')).toBe(false);
  });

  it('handles Spanish confirmation patterns', () => {
    const es = LOCALE_RULE_MAP.es;
    expect(matchesAny(es.alwaysAllowPatterns, 'Permitir siempre')).toBe(true);
    expect(matchesAny(es.alwaysAllowPatterns, 'Siempre permitir')).toBe(true);
    expect(matchesAny(es.fallbackAllowPatterns, 'Permitir')).toBe(true);
    expect(matchesAny(es.fallbackAllowPatterns, 'Permitir una vez')).toBe(true);
    expect(matchesAny(es.fallbackAllowPatterns, 'Continuar')).toBe(true);
    expect(matchesAny(es.denyPatterns, 'No permitir')).toBe(true);
    expect(matchesAny(es.denyPatterns, 'Denegar')).toBe(true);
    expect(matchesAny(es.denyPatterns, 'Rechazar')).toBe(true);
    expect(matchesAny(es.denyPatterns, 'Cancelar')).toBe(true);
  });

  it('handles French confirmation patterns', () => {
    const fr = LOCALE_RULE_MAP.fr;
    expect(matchesAny(fr.alwaysAllowPatterns, 'Toujours autoriser')).toBe(true);
    expect(matchesAny(fr.alwaysAllowPatterns, 'Autoriser toujours')).toBe(true);
    expect(matchesAny(fr.fallbackAllowPatterns, 'Autoriser')).toBe(true);
    expect(matchesAny(fr.fallbackAllowPatterns, 'Autoriser une fois')).toBe(true);
    expect(matchesAny(fr.fallbackAllowPatterns, 'Continuer')).toBe(true);
    expect(matchesAny(fr.denyPatterns, 'Ne pas autoriser')).toBe(true);
    expect(matchesAny(fr.denyPatterns, 'Refuser')).toBe(true);
    expect(matchesAny(fr.denyPatterns, 'Annuler')).toBe(true);
  });

  it('handles German mid-sentence negation and confirmation patterns', () => {
    const de = LOCALE_RULE_MAP.de;
    expect(matchesAny(de.alwaysAllowPatterns, 'Immer zulassen')).toBe(true);
    expect(matchesAny(de.alwaysAllowPatterns, 'Immer erlauben')).toBe(true);
    expect(matchesAny(de.fallbackAllowPatterns, 'Zulassen')).toBe(true);
    expect(matchesAny(de.fallbackAllowPatterns, 'Erlauben')).toBe(true);
    expect(matchesAny(de.fallbackAllowPatterns, 'Fortfahren')).toBe(true);
    expect(matchesAny(de.denyPatterns, 'Nicht zulassen')).toBe(true);
    expect(matchesAny(de.denyPatterns, 'Diesmal nicht zulassen')).toBe(true);
    expect(matchesAny(de.denyPatterns, 'Aktion nicht erlauben')).toBe(true);
    expect(matchesAny(de.denyPatterns, 'Ablehnen')).toBe(true);
    expect(matchesAny(de.denyPatterns, 'Abbrechen')).toBe(true);
  });
});
