import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { addedLines, commitMessageText, findPrivateTerms, parseTerms } from './check.ts';

describe('parseTerms', () => {
  it('drops comments and blank lines and lower-cases terms', () => {
    expect(parseTerms('# comment\n\nWhiskers\n  mittens.example  \nwhiskers\n')).toEqual([
      'whiskers',
      'mittens.example',
    ]);
  });
});

describe('findPrivateTerms', () => {
  it('finds terms case-insensitively with line numbers', () => {
    expect(findPrivateTerms('a\nhello WHISKERS\n', ['whiskers'])).toEqual([
      { term: 'whiskers', line: 2 },
    ]);
  });

  it('matches Cyrillic terms regardless of case', () => {
    expect(findPrivateTerms('ПУШОК спить', parseTerms('пушок'))).toEqual([
      { term: 'пушок', line: 1 },
    ]);
  });

  it('returns nothing for clean text', () => {
    expect(findPrivateTerms('a cat wand toy', ['whiskers'])).toEqual([]);
  });
});

describe('addedLines', () => {
  it('keeps only added lines, so removing a leak is allowed', () => {
    const diff = [
      '--- a/notes.md',
      '+++ b/notes.md',
      '@@ -1 +1 @@',
      '-printed for whiskers',
      '+printed for a customer',
    ].join('\n');
    expect(addedLines(diff)).toBe('printed for a customer');
    expect(findPrivateTerms(addedLines(diff), ['whiskers'])).toEqual([]);
  });

  it('skips generated lockfiles, whose public package names can contain a short term', () => {
    const diff = [
      'diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml',
      '--- a/pnpm-lock.yaml',
      '+++ b/pnpm-lock.yaml',
      '@@ -1 +1 @@',
      "+  '@esbuild/whiskers64@0.25.0':",
      'diff --git a/docs/notes.md b/docs/notes.md',
      '--- a/docs/notes.md',
      '+++ b/docs/notes.md',
      '@@ -1 +1 @@',
      '+printed for whiskers',
    ].join('\n');
    expect(addedLines(diff)).toBe('printed for whiskers');
  });
});

describe('commitMessageText', () => {
  it('ignores git comment lines, so the status block of a cleanup commit passes', () => {
    const message =
      'docs: remove old notes\n\n# Changes to be committed:\n#\tdeleted:    whiskers-old.md\n';
    expect(findPrivateTerms(commitMessageText(message, '#'), ['whiskers'])).toEqual([]);
  });

  it('ignores everything below the scissors line written by commit -v', () => {
    const message = [
      'docs: remove old notes',
      '# ------------------------ >8 ------------------------',
      'diff --git a/notes.md b/notes.md',
      '-printed for whiskers',
    ].join('\n');
    expect(commitMessageText(message, '#')).toBe('docs: remove old notes');
  });

  it('still checks the message itself', () => {
    expect(
      findPrivateTerms(commitMessageText('chore: feed whiskers\n', '#'), ['whiskers']),
    ).toEqual([{ term: 'whiskers', line: 1 }]);
  });
});

describe('addedLines headers', () => {
  it('keeps content lines that start with "++"', () => {
    const diff = [
      'diff --git a/notes.md b/notes.md',
      '--- a/notes.md',
      '+++ b/notes.md',
      '@@ -0,0 +1 @@',
      '+++ whiskers',
    ].join('\n');
    expect(addedLines(diff)).toBe('++ whiskers');
  });
});

describe('CLI --staged', () => {
  function repoWithStagedFile(fileName: string, content: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'private-terms-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir });
    git('init', '-q');
    git('config', 'color.ui', 'always');
    writeFileSync(join(dir, fileName), content);
    git('add', fileName);
    writeFileSync(join(dir, '.terms'), 'whiskers\n');
    return dir;
  }

  function runStaged(dir: string): number | null {
    const script = join(import.meta.dirname, 'check.ts');
    return spawnSync(process.execPath, [script, '--staged'], {
      cwd: dir,
      env: { ...process.env, PRIVATE_TERMS_FILE: join(dir, '.terms') },
    }).status;
  }

  it('finds a term in staged content even with color.ui=always', () => {
    expect(runStaged(repoWithStagedFile('notes.md', 'fed whiskers today\n'))).toBe(1);
  });

  it('finds a term in a staged file name', () => {
    expect(runStaged(repoWithStagedFile('whiskers-notes.md', 'clean text\n'))).toBe(1);
  });

  it('passes clean staged changes', () => {
    expect(runStaged(repoWithStagedFile('notes.md', 'a cat wand toy\n'))).toBe(0);
  });

  it('reads a staged diff larger than the default 1 MB output buffer', () => {
    const big = 'a cat wand toy with feather clips\n'.repeat(64 * 1024);
    expect(runStaged(repoWithStagedFile('notes.md', big))).toBe(0);
  });
});
