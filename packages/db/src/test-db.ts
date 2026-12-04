import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Clock, systemClock } from '@plastic-barrel/core';
import { type Kysely, sql } from 'kysely';
import pg from 'pg';
import { createDatabase, type Database } from './database.ts';
import { DatabaseBackend } from './files/database-backend.ts';
import { DiskBackend } from './files/disk.ts';
import { type FilePolicy, type FileRecipe, FileStore } from './files/store.ts';
import { MIGRATIONS, migrateTo, migrateToLatest } from './migrations.ts';
import { PLATE_FILE_RECIPES } from './plate-files.ts';

const DEFAULT_URL = 'postgres://postgres:postgres@127.0.0.1:54329/postgres';

export interface TestDatabase {
  db: Kysely<Database>;
  /** The connection string of the database, for tools that connect on their own. */
  url: string;
  drop(): Promise<void>;
}

export interface TestDatabaseOptions {
  /** Stop at this migration instead of the latest, to fill old tables before migrating further. */
  migrateTo?: string;
  /** Run the migrations on an empty database instead of copying a template of their result. */
  fromScratch?: boolean;
  /** Leave the database without tables, as before the server's first start. */
  empty?: boolean;
}

/**
 * How long `drop` waits for the server. Each drop left to it holds a connection until it ends, so
 * this is as long as a hook of 10 s can spare: with 2 s, a busy machine ran out of connections.
 */
const DROP_WAIT_MS = 5000;

/**
 * How many connections one test database may open. A pool keeps what it opened, and each worker
 * holds a pool: at 10 each, 16 workers filled the server's 100 with idle connections, and refused
 * the next client, whoever it was. At 3 they hold 48, plus the admin connections of creating and
 * dropping databases.
 */
export const TEST_POOL_SIZE = 3;

/** PostgreSQL cuts a longer name without a word, and then finds no database under the full one. */
const MAX_NAME_LENGTH = 63;

/**
 * The name of the template that holds the result of `sources` (file name to text), up to `target`
 * or to the latest migration. Other migrations give another name, so worktrees on different
 * migrations never share a template, and a stale one is never copied.
 */
export function templateName(sources: Record<string, string>, target?: string): string {
  const label = (target ?? 'latest').toLowerCase().replace(/[^a-z0-9]/g, '_');
  return `pb_tpl_${templateKey(sources)}_${label}`.slice(0, MAX_NAME_LENGTH);
}

/** The part of a template name that stands for `sources`; every target of them shares it. */
function templateKey(sources: Record<string, string>): string {
  const hash = createHash('sha256');
  for (const file of Object.keys(sources).sort()) hash.update(`${file}\0${sources[file]}\0`);
  return hash.digest('hex').slice(0, 12);
}

/** Where a template is migrated. A crash leaves this name behind, never a half-built template. */
export function buildingName(template: string): string {
  return template.replace(/^pb_tpl_/, 'pb_bld_');
}

/** The advisory lock of one template: builds of other templates need not wait for it. */
export function lockKey(template: string): string {
  return createHash('sha256').update(template).digest().readBigInt64BE().toString();
}

let sources: Promise<Record<string, string>> | undefined;

/**
 * Everything a migration run depends on: the list and all that sits beside the migrations, and the
 * code that really runs. Vitest keeps serving a module edited during a run, so a build from it must
 * not land under the name of the new text, where later runs would copy it.
 */
/** Under this name `migrationSources` keeps the code the run loaded, which may be older than the disk. */
export const LOADED_CODE = 'loaded code';

export function migrationSources(): Promise<Record<string, string>> {
  sources ??= (async () => {
    const dir = new URL('./migrations/', import.meta.url);
    const files = (await readdir(dir)).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    const texts = await Promise.all(files.map((file) => readFile(new URL(file, dir), 'utf8')));
    return {
      ...Object.fromEntries(files.map((file, i) => [file, texts[i] as string])),
      'migrations.ts': await readFile(new URL('./migrations.ts', import.meta.url), 'utf8'),
      [LOADED_CODE]: Object.entries(MIGRATIONS)
        .map(([name, { up, down }]) => `${name}\0${up}\0${down}`)
        .join('\0'),
    };
  })();
  return sources;
}

