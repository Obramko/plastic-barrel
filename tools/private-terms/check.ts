/**
 * Blocks private terms (owner's products, names, hosts, ...) from reaching the repository.
 * The terms live in a local, gitignored `.private-terms` file; see AGENTS.md.
 *
 * Usage:
 *   node tools/private-terms/check.ts --staged           check staged file names and added lines
 *   node tools/private-terms/check.ts --message <file>   check a commit message file
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface PrivateTermMatch {
  term: string;
  line: number;
}

export function parseTerms(fileText: string): string[] {
  const terms = fileText
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map((line) => line.toLowerCase());
  return [...new Set(terms)];
}

export function findPrivateTerms(text: string, terms: string[]): PrivateTermMatch[] {
  const matches: PrivateTermMatch[] = [];
  text.split('\n').forEach((lineText, index) => {
    const lower = lineText.toLowerCase();
    for (const term of terms) {
      if (lower.includes(term)) {
        matches.push({ term, line: index + 1 });
      }
    }
  });
  return matches;
}

/**
 * Generated lockfiles list public package names only, and some of them contain a short term by chance (a CPU
 * architecture in a package name); their lines are not checked. Their file names still are.
 */
const GENERATED_LOCKFILES = new Set(['pnpm-lock.yaml']);

function isGeneratedLockfile(diffHeader: string): boolean {
  const path = diffHeader.split(' b/').at(-1) ?? '';
  return GENERATED_LOCKFILES.has(path.split('/').at(-1) ?? '');
}

export function addedLines(diff: string): string {
  const added: string[] = [];
  let inHeader = true;
  let skipped = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      inHeader = true;
      skipped = isGeneratedLockfile(line);
    } else if (line.startsWith('@@')) {
      inHeader = false;
    } else if (!inHeader && !skipped && line.startsWith('+')) {
      added.push(line.slice(1));
    }
  }
  return added.join('\n');
}

/** The part of a commit message file that git keeps: no comment lines, nothing below the scissors. */
export function commitMessageText(raw: string, commentChar: string): string {
  const kept: string[] = [];
  for (const line of raw.split('\n')) {
    if (line.startsWith(commentChar)) {
      if (line.includes('>8')) {
        break;
      }
      continue;
    }
    kept.push(line);
  }
  return kept.join('\n').trimEnd();
}

function git(...args: string[]): string {
  // The default 1 MB buffer fails with ENOBUFS on a large staged diff.
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function commentChar(): string {
  try {
    const value = git('config', '--get', 'core.commentChar').trim();
    return value === '' || value === 'auto' ? '#' : value;
  } catch {
    return '#';
  }
}

function termsFilePath(): string {
  return (
    process.env.PRIVATE_TERMS_FILE ??
    join(git('rev-parse', '--show-toplevel').trim(), '.private-terms')
  );
}

function main(args: string[]): number {
  const path = termsFilePath();
  if (!existsSync(path)) {
    console.log('No .private-terms file, skipping the private terms check.');
    return 0;
  }
  const terms = parseTerms(readFileSync(path, 'utf8'));

  let text: string;
  if (args[0] === '--staged') {
    const diff = git(
      'diff',
      '--cached',
      '-U0',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '--text',
    );
    const names = git('diff', '--cached', '--name-only', '-z').split('\0').join('\n');
    text = `${names}\n${addedLines(diff)}`;
  } else if (args[0] === '--message' && args[1] !== undefined) {
    text = commitMessageText(readFileSync(args[1], 'utf8'), commentChar());
  } else {
    console.error('Usage: check.ts --staged | --message <file>');
    return 2;
  }

  const matches = findPrivateTerms(text, terms);
  for (const { term, line } of matches) {
    console.error(`Private term "${term}" found at line ${line}.`);
  }
  return matches.length === 0 ? 0 : 1;
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
