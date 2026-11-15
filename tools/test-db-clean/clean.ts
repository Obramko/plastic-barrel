/**
 * Drops the test databases, templates and half-built templates that test runs left on the
 * development database: `pnpm db:clean-tests`. It drops only what is more than three hours old, has
 * no connection and is not being built, keeps the templates of this checkout's migrations and never
 * touches a database outside the test names (`pb_test_*`, `pb_tpl_*`, `pb_bld_*`). Honours
 * TEST_DATABASE_URL. `pnpm test` runs the same cleaning before it starts.
 */
import { cleanTestDatabases } from '@plastic-barrel/db/testing';

const { dropped, inUse } = await cleanTestDatabases();
for (const name of dropped) console.log(`dropped ${name}`);
for (const name of inUse) console.log(`kept ${name}: in use`);
console.log(`Dropped ${dropped.length} test databases.`);
