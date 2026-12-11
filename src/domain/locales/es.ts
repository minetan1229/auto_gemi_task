import type { LocaleRuleSet } from '../types';

export const ES_LOCALE_RULES: LocaleRuleSet = {
  locale: 'es',
  alwaysAllowPatterns: [
    /^permitir\s+siempre\b/i,
    /^siempre\s+permitir\b/i,
    /^aceptar\s+siempre\b/i,
    /^aprobar\s+siempre\b/i,
    /^autorizar\s+siempre\b/i,
  ],
  fallbackAllowPatterns: [
    /^permitir(?:\s+una\s+vez|\s+esta\s+vez)?\b/i,
    /^aprobar\b/i,
    /^aceptar\b/i,
    /^continuar\b/i,
    /^confirmar\b/i,
    /^autorizar\b/i,
    /^ejecutar\b/i,
    /^s[ií]\b/i,
  ],
  denyPatterns: [
    /^no\s+permitir\b/i,
    /^no\s+aprobar\b/i,
    /^no\s+aceptar\b/i,
    /^denegar\b/i,
    /^rechazar\b/i,
    /^cancelar\b/i,
    /^bloquear\b/i,
    /^no\s+ahora\b/i,
    /^ahora\s+no\b/i,
    /^omitir\b/i,
    /^detener\b/i,
    /^cerrar\b/i,
    /^no(?:\s|$)/i,
  ],
  emptyTaskTitles: ['Nuevo chat', 'Sin título', 'Nueva conversación', 'Nueva tarea'],
};
