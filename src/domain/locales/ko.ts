import type { LocaleRuleSet } from '../types';

export const KO_LOCALE_RULES: LocaleRuleSet = {
  locale: 'ko',
  alwaysAllowPatterns: [/^(?:항상|매번|계속)\s*(?:허용|승인)(?!\s*(?:안\s*함|하지\s*않|거부))/],
  fallbackAllowPatterns: [
    /^허용(?!\s*(?:안\s*함|하지\s*않|거부))/,
    /^(?:한\s*번만|이번만|1회)\s*허용/,
    /^(?:승인|계속|확인|동의|수락|실행)/,
    /^예(?:\s|$)/,
  ],
  denyPatterns: [
    /허용\s*안\s*함/,
    /허용하지\s*않/,
    /허용\s*거부/,
    /승인\s*안\s*함/,
    /승인하지\s*않/,
    /^(?:거부|거절|취소|차단|금지|나중에|건너뛰기|중단|닫기)/,
    /^아니[요오](?:\s|$)/,
  ],
  emptyTaskTitles: ['새 채팅', '제목 없음', '새 대화', '새 작업'],
};
