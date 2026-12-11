import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';

function main() {
  const unit = process.argv[2];
  if (!unit || !/^[a-zA-Z0-9_-]+$/.test(unit)) {
    throw new Error('Usage: node tools/worktree-setup.mjs <unit-name>');
  }
  const repoRoot = resolve(process.cwd());
  const worktreesDir = join(repoRoot, '.worktrees');
  const worktreePath = join(worktreesDir, unit);
  const branchName = `feat/${unit}`;
  mkdirSync(worktreesDir, { recursive: true });
  execFileSync('git', ['worktree', 'add', '-b', branchName, worktreePath, 'HEAD'], {
    cwd: repoRoot,
    stdio: 'inherit',
  });
  const sourceNodeModules = join(repoRoot, 'node_modules');
  const targetNodeModules = join(worktreePath, 'node_modules');
  if (existsSync(sourceNodeModules) && !existsSync(targetNodeModules)) {
    symlinkSync(sourceNodeModules, targetNodeModules, 'junction');
  }
  process.stdout.write(`Worktree ready: ${worktreePath} (branch ${branchName})\n`);
}

main();