async function connectAdmin(adminUrl: string): Promise<pg.Client> {
  const admin = new pg.Client({ connectionString: adminUrl });
  try {
    await admin.connect();
  } catch (error) {
    throw new Error(
      `Cannot reach the test database at ${adminUrl}. Start the development database with \`pnpm db:up\`.`,
      { cause: error },
    );
  }
  return admin;
}

function databaseUrl(adminUrl: string, name: string): string {
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

async function databaseExists(admin: pg.Client, name: string): Promise<boolean> {
  const { rows } = await admin.query('select 1 from pg_database where datname = $1', [name]);
  return rows.length > 0;
}

/**
 * The pool resolves before its sockets are gone. Dropping or renaming the database right away fails
 * or kills those backends, and the dying client raises an uncaught FATAL error, so wait for them.
 */
async function connectionsGone(admin: pg.Client, name: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const { rows } = await admin.query(
      'select count(*)::int as n from pg_stat_activity where datname = $1',
      [name],
    );
    if (rows[0]?.n === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * Builds `template` unless it exists. The lock keeps a second worker, or a second worktree on the
 * same migrations, from building it too. The name appears only as the last step, so a template
 * under its own name is always complete and can be checked for without the lock.
 */
export async function ensureTemplate(options: {
  admin: pg.Client;
  adminUrl: string;
  template: string;
  migrate: (db: Kysely<Database>) => Promise<void>;
}): Promise<void> {
  const { admin, adminUrl, template, migrate } = options;
  if (await databaseExists(admin, template)) return;
  const key = lockKey(template);
  await admin.query('select pg_advisory_lock($1)', [key]);
  try {
    if (await databaseExists(admin, template)) return;
    const building = buildingName(template);
    if (await databaseExists(admin, building)) {
      // A crash right before the rename leaves it marked as a template, which cannot be dropped.
      await admin.query(`alter database ${building} with is_template false`);
      await admin.query(`drop database ${building} with (force)`);
    }
    await admin.query(`create database ${building}`);
    const db = createDatabase(databaseUrl(adminUrl, building));
    try {
      await migrate(db);
    } finally {
      await db.destroy();
    }
    await connectionsGone(admin, building);
    await admin.query(`alter database ${building} with is_template true allow_connections false`);
    await admin.query(`alter database ${building} rename to ${template}`);
  } finally {
    await admin.query('select pg_advisory_unlock($1)', [key]);
  }
}

/**
 * Creates the database `name` as a copy of `template`, which is built first unless it exists.
 * `cleanTestDatabases` may drop an old template between that check and the copy; the copy then
 * finds no template, and builds it again.
 */
export async function copyTemplate(options: {
  admin: pg.Client;
  adminUrl: string;
  template: string;
  migrate: (db: Kysely<Database>) => Promise<void>;
  name: string;
}): Promise<void> {
  const { admin, template, name } = options;
  for (let attempt = 1; ; attempt++) {
    await ensureTemplate(options);
    try {
      await admin.query(`create database ${name} template ${template}`);
      return;
    } catch (error) {
      const gone = (error as { code?: string }).code === UNDEFINED_DATABASE;
      if (!gone || attempt === 3) throw error;
    }
  }
}

/** The PostgreSQL error code of a database that does not exist. */
const UNDEFINED_DATABASE = '3D000';

/** The PostgreSQL error code of a database that has connections, which a plain drop refuses. */
const OBJECT_IN_USE = '55006';

/** Names of the databases that tests create: copies, templates and templates being built. */
const TEST_DATABASE_NAME = '^pb_(test|tpl|bld)_';

/**
 * How old a test database must be before `cleanTestDatabases` drops it by default. A test file runs
 * for minutes, and its pool may close idle connections, so a young database without connections may
 * still be in use. Three hours is far longer than any run.
 */
export const STALE_AFTER_SECONDS = 3 * 60 * 60;

export interface CleanedDatabases {
  dropped: string[];
  /** Old enough to drop, but somebody is connected to it or building it. */
  inUse: string[];
}

/**
 * Drops the test databases, templates and half-built templates that runs left behind: a killed
 * run, a timed-out hook or a drop that never finished leaves its copy, and every change of the
 * migrations leaves a set of templates. It drops only what is at least `minAgeSeconds` old, has no
 * connection and is not being built, and keeps the templates of this checkout's migrations. A run
 * that still copies a dropped template builds it again (`copyTemplate`).
 */
export async function cleanTestDatabases(
  options: {
    minAgeSeconds?: number;
    /** Looks only at the databases this accepts, so that a test can leave other runs alone. */
    only?: (name: string) => boolean;
  } = {},
): Promise<CleanedDatabases> {
  const adminUrl = process.env.TEST_DATABASE_URL ?? DEFAULT_URL;
  const keep = `pb_tpl_${templateKey(await migrationSources())}_`;
  const admin = await connectAdmin(adminUrl);
  const cleaned: CleanedDatabases = { dropped: [], inUse: [] };
  try {
    // The server writes PG_VERSION once, when it creates the database, and never again.
    const { rows } = await admin.query<{ name: string; connections: number }>(
      `select d.datname as name,
         (select count(*)::int from pg_stat_activity a where a.datname = d.datname) as connections
       from pg_database d
       where d.datname ~ $1
         and now() - (pg_stat_file('base/' || d.oid || '/PG_VERSION', true)).modification
           >= make_interval(secs => $2)
       order by d.datname`,
      [TEST_DATABASE_NAME, options.minAgeSeconds ?? STALE_AFTER_SECONDS],
    );
    for (const { name, connections } of rows) {
      if (name.startsWith(keep) || (options.only !== undefined && !options.only(name))) continue;
      const dropped = connections === 0 && (await dropTestDatabase(admin, name));
      (dropped ? cleaned.dropped : cleaned.inUse).push(name);
    }
  } finally {
    await admin.end();
  }
  return cleaned;
}

/** Drops one test database unless somebody uses it; false when it stays. */
async function dropTestDatabase(admin: pg.Client, name: string): Promise<boolean> {
  if (name.startsWith('pb_test_')) return dropUnused(admin, name);
  // A template or a build: the build of its template holds this lock, and so does the cleaner.
  const key = lockKey(name.replace(/^pb_bld_/, 'pb_tpl_'));
  const { rows } = await admin.query('select pg_try_advisory_lock($1) as locked', [key]);
  if (rows[0]?.locked !== true) return false;
  try {
    await admin.query(`alter database ${name} with is_template false`);
    const dropped = await dropUnused(admin, name);
    if (!dropped && name.startsWith('pb_tpl_')) {
      await admin.query(`alter database ${name} with is_template true`);
    }
    return dropped;
  } finally {
    await admin.query('select pg_advisory_unlock($1)', [key]);
  }
}

/** A drop without force, which the server refuses while anybody is connected. */
async function dropUnused(admin: pg.Client, name: string): Promise<boolean> {
  try {
    await admin.query(`drop database if exists ${name}`);
    return true;
  } catch (error) {
    if ((error as { code?: string }).code === OBJECT_IN_USE) return false;
    throw error;
  }
}

/**
 * A throwaway, migrated database for one test file: a copy of a template that holds the migrations'
 * result, built on first use. Needs the development database (`pnpm db:up`).
 */
export async function createTestDatabase(options: TestDatabaseOptions = {}): Promise<TestDatabase> {
  const adminUrl = process.env.TEST_DATABASE_URL ?? DEFAULT_URL;
  const admin = await connectAdmin(adminUrl);
  const name = `pb_test_${randomBytes(6).toString('hex')}`;
  const url = databaseUrl(adminUrl, name);
  const db = createDatabase(url, TEST_POOL_SIZE);
  const target = options.migrateTo;
  const migrate = (db: Kysely<Database>) =>
    target === undefined ? migrateToLatest(db) : migrateTo(db, target);
  const drop = async () => {
    await db.destroy();
    const admin = await connectAdmin(adminUrl);
    await connectionsGone(admin, name);
    // A drop waits for a checkpoint, which takes seconds on a busy machine, longer than a hook may
    // run. The server finishes a statement after its client has gone, so a slow one is left to it.
    const dropped = admin.query(`drop database if exists ${name} with (force)`);
    dropped.catch(() => {});
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      dropped,
      new Promise((resolve) => {
        timer = setTimeout(resolve, DROP_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
    await admin.end();
  };
  try {
    if (options.empty === true) {
      await admin.query(`create database ${name}`);
    } else if (options.fromScratch === true) {
      await admin.query(`create database ${name}`);
      await migrate(db);
    } else {
      const template = templateName(await migrationSources(), target);
      await copyTemplate({ admin, adminUrl, template, migrate, name });
    }
  } catch (error) {
    await drop();
    throw error;
  } finally {
    // Each open database would hold this connection, and a drop left to the server holds one too.
    await admin.end();
  }
  return { db, url, drop };
}

/**
 * Inserts a user with plain SQL, so it works on a database left at an older migration, where the
 * repository's queries may not fit the tables yet. Returns the user id.
 */
export async function insertOldUser(
  db: Kysely<Database>,
  username: string,
  roles: string[],
): Promise<string> {
  const { rows } = await sql<{ id: string }>`insert into users (username, password_hash)
    values (${username}, 'hash') returning id`.execute(db);
  const id = rows[0]?.id as string;
  for (const role of roles) {
    await sql`insert into user_roles (user_id, role) values (${id}, ${role})`.execute(db);
  }
  return id;
}

export interface TestFiles {
  files: FileStore;
  disk: DiskBackend;
  /** The folder of the disk backend, removed by `remove`. */
  dir: string;
  remove(): Promise<void>;
}

/**
 * A file store over `db` with a disk backend in a fresh temporary folder. By default new files go
 * to their kind's backend, there is no reserve, and the disk reports a terabyte free.
 */
export async function createTestFiles(
  db: Kysely<Database>,
  options: {
    clock?: Clock;
    policy?: Partial<FilePolicy>;
    freeBytes?: number;
    recipes?: Record<string, FileRecipe>;
  } = {},
): Promise<TestFiles> {
  const dir = await mkdtemp(join(tmpdir(), 'pb-files-'));
  const bsize = 4096;
  const free = options.freeBytes ?? 2 ** 40;
  const disk = new DiskBackend({
    dir,
    statfs: async () => ({ bavail: Math.floor(free / bsize), blocks: 2 ** 30, bsize }),
  });
  await disk.prepare();
  const files = new FileStore({
    db,
    backends: [disk, new DatabaseBackend(db)],
    clock: options.clock ?? systemClock,
    recipes: options.recipes ?? PLATE_FILE_RECIPES,
    policy: {
      backendFor: async () => null,
      reserveBytes: async () => 0,
      compressionLevel: async () => null,
      compressibleMediaTypes: [],
      ...options.policy,
    },
  });
  return { files, disk, dir, remove: () => rm(dir, { recursive: true, force: true }) };
}

export { type SeededCatalog, seedCatalog, seedDevelopment } from './test-fixtures/catalog.ts';

/** A finished run with nothing on it, for stock movements that need one to point at. */
export async function seedRun(db: Kysely<Database>, id: string): Promise<void> {
  await db
    .insertInto('print_runs')
    .values({
      id,
      printer_id: null,
      printer_name: 'Luna',
      version_id: null,
      source: 'manager',
      started_by: null,
      path: null,
      state: 'ended',
      yields: '{}',
      created_at: new Date(0),
    })
    .execute();
}
