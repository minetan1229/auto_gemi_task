import { readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import ts from 'typescript';

const TARGET_DIRS = ['src', 'tests', 'tools'];
const ALLOWED_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs']);

function collectFiles(dirPath) {
  const results = [];
  let entries;
  try {
    entries = readdirSync(dirPath);
  } catch {
    return results;
  }
  for (const entry of entries) {
    if (entry === 'node_modules' || entry === 'dist' || entry === '.worktrees') {
      continue;
    }
    const fullPath = join(dirPath, entry);
    const st = statSync(fullPath);
    if (st.isDirectory()) {
      results.push(...collectFiles(fullPath));
    } else if (ALLOWED_EXTS.has(extname(entry))) {
      results.push(fullPath);
    }
  }
  return results;
}

function getLineAndCol(text, offset) {
  const slice = text.slice(0, offset);
  const lines = slice.split('\n');
  return {
    line: lines.length,
    col: lines[lines.length - 1].length + 1,
  };
}

function scanFile(filePath, repoRoot) {
  const text = readFileSync(filePath, 'utf8');
  const relPath = relative(repoRoot, filePath).replace(/\\/g, '/');
  const allowShebang = relPath.startsWith('tools/') && relPath.endsWith('.mjs');
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    ts.LanguageVariant.Standard,
    text,
  );
  const violations = [];
  let token = scanner.scan();
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    if (
      token === ts.SyntaxKind.SingleLineCommentTrivia ||
      token === ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      const start = scanner.getTokenPos();
      const tokenText = scanner.getTokenText();
      if (!(allowShebang && start === 0 && tokenText.startsWith('#!'))) {
        const pos = getLineAndCol(text, start);
        violations.push(`${relPath}:${pos.line}:${pos.col}`);
      }
    }
    token = scanner.scan();
  }
  return violations;
}

function main() {
  const repoRoot = resolve(process.cwd());
  const allViolations = [];
  for (const dir of TARGET_DIRS) {
    const files = collectFiles(join(repoRoot, dir));
    for (const file of files) {
      allViolations.push(...scanFile(file, repoRoot));
    }
  }
  if (allViolations.length > 0) {
    process.stderr.write(`Found forbidden comments:\n${allViolations.join('\n')}\n`);
    process.exit(1);
  }
  process.stdout.write('check-no-comments: OK\n');
}

main();
