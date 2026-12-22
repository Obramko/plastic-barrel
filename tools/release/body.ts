/**
 * Prints the text of a GitHub release: `node tools/release/body.ts <version> <migrations file>`. The
 * file holds the "Database migrations" section; the rest comes from the releases pages in `docs/user`
 * and from CHANGELOG.md, so run it at the tag. It needs no installed package.
 */
import { existsSync, readFileSync } from 'node:fs';
import { releaseBody, takeRelease } from './pages.ts';

const [version, migrations] = process.argv.slice(2);
if (version === undefined || migrations === undefined) {
  console.error('Usage: node tools/release/body.ts <version> <migrations file>');
  process.exit(2);
}
const from = (page: string) =>
  existsSync(page) ? takeRelease(readFileSync(page, 'utf8'), version) : null;
const plain = from('CHANGELOG.md');
if (plain === null) throw new Error(`CHANGELOG.md does not list ${version}`);
process.stdout.write(
  releaseBody({
    version,
    english: from('docs/user/en/releases.md'),
    ukrainian: from('docs/user/uk/releases.md'),
    plain,
    migrations: readFileSync(migrations, 'utf8'),
  }),
);
