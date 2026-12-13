import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';

async function main() {
  const repoRoot = resolve(process.cwd());
  const distDir = join(repoRoot, 'dist');
  rmSync(distDir, { recursive: true, force: true });
  mkdirSync(join(distDir, 'popup'), { recursive: true });

  await Promise.all([
    build({
      entryPoints: [join(repoRoot, 'src', 'content', 'index.ts')],
      bundle: true,
      format: 'iife',
      target: 'chrome120',
      outfile: join(distDir, 'content.js'),
    }),
    build({
      entryPoints: [join(repoRoot, 'src', 'content', 'networkProbe.ts')],
      bundle: true,
      format: 'iife',
      target: 'chrome120',
      outfile: join(distDir, 'networkProbe.js'),
    }),
    build({
      entryPoints: [join(repoRoot, 'src', 'background', 'serviceWorker.ts')],
      bundle: true,
      format: 'esm',
      target: 'chrome120',
      outfile: join(distDir, 'serviceWorker.js'),
    }),
    build({
      entryPoints: [join(repoRoot, 'src', 'popup', 'popup.ts')],
      bundle: true,
      format: 'iife',
      target: 'chrome120',
      outfile: join(distDir, 'popup', 'popup.js'),
    }),
  ]);

  const manifestSrc = join(repoRoot, 'public', 'manifest.json');
  if (!existsSync(manifestSrc)) {
    throw new Error(`Missing manifest: ${manifestSrc}`);
  }
  cpSync(manifestSrc, join(distDir, 'manifest.json'));

  const localesSrc = join(repoRoot, 'public', '_locales');
  if (!existsSync(localesSrc)) {
    throw new Error(`Missing locales directory: ${localesSrc}`);
  }
  cpSync(localesSrc, join(distDir, '_locales'), { recursive: true });

  const iconsSrc = join(repoRoot, 'assets', 'icons');
  if (!existsSync(iconsSrc)) {
    throw new Error(`Missing icons directory: ${iconsSrc}`);
  }
  cpSync(iconsSrc, join(distDir, 'icons'), { recursive: true });

  cpSync(join(repoRoot, 'src', 'popup', 'popup.html'), join(distDir, 'popup', 'popup.html'));
  cpSync(join(repoRoot, 'src', 'popup', 'popup.css'), join(distDir, 'popup', 'popup.css'));

  process.stdout.write('build: dist/ generated successfully\n');
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
