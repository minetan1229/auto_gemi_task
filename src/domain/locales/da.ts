import type { LocaleRuleSet } from '../types';

export const DA_LOCALE_RULES: LocaleRuleSet = {
  locale: 'da',
  alwaysAllowPatterns: [
    /^tillad\s+altid\b/i,
    /^altid\s+tillad\b/i,
    /^godkend\s+altid\b/i,
    /^accepter\s+altid\b/i,
  ],
  fallbackAllowPatterns: [
    /^tillad(?:\s+[eé]n\s+gang|\s+denne\s+gang)?\b/i,
    /^godkend\b/i,
    /^accepter\b/i,
    /^bekr[aæ]ft\b/i,
    /^forts[aæ]t\b/i,
    /^k[oø]r\b/i,
    /^ja(?:\s|$)/i,
  ],
  denyPatterns: [
    /^tillad\s+ikke\b/i,
    /^afvis\b/i,
    /^n[aæ]gt\b/i,
    /^annuller\b/i,
    /^bloker\b/i,
    /^ikke\s+nu\b/i,
    /^spring\s+over\b/i,
    /^stop\b/i,
    /^luk\b/i,
    /^nej(?:\s|$)/i,
  ],
  emptyTaskTitles: ['Ny chat', 'Unavngiven', 'Ny samtale', 'Ny opgave'],
};
