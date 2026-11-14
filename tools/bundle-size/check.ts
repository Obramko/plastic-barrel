/**
 * Checks how much gzipped JavaScript each page of the web app needs before it shows, against the
 * budgets in `packages/web/bundle-budget.json`. Builds into a temporary folder, never into
 * `packages/web/dist`, which the server serves. The method is in
 * `docs/superpowers/plans/2026-11-03-web-bundle-size.md`, "Measuring".
 *
 * Usage:
 *   node tools/bundle-size/check.ts
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { type Manifest, type PageBudget, type PageSize, pageSizes } from './sizes.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const BUDGET = join(ROOT, 'packages/web/bundle-budget.json');

/** One line per page, such as `sign-in      184.9 kB of 190 kB (5 files)`. */
function describe(page: PageSize): string {
  let line = `${page.name.padEnd(14)}${page.kB.toFixed(1)} kB of ${page.maxKB} kB (${page.files} files)`;
  if (page.kB > page.maxKB) line += `, over by ${(page.kB - page.maxKB).toFixed(1)} kB`;
  for (const key of page.missing) line += `, missing ${key}`;
  return line;
}

const outDir = mkdtempSync(join(tmpdir(), 'pb-bundle-'));
let failed = false;
try {
  execFileSync(
    'pnpm',
    [
      '--filter',
      '@plastic-barrel/web',
      'exec',
      'vite',
      'build',
      '--manifest',
      '--outDir',
      outDir,
      '--emptyOutDir',
    ],
    { cwd: ROOT, stdio: 'inherit' },
  );
  const manifest = JSON.parse(
    readFileSync(join(outDir, '.vite/manifest.json'), 'utf8'),
  ) as Manifest;
  const { pages } = JSON.parse(readFileSync(BUDGET, 'utf8')) as {
    pages: Record<string, PageBudget>;
  };
  const sizes = pageSizes(
    manifest,
    pages,
    (file) => gzipSync(readFileSync(join(outDir, file))).length,
  );
  console.log('\nGzipped JavaScript each page loads before it shows:');
  for (const page of sizes) {
    console.log(describe(page));
    if (page.kB > page.maxKB || page.missing.length > 0) failed = true;
  }
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
if (failed) {
  console.error(`\nA page is over its budget or names a module the build lacks; see ${BUDGET}.`);
  process.exit(1);
}
