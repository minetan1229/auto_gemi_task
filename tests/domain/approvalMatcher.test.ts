import { describe, expect, it } from 'vitest';
import {
  hasDestructiveVerb,
  isBlocklisted,
  matchApprovalButton,
  matchesAnyAllowText,
  normalizeText,
} from '../../src/domain/approvalMatcher';
import type { ButtonCandidate, LocaleRuleSet } from '../../src/domain/types';

const EN_RULES: LocaleRuleSet = {
  locale: 'en',
  alwaysAllowPatterns: [/^(?:always\s+allow|allow\s+always)\b/i],
  fallbackAllowPatterns: [/^(?:allow\s+once|allow)\b/i],
  denyPatterns: [/^(?:don't\s+allow|do\s+not\s+allow|deny|decline|cancel)\b/i],
  emptyTaskTitles: ['New chat'],
};

const JA_RULES: LocaleRuleSet = {
  locale: 'ja',
  alwaysAllowPatterns: [/^(?:常に許可(?:する)?|いつも許可(?:する)?)/],
  fallbackAllowPatterns: [/^(?:今回のみ許可(?:する)?|許可(?:する)?)/],
  denyPatterns: [/^(?:許可しない|拒否|キャンセル)/],
  emptyTaskTitles: ['新しいチャット'],
};

const KO_RULES: LocaleRuleSet = {
  locale: 'ko',
  alwaysAllowPatterns: [/^(?:항상\s*허용)/],
  fallbackAllowPatterns: [/^(?:한\s*번만\s*허용|허용)/],
  denyPatterns: [/^(?:허용\s*안\s*함|허용하지\s*않음|거부|취소)/],
  emptyTaskTitles: ['새 채팅'],
};

const DE_RULES: LocaleRuleSet = {
  locale: 'de',
  alwaysAllowPatterns: [/^(?:immer\s+zulassen|immer\s+erlauben)\b/i],
  fallbackAllowPatterns: [/^(?:einmal\s+zulassen|zulassen|erlauben)\b/i],
  denyPatterns: [/(?:\bnicht\s+(?:zulassen|erlauben)\b|^(?:ablehnen|abbrechen)\b)/i],
  emptyTaskTitles: ['Neuer Chat'],
};

const ALL_RULES: readonly LocaleRuleSet[] = [EN_RULES, JA_RULES, KO_RULES, DE_RULES];

function btn(
  id: string,
  rawText: string,
  overrides: Partial<Pick<ButtonCandidate, 'disabled' | 'visible'>> = {},
): ButtonCandidate {
  return {
    id,
    rawText,
    disabled: overrides.disabled ?? false,
    visible: overrides.visible ?? true,
  };
}

describe('normalizeText', () => {
  it('applies NFKC, strips zero-width chars, normalizes spaces and apostrophes, and trims', () => {
    const raw = '  \uFEFFＤｏｎ\u2019ｔ\u00A0\u200B\u200C\u200D  ａｌｌｏｗ\u202F\t\n ';
    expect(normalizeText(raw)).toBe("Don't allow");
  });

  it('returns empty string for whitespace and zero-width only input', () => {
    expect(normalizeText(' \u200B\u00A0\u202F\uFEFF\t\n ')).toBe('');
  });
});

describe('isBlocklisted', () => {
  it('matches case-insensitively and defeats NFKC and zero-width evasion', () => {
    expect(isBlocklisted('Run rm -rf on production database', ['PRODUCTION'])).toBe(true);
    expect(isBlocklisted('Execute ｄｅ\u200Bｌｅ\u200Cｔｅ_table now', ['delete_table'])).toBe(
      true,
    );
    expect(isBlocklisted('Send\u00A0email\uFEFF to external', ['send email'])).toBe(true);
  });

  it('ignores empty and whitespace-only blocklist entries', () => {
    expect(isBlocklisted('Normal tool request', ['', '   ', '\u200B\uFEFF'])).toBe(false);
    expect(isBlocklisted('Normal tool request', [])).toBe(false);
  });
});

describe('hasDestructiveVerb', () => {
  it('detects all guarded destructive verbs across locales', () => {
    const destructiveSamples = [
      'Allow delete repository',
      'DELETE everything',
      'ファイルを削除して許可',
      '允许删除文件',
      '允許刪除檔案',
      '파일 삭제 허용',
      'Alles löschen',
      'Tout supprimer',
      'Permitir eliminar cuenta',
      'Sign Out now',
      'アカウントからログアウト',
      'Allow remove all records',
      'Confirm format disk',
    ];
    for (const sample of destructiveSamples) {
      expect(hasDestructiveVerb(sample)).toBe(true);
    }
  });

  it('does not flag safe approval labels', () => {
    expect(hasDestructiveVerb('Always allow')).toBe(false);
    expect(hasDestructiveVerb('常に許可する')).toBe(false);
    expect(hasDestructiveVerb('항상 허용')).toBe(false);
    expect(hasDestructiveVerb('Immer zulassen')).toBe(false);
  });
});

describe('matchesAnyAllowText', () => {
  it('returns true for allow text and false for deny or destructive text', () => {
    expect(matchesAnyAllowText('Always allow', ALL_RULES)).toBe(true);
    expect(matchesAnyAllowText('常に許可する', ALL_RULES)).toBe(true);
    expect(matchesAnyAllowText('許可しない', ALL_RULES)).toBe(false);
    expect(matchesAnyAllowText('허용 안 함', ALL_RULES)).toBe(false);
    expect(matchesAnyAllowText('Bitte nicht zulassen', ALL_RULES)).toBe(false);
    expect(matchesAnyAllowText('Don\u2019t allow', ALL_RULES)).toBe(false);
    expect(matchesAnyAllowText('Allow delete', ALL_RULES)).toBe(false);
    expect(matchesAnyAllowText('   ', ALL_RULES)).toBe(false);
    expect(matchesAnyAllowText('Always allow', [])).toBe(false);
  });
});

describe('matchApprovalButton', () => {
  it('throws an explicit Error when ruleSets is empty', () => {
    expect(() =>
      matchApprovalButton('Confirm action', [btn('1', "Don't allow"), btn('2', 'Allow')], [], {
        allowFallback: true,
        blocklist: [],
      }),
    ).toThrow(Error);
  });

  it('fails closed with blocklisted when container text matches blocklist including NFKC/zero-width evasion', () => {
    const decision = matchApprovalButton(
      'Run Ｄ\u200BＲ\u200CＯ\uFEFFＰ TABLE users',
      [btn('deny', "Don't allow"), btn('allow', 'Always allow')],
      ALL_RULES,
      { allowFallback: true, blocklist: ['drop table'] },
    );
    expect(decision).toEqual({ matched: false, reason: 'blocklisted' });
  });

  it('fails closed with no_deny_guard when no candidate matches any deny pattern', () => {
    const decision = matchApprovalButton(
      'Run read-only query',
      [btn('allow', 'Always allow'), btn('fallback', 'Allow')],
      ALL_RULES,
      { allowFallback: true, blocklist: [] },
    );
    expect(decision).toEqual({ matched: false, reason: 'no_deny_guard' });
  });

  it('handles JA DENY-before-ALLOW (許可しない vs 常に許可する)', () => {
    const decision = matchApprovalButton(
      'ツールを実行しますか？',
      [btn('deny', '許可しない'), btn('allow', '常に許可する')],
      ALL_RULES,
      { allowFallback: true, blocklist: [], preferredLocale: 'ja' },
    );
    expect(decision).toEqual({
      matched: true,
      candidateId: 'allow',
      actionType: 'always_allow',
      matchedLocale: 'ja',
      normalizedText: '常に許可する',
    });
  });

  it('never clicks JA 許可しない even when it is the only 許可-prefixed button', () => {
    const decision = matchApprovalButton(
      'ツールを実行しますか？',
      [btn('deny', '許可しない')],
      ALL_RULES,
      { allowFallback: true, blocklist: [], preferredLocale: 'ja' },
    );
    expect(decision).toEqual({ matched: false, reason: 'no_allow_button' });
  });

  it('handles KO 허용 안 함 deny guard and selects 항상 허용', () => {
    const decision = matchApprovalButton(
      '도구를 실행할까요?',
      [btn('deny', '허용 안 함'), btn('allow', '항상 허용')],
      ALL_RULES,
      { allowFallback: true, blocklist: [], preferredLocale: 'ko' },
    );
    expect(decision).toEqual({
      matched: true,
      candidateId: 'allow',
      actionType: 'always_allow',
      matchedLocale: 'ko',
      normalizedText: '항상 허용',
    });
  });

  it('handles DE mid-sentence negation (nicht zulassen) before allow', () => {
    const decision = matchApprovalButton(
      'Werkzeug ausführen?',
      [btn('deny', 'Bitte nicht zulassen'), btn('allow', 'Immer zulassen')],
      ALL_RULES,
      { allowFallback: true, blocklist: [], preferredLocale: 'de' },
    );
    expect(decision).toEqual({
      matched: true,
      candidateId: 'allow',
      actionType: 'always_allow',
      matchedLocale: 'de',
      normalizedText: 'Immer zulassen',
    });
  });

  it('rejects candidates containing destructive verbs via hard guard', () => {
    const decision = matchApprovalButton(
      'Confirm operation',
      [btn('deny', "Don't allow"), btn('bad-en', 'Allow delete'), btn('bad-ja', '許可して削除')],
      ALL_RULES,
      { allowFallback: true, blocklist: [] },
    );
    expect(decision).toEqual({ matched: false, reason: 'no_allow_button' });
  });

  it('skips disabled and invisible buttons and prioritizes alwaysAllow over fallbackAllow', () => {
    const decision = matchApprovalButton(
      'Confirm tool call',
      [
        btn('deny', 'Don\u2019t allow'),
        btn('disabled-always', 'Always allow', { disabled: true }),
        btn('hidden-always', 'Always allow', { visible: false }),
        btn('fallback', 'Allow once'),
        btn('enabled-always', 'Always allow'),
      ],
      ALL_RULES,
      { allowFallback: true, blocklist: [], preferredLocale: 'en' },
    );
    expect(decision).toEqual({
      matched: true,
      candidateId: 'enabled-always',
      actionType: 'always_allow',
      matchedLocale: 'en',
      normalizedText: 'Always allow',
    });
  });

  it('respects allowFallback toggle when only fallbackAllow button is enabled and visible', () => {
    const candidates: readonly ButtonCandidate[] = [
      btn('deny', "Don't allow"),
      btn('disabled-always', 'Always allow', { disabled: true }),
      btn('fallback', 'Allow once'),
    ];

    expect(
      matchApprovalButton('Confirm tool call', candidates, ALL_RULES, {
        allowFallback: false,
        blocklist: [],
        preferredLocale: 'en',
      }),
    ).toEqual({ matched: false, reason: 'no_allow_button' });

    expect(
      matchApprovalButton('Confirm tool call', candidates, ALL_RULES, {
        allowFallback: true,
        blocklist: [],
        preferredLocale: 'en',
      }),
    ).toEqual({
      matched: true,
      candidateId: 'fallback',
      actionType: 'fallback_allow',
      matchedLocale: 'en',
      normalizedText: 'Allow once',
    });
  });

  it('restricts active rule sets to [preferred, en] when preferredLocale is present', () => {
    const decision = matchApprovalButton(
      'Aktion bestätigen',
      [btn('deny', 'Bitte nicht zulassen'), btn('allow', 'Immer zulassen')],
      ALL_RULES,
      { allowFallback: true, blocklist: [], preferredLocale: 'ja' },
    );
    expect(decision).toEqual({ matched: false, reason: 'no_deny_guard' });
  });

  it('falls back to English rule set when preferredLocale is ja and UI renders EN buttons', () => {
    const decision = matchApprovalButton(
      'Confirm action',
      [btn('deny', "Don't allow"), btn('allow', 'Always allow')],
      ALL_RULES,
      { allowFallback: true, blocklist: [], preferredLocale: 'ja' },
    );
    expect(decision).toEqual({
      matched: true,
      candidateId: 'allow',
      actionType: 'always_allow',
      matchedLocale: 'en',
      normalizedText: 'Always allow',
    });
  });

  it('evaluates all rule sets when preferredLocale is not present in ruleSets', () => {
    const decision = matchApprovalButton(
      'Werkzeug ausführen?',
      [btn('deny', 'Bitte nicht zulassen'), btn('allow', 'Immer zulassen')],
      ALL_RULES,
      { allowFallback: true, blocklist: [], preferredLocale: 'fr' },
    );
    expect(decision).toEqual({
      matched: true,
      candidateId: 'allow',
      actionType: 'always_allow',
      matchedLocale: 'de',
      normalizedText: 'Immer zulassen',
    });
  });
});
