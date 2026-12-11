import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const METRICS = [
  { key: 'statements', label: 'statements' },
  { key: 'lines', label: 'lines' },
  { key: 'functions', label: 'functions' },
  { key: 'branches', label: 'branches' },
];

function pickColor(pct) {
  if (pct >= 90) {
    return '#4c1';
  }
  if (pct >= 80) {
    return '#97ca00';
  }
  if (pct >= 70) {
    return '#dfb317';
  }
  if (pct >= 60) {
    return '#fe7d37';
  }
  return '#e05d44';
}

function renderSvgBadge(label, valueText, color) {
  const labelWidth = Math.max(60, label.length * 7 + 14);
  const valueWidth = Math.max(48, valueText.length * 7 + 14);
  const totalWidth = labelWidth + valueWidth;
  const labelX = Math.round(labelWidth / 2);
  const valueX = labelWidth + Math.round(valueWidth / 2);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="20" role="img" aria-label="${label}: ${valueText}">
  <linearGradient id="s" x2="0" y2="100%">
    <stop offset="0" stop-color="#bbb" stop-opacity=".1"/>
    <stop offset="1" stop-opacity=".1"/>
  </linearGradient>
  <clipPath id="r">
    <rect width="${totalWidth}" height="20" rx="3" fill="#fff"/>
  </clipPath>
  <g clip-path="url(#r)">
    <rect width="${labelWidth}" height="20" fill="#555"/>
    <rect x="${labelWidth}" width="${valueWidth}" height="20" fill="${color}"/>
    <rect width="${totalWidth}" height="20" fill="url(#s)"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="11">
    <text x="${labelX}" y="15" fill="#010101" fill-opacity=".3">${label}</text>
    <text x="${labelX}" y="14">${label}</text>
    <text x="${valueX}" y="15" fill="#010101" fill-opacity=".3">${valueText}</text>
    <text x="${valueX}" y="14">${valueText}</text>
  </g>
</svg>
`;
}

function main() {
  const repoRoot = resolve(process.cwd());
  const summaryPath = join(repoRoot, 'coverage', 'coverage-summary.json');
  if (!existsSync(summaryPath)) {
    throw new Error(`Coverage summary not found: ${summaryPath}`);
  }
  const summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
  const total = summary.total;
  if (!total) {
    throw new Error('Invalid coverage-summary.json: missing total');
  }
  const badgesDir = join(repoRoot, 'assets', 'badges');
  mkdirSync(badgesDir, { recursive: true });
  for (const metric of METRICS) {
    const pct = Number(total[metric.key]?.pct ?? 0);
    const valueText = `${pct.toFixed(1)}%`;
    const svg = renderSvgBadge(metric.label, valueText, pickColor(pct));
    const outPath = join(badgesDir, `badge-${metric.key}.svg`);
    writeFileSync(outPath, svg, 'utf8');
    process.stdout.write(`Generated ${outPath}: ${valueText}\n`);
  }
}

main();
