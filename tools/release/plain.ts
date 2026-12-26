/**
 * Puts the plain list of changes on the releases pages: `node tools/release/plain.ts <yyyy-mm-dd>` in a
 * checkout of the release branch with its history. The pages are then complete before a model writes
 * the text, and when the release is merged without it. It asks no model and needs no installed package.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { changesBetween, previousRelease } from './changes.ts';
import { plainSection, putRelease } from './pages.ts';

const [date] = process.argv.slice(2);
if (date === undefined) {
  console.error('Usage: node tools/release/plain.ts <yyyy-mm-dd>');
  process.exit(2);
}
const version: string = JSON.parse(readFileSync('.release-please-manifest.json', 'utf8'))['.'];
const changes = changesBetween(previousRelease('HEAD'), 'HEAD');
for (const language of ['en', 'uk'] as const) {
  const page = `docs/user/${language}/releases.md`;
  const section = plainSection({ version, date, changes, language });
  writeFileSync(page, putRelease(readFileSync(page, 'utf8'), section));
}
