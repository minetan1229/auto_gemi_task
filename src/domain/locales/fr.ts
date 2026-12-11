import type { LocaleRuleSet } from '../types';

export const FR_LOCALE_RULES: LocaleRuleSet = {
  locale: 'fr',
  alwaysAllowPatterns: [
    /^toujours\s+autoriser\b/i,
    /^autoriser\s+toujours\b/i,
    /^toujours\s+accepter\b/i,
    /^toujours\s+approuver\b/i,
    /^autoriser\s+syst[eé]matiquement\b/i,
  ],
  fallbackAllowPatterns: [
    /^autoriser(?:\s+une\s+fois|\s+cette\s+fois)?\b/i,
    /^approuver\b/i,
    /^accepter\b/i,
    /^continuer\b/i,
    /^confirmer\b/i,
    /^ex[eé]cuter\b/i,
    /^oui\b/i,
  ],
  denyPatterns: [
    /^ne\s+pas\s+autoriser\b/i,
    /^ne\s+pas\s+accepter\b/i,
    /^ne\s+pas\s+approuver\b/i,
    /^refuser\b/i,
    /^rejeter\b/i,
    /^annuler\b/i,
    /^bloquer\b/i,
    /^interdire\b/i,
    /^pas\s+maintenant\b/i,
    /^ignorer\b/i,
    /^arr[eê]ter\b/i,
    /^fermer\b/i,
    /^non(?:\s|$)/i,
  ],
  emptyTaskTitles: [
    'Nouvelle discussion',
    'Nouveau chat',
    'Sans titre',
    'Nouvelle conversation',
    'Nouvelle tâche',
  ],
};
