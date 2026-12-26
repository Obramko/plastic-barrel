import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { releaseBody, takeRelease } from './pages.ts';

let folder: string;
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Cat', '-c', 'user.email=cat@example.com', ...args], {
    cwd: folder,
    encoding: 'utf8',
  });
const commit = (message: string) => git('commit', '--quiet', '--allow-empty', '-m', message);
const page = (language: string) =>
  readFileSync(join(folder, `docs/user/${language}/releases.md`), 'utf8');

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'pb-plain-'));
  // The scripts alone, as in a checkout where nothing is installed.
  cpSync(fileURLToPath(new URL('.', import.meta.url)), join(folder, 'tools/release'), {
    recursive: true,
  });
  writeFileSync(join(folder, 'package.json'), '{ "type": "module" }');
  for (const language of ['en', 'uk']) {
    mkdirSync(join(folder, 'docs/user', language), { recursive: true });
    writeFileSync(
      join(folder, 'docs/user', language, 'releases.md'),
      '# Releases\n\n## 0.1.0 (2026-12-22)\n\nFirst public release.\n',
    );
  }
  git('init', '--quiet');
  commit('feat: a scratching post (#1)');
  git('tag', 'v0.1.0');
  commit('feat: a red feather clip (#5)');
  commit('ci: faster checks (#6)');
  commit('chore(main): release 0.2.0');
  writeFileSync(join(folder, '.release-please-manifest.json'), '{ ".": "0.2.0" }');
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

it('lists the changes since the last release on both pages, without a model or a package', () => {
  execFileSync(process.execPath, ['tools/release/plain.ts', '2027-01-10'], { cwd: folder });
  for (const language of ['en', 'uk']) {
    expect(page(language)).toContain('\n## 0.2.0 (2027-01-10)\n');
    expect(page(language)).toContain('- a red feather clip ([#5](');
    expect(page(language)).not.toContain('scratching post');
    expect(page(language)).not.toContain('faster checks');
    expect(page(language)).toContain('First public release.');
  }
  // A release merged with these pages shows release-please's list once, not folded.
  const body = releaseBody({
    version: '0.2.0',
    english: takeRelease(page('en'), '0.2.0'),
    ukrainian: takeRelease(page('uk'), '0.2.0'),
    plain: '### Features\n\n* a red feather clip',
    migrations: '',
  });
  expect(body.startsWith('### Features')).toBe(true);
});
