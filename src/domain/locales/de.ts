import type { LocaleRuleSet } from '../types';

export const DE_LOCALE_RULES: LocaleRuleSet = {
  locale: 'de',
  alwaysAllowPatterns: [
    /^immer\s+zulassen\b/i,
    /^immer\s+erlauben\b/i,
    /^stets\s+zulassen\b/i,
    /^stets\s+erlauben\b/i,
    /^immer\s+genehmigen\b/i,
    /^immer\s+akzeptieren\b/i,
  ],
  fallbackAllowPatterns: [
    /^(?:einmal\s+|diesmal\s+)?(?:zulassen|erlauben)\b/i,
    /^genehmigen\b/i,
    /^akzeptieren\b/i,
    /^zustimmen\b/i,
    /^fortfahren\b/i,
    /^weiter\b/i,
    /^best[aä]tigen\b/i,
    /^ausf[uü]hren\b/i,
    /^ja\b/i,
  ],
  denyPatterns: [
    /\bnicht\s+(?:zulassen|erlauben|genehmigen|akzeptieren|fortfahren)\b/i,
    /^ablehnen\b/i,
    /^verweigern\b/i,
    /^abbrechen\b/i,
    /^blockieren\b/i,
    /^verbieten\b/i,
    /^nicht\s+jetzt\b/i,
    /^sp[aä]ter\b/i,
    /^[uü]berspringen\b/i,
    /^stoppen\b/i,
    /^schlie[sß]en\b/i,
    /^nein(?:\s|$)/i,
  ],
  emptyTaskTitles: ['Neuer Chat', 'Unbenannt', 'Ohne Titel', 'Neue Unterhaltung', 'Neue Aufgabe'],
};
