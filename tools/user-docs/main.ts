/**
 * Usage:
 *   pnpm docs:user --check                 check docs/user; exit 1 on any error, print warnings
 *   pnpm docs:user --stamp <uk page>...    record which English text each Ukrainian page translates
 */
import { relative } from 'node:path';
import { shotNames } from '../doc-screenshots/shots.ts';
import { checkUserDocs, stampTranslation, userDocsRoot } from './check.ts';

const [command, ...files] = process.argv.slice(2);

if (command === '--check' && files.length === 0) {
  const findings = await checkUserDocs(userDocsRoot, { shots: shotNames() });
  for (const finding of findings) {
    const path = relative(process.cwd(), `${userDocsRoot}/${finding.file}`);
    console.error(`${finding.level}: ${path} ${finding.message}`);
  }
  const errors = findings.filter((finding) => finding.level === 'error').length;
  if (errors > 0) {
    console.error(`docs:user: ${errors} error(s)`);
    process.exit(1);
  }
  console.log('docs:user: pages, translations and links are in step');
} else if (command === '--stamp' && files.length > 0) {
  for (const file of files) {
    console.log(`${file}: translates ${await stampTranslation(file)}`);
  }
} else {
  console.error('Usage: pnpm docs:user --check | pnpm docs:user --stamp <uk page>...');
  process.exit(2);
}
