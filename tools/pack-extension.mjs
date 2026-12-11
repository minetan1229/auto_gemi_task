import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { unzipSync, zipSync } from 'fflate';

const REQUIRED_ENTRIES = [
  'manifest.json',
  'content.js',
  'serviceWorker.js',
  'popup/popup.html',
  'popup/popup.js',
  'icons/icon-128.png',
  '_locales/en/messages.json',
];

function collectZipEntries(rootDir, currentDir, out) {
  const entries = readdirSync(currentDir);
  for (const entry of entries) {
    const fullPath = join(currentDir, entry);
    const st = statSync(fullPath);
    if (st.isDirectory()) {
      collectZipEntries(rootDir, fullPath, out);
    } else {
      const rel = relative(rootDir, fullPath).replace(/\\/g, '/');
      out[rel] = new Uint8Array(readFileSync(fullPath));
    }
  }
}

function main() {
  const repoRoot = resolve(process.cwd());
  const distDir = join(repoRoot, 'dist');
  const manifestPath = join(distDir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    throw new Error('Missing dist/manifest.json. Run node tools/build.mjs first.');
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const version = manifest.version;
  if (typeof version !== 'string' || version.length === 0) {
    throw new Error('Invalid dist/manifest.json: missing version');
  }
  const files = {};
  collectZipEntries(distDir, distDir, files);
  const zipped = zipSync(files, { level: 9 });
  const zipName = `auto_gemi_task-v${version}.zip`;
  const outPath = join(repoRoot, zipName);
  writeFileSync(outPath, zipped);

  const verified = unzipSync(readFileSync(outPath));
  const missing = REQUIRED_ENTRIES.filter((entry) => !(entry in verified));
  if (missing.length > 0) {
    throw new Error(`Packed ZIP missing required entries: ${missing.join(', ')}`);
  }
  process.stdout.write(
    `pack-extension: OK (${zipName}, ${Object.keys(verified).length} files, ${zipped.byteLength} bytes)\n`,
  );
}

main();
