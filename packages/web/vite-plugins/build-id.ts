/**
 * Names the build of the web app. The bundle carries the id as `import.meta.env.VITE_PB_BUILD_ID`,
 * and the build writes it into `build-id.txt` next to `index.html`, where the server reads it and
 * announces it on the event stream. An open screen whose id differs from the server's runs an older
 * build (spec `2026-12-21-new-build-reload-design.md`).
 */
import { execFileSync } from 'node:child_process';
import type { Plugin } from 'vite';

/** The file in the build that holds the id. */
export const BUILD_ID_FILE = 'build-id.txt';

export interface GitState {
  sha: string;
  /** Whether the working tree has changes the commit does not hold. */
  dirty: boolean;
}

export interface BuildIdSources {
  /** `PB_COMMIT`, which the image build, CI and the upgrade check set. */
  commit: string | undefined;
  /** The checked-out commit, or null where there is no git. */
  git: () => GitState | null;
  now: () => number;
}

/**
 * The commit the build names; else the checked-out one, with a time stamp when the tree has
 * changes; else `local-` and a time stamp. Two builds of different code never share an id.
 */
export function resolveBuildId({ commit, git, now }: BuildIdSources): string {
  const named = commit?.trim();
  if (named) return named;
  const stamp = now().toString(36);
  const state = git();
  if (state === null) return `local-${stamp}`;
  return state.dirty ? `${state.sha}-${stamp}` : state.sha;
}

/** The commit checked out where the build runs, or null when git or the repository is missing. */
export function readGit(cwd: string): GitState | null {
  try {
    const run = (...args: string[]) =>
      execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const sha = run('rev-parse', '--short=12', 'HEAD').trim();
    const dirty = run('status', '--porcelain', '--untracked-files=no').trim() !== '';
    return sha === '' ? null : { sha, dirty };
  } catch {
    return null;
  }
}

/** Gives the bundle `id` and writes it into the build. */
export function buildId(id: string): Plugin {
  return {
    name: 'plastic-barrel-build-id',
    config() {
      return { define: { 'import.meta.env.VITE_PB_BUILD_ID': JSON.stringify(id) } };
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: BUILD_ID_FILE, source: `${id}\n` });
    },
  };
}
