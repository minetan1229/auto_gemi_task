import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PNG } from 'pngjs';

const ICON_SIZES = [16, 32, 48, 128];

function resizeAreaAverage(src, targetSize) {
  const dst = new PNG({ width: targetSize, height: targetSize });
  const scaleX = src.width / targetSize;
  const scaleY = src.height / targetSize;

  for (let y = 0; y < targetSize; y++) {
    const sy0 = Math.floor(y * scaleY);
    const sy1 = Math.max(sy0 + 1, Math.min(src.height, Math.ceil((y + 1) * scaleY)));
    for (let x = 0; x < targetSize; x++) {
      const sx0 = Math.floor(x * scaleX);
      const sx1 = Math.max(sx0 + 1, Math.min(src.width, Math.ceil((x + 1) * scaleX)));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let count = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        for (let sx = sx0; sx < sx1; sx++) {
          const idx = (sy * src.width + sx) * 4;
          r += src.data[idx];
          g += src.data[idx + 1];
          b += src.data[idx + 2];
          a += src.data[idx + 3];
          count++;
        }
      }
      const dstIdx = (y * targetSize + x) * 4;
      dst.data[dstIdx] = Math.round(r / count);
      dst.data[dstIdx + 1] = Math.round(g / count);
      dst.data[dstIdx + 2] = Math.round(b / count);
      dst.data[dstIdx + 3] = Math.round(a / count);
    }
  }
  return dst;
}

function main() {
  const repoRoot = resolve(process.cwd());
  const logoPath = join(repoRoot, 'assets', 'logo.png');
  if (!existsSync(logoPath)) {
    throw new Error(`Missing source logo: ${logoPath}`);
  }
  const iconsDir = join(repoRoot, 'assets', 'icons');
  mkdirSync(iconsDir, { recursive: true });
  const srcPng = PNG.sync.read(readFileSync(logoPath));
  for (const size of ICON_SIZES) {
    const resized = resizeAreaAverage(srcPng, size);
    const outPath = join(iconsDir, `icon-${size}.png`);
    writeFileSync(outPath, PNG.sync.write(resized));
    process.stdout.write(`Generated ${outPath} (${size}x${size})\n`);
  }
}

main();
