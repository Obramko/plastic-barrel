/**
 * The `docker-compose.yml` attached to a GitHub release: the repository's file with its images pinned
 * to that release and without the `build:` lines, so it runs in a folder that holds nothing else.
 * Compose pulls an image before it builds one, but a pull that fails would fall back to a build
 * from a folder that is not there and report that instead of the real problem.
 *
 * `node tools/release/compose-asset.ts <version> <output file>`, version without the `v`: `0.1.0`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The tag of an image in the compose file, with the value it takes when PB_IMAGE_TAG is empty. */
const tagWithDefault = (value: string) => `\${PB_IMAGE_TAG:-${value}}`;
const DEFAULT_TAG = tagWithDefault('latest');
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

export function composeForRelease(compose: string, version: string): string {
  if (!VERSION.test(version)) {
    throw new Error(`"${version}" is not a release version such as 0.1.0`);
  }
  if (!compose.includes(DEFAULT_TAG)) {
    throw new Error(`the compose file has no image that defaults to ${DEFAULT_TAG}`);
  }
  return withoutBuilds(compose).replaceAll(DEFAULT_TAG, tagWithDefault(version));
}

/**
 * Drops every `build:` of a service. A one-line build is a path; a mapping (`build:` alone) goes with
 * the lines under it that are indented further.
 */
function withoutBuilds(compose: string): string {
  const kept: string[] = [];
  /** The indentation of the build mapping being dropped, or null outside one. */
  let dropping: number | null = null;
  for (const line of compose.split('\n')) {
    const indent = line.length - line.trimStart().length;
    if (dropping !== null && line.trim() !== '' && indent > dropping) continue;
    dropping = null;
    const build = /^(\s+)build:(.*)$/.exec(line);
    if (build === null) {
      kept.push(line);
      continue;
    }
    if ((build[2] ?? '').trim() === '') dropping = build[1]?.length ?? 0;
  }
  return kept.join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [version, output] = process.argv.slice(2);
  if (version === undefined || output === undefined) {
    console.error('usage: node tools/release/compose-asset.ts <version> <output file>');
    process.exit(2);
  }
  const compose = readFileSync(new URL('../../docker-compose.yml', import.meta.url), 'utf8');
  writeFileSync(output, composeForRelease(compose, version));
}
