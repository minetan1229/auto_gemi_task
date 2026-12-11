import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const REQUIRED_LOCALES = ['en', 'ja', 'zh_CN', 'zh_TW', 'ko', 'es', 'fr', 'de'];
const FROZEN_MANIFEST_KEYS = ['extName', 'extDescription', 'popupTitle'];

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function main() {
  const repoRoot = resolve(process.cwd());
  const localesDir = join(repoRoot, 'public', '_locales');
  const errors = [];
  const maps = new Map();

  for (const locale of REQUIRED_LOCALES) {
    const filePath = join(localesDir, locale, 'messages.json');
    if (!existsSync(filePath)) {
      errors.push(`Missing locale file: public/_locales/${locale}/messages.json`);
      continue;
    }
    const parsed = readJson(filePath);
    maps.set(locale, parsed);
    for (const key of FROZEN_MANIFEST_KEYS) {
      const entry = parsed[key];
      if (!entry || typeof entry.message !== 'string' || entry.message.trim().length === 0) {
        errors.push(`Locale ${locale} missing or empty frozen key: ${key}`);
      }
    }
  }

  const enMap = maps.get('en');
  if (enMap) {
    const enKeys = Object.keys(enMap).sort();
    for (const locale of REQUIRED_LOCALES) {
      const current = maps.get(locale);
      if (!current) {
        continue;
      }
      const currentKeys = Object.keys(current).sort();
      for (const key of enKeys) {
        if (!(key in current)) {
          errors.push(`Locale ${locale} missing key: ${key}`);
        } else if (
          typeof current[key]?.message !== 'string' ||
          current[key].message.trim().length === 0
        ) {
          errors.push(`Locale ${locale} has empty message for key: ${key}`);
        }
      }
      for (const key of currentKeys) {
        if (!(key in enMap)) {
          errors.push(`Locale ${locale} has extra key not in en: ${key}`);
        }
      }
    }
  }

  if (errors.length > 0) {
    process.stderr.write(`check-locales failed:\n${errors.join('\n')}\n`);
    process.exit(1);
  }
  process.stdout.write(
    `check-locales: OK (${REQUIRED_LOCALES.length} locales, ${Object.keys(enMap).length} keys)\n`,
  );
}

main();
