/**
 * Generates docs/schema.md from the migrations: `pnpm docs:schema`.
 * With --check it only compares and exits 1 when the file is stale (used by `pnpm check` and CI).
 * Needs the development database (`pnpm db:up`) or TEST_DATABASE_URL.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createTestDatabase } from '@plastic-barrel/db/testing';
import type { Kysely } from 'kysely';
import { introspect } from './introspect.ts';
import { renderSchemaDoc, undescribed } from './render.ts';

const target = resolve(import.meta.dirname, '../../docs/schema.md');
const check = process.argv.includes('--check');

const database = await createTestDatabase();
let doc: string;
let missing: string[];
try {
  const model = await introspect(database.db as unknown as Kysely<unknown>);
  missing = undescribed(model);
  doc = renderSchemaDoc(model);
} finally {
  await database.drop();
}

if (missing.length > 0) {
  console.error(
    `These have no description; add them to describeTable in their migration:\n- ${missing.join('\n- ')}`,
  );
  process.exit(1);
}

if (check) {
  let current = '';
  try {
    current = readFileSync(target, 'utf8');
  } catch {
    // Missing counts as stale.
  }
  if (current !== doc) {
    console.error('docs/schema.md is out of date. Run `pnpm docs:schema` and commit the result.');
    process.exit(1);
  }
  console.log('docs/schema.md is up to date.');
} else {
  writeFileSync(target, doc);
  console.log('Wrote docs/schema.md');
}
