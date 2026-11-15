import { randomBytes } from 'node:crypto';
import { type Kysely, sql } from 'kysely';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from './database.ts';
import { MIGRATIONS, migrateToLatest } from './migrations.ts';
import {
  buildingName,
  cleanTestDatabases,
  copyTemplate,
  createTestDatabase,
  ensureTemplate,
  LOADED_CODE,
  lockKey,
  migrationSources,
  TEST_POOL_SIZE,
  type TestDatabase,
  templateName,
} from './test-db.ts';

const ADMIN_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:54329/postgres';

/** Columns a migration fills with the time or a random id: they differ between any two runs. */
const VOLATILE = /(^|_)(id|at)$/;

async function rows(db: Kysely<Database>, query: string): Promise<unknown[]> {
  return (await sql.raw(query).execute(db)).rows;
}

/** Every row of every table that has rows after migrating, without the volatile columns. */
async function seededRows(db: Kysely<Database>): Promise<Record<string, unknown[]>> {
  const { rows: tables } = await sql<{ table_name: string }>`
    select table_name from information_schema.tables
    where table_schema = 'public' and table_name not like 'kysely_%'
    order by table_name`.execute(db);
  const seeded: Record<string, unknown[]> = {};
  for (const { table_name: table } of tables) {
    const found = await rows(db, `select to_jsonb(t) as row from "${table}" t`);
    if (found.length === 0) continue;
    seeded[table] = (found as { row: Record<string, unknown> }[])
      .map(({ row }) =>
        JSON.stringify(
          Object.entries(row)
            .filter(([column]) => !VOLATILE.test(column))
            .sort(([a], [b]) => a.localeCompare(b)),
        ),
      )
      .sort();
  }
  return seeded;
}

async function snapshot(db: Kysely<Database>) {
  return {
    columns: await rows(
      db,
      `select table_name, column_name, data_type, column_default, is_nullable
       from information_schema.columns where table_schema = 'public'
       order by table_name, column_name`,
    ),
    indexes: await rows(
      db,
      `select indexname, indexdef from pg_indexes where schemaname = 'public'
       order by indexname`,
    ),
    constraints: await rows(
      db,
      `select conrelid::regclass::text as on_table, conname, pg_get_constraintdef(oid) as definition
       from pg_constraint where connamespace = 'public'::regnamespace
       order by on_table, conname`,
    ),
    migrations: await rows(db, 'select name from kysely_migration order by name'),
    seeded: await seededRows(db),
  };
}

const opened: TestDatabase[] = [];

async function open(options: Parameters<typeof createTestDatabase>[0] = {}): Promise<TestDatabase> {
  const database = await createTestDatabase(options);
  opened.push(database);
  return database;
}

afterEach(async () => {
  await Promise.all(opened.splice(0).map((database) => database.drop()));
});

describe('createTestDatabase', () => {
  it('gives a copy the same schema and rows as a fresh migration run', async () => {
    const copy = await open();
    const fresh = await open({ fromScratch: true });
    expect(await snapshot(copy.db)).toEqual(await snapshot(fresh.db));
  });

  it('gives a copy stopped at a migration the same schema and rows as a fresh run', async () => {
    const copy = await open({ migrateTo: '0026-builtin-roles' });
    const fresh = await open({ fromScratch: true, migrateTo: '0026-builtin-roles' });
    expect(await snapshot(copy.db)).toEqual(await snapshot(fresh.db));
  });

  it('keeps copies made at the same time apart', async () => {
    const copies = await Promise.all([open(), open(), open(), open()]);
    const [first, ...others] = copies as [TestDatabase, ...TestDatabase[]];
    await first.db
      .insertInto('printers')
      .values({
        name: 'Whiskers',
        adapter: 'moonraker',
        base_url: 'http://127.0.0.1:7125',
        api_key_encrypted: '',
      })
      .execute();
    for (const other of others) {
      const found = await other.db
        .selectFrom('printers')
        .select('name')
        .where('name', '=', 'Whiskers')
        .execute();
      expect(found).toEqual([]);
    }
  });

  // The last step waits for a checkpoint, which the rest of the machine can make slow.
  it('does not wait long for a slow drop, which still happens', { timeout: 60_000 }, async () => {
    const { db, drop } = await createTestDatabase();
    const { rows: named } = await sql<{ name: string }>`
      select current_database() as name`.execute(db);
    const name = named[0]?.name as string;
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    const blocker = new pg.Client({ connectionString: ADMIN_URL });
    await blocker.connect();
    try {
      await blocker.query('begin');
      await blocker.query('select 1 from pg_database where datname = $1 for update', [name]);
      await drop();
      const present = () => admin.query('select 1 from pg_database where datname = $1', [name]);
      expect((await present()).rows).toHaveLength(1);
      await blocker.query('rollback');
      await vi.waitFor(async () => expect((await present()).rows).toHaveLength(0), {
        timeout: 55_000,
      });
    } finally {
      await Promise.all([admin.end(), blocker.end()]);
    }
  });

  it('holds no connection of its own while the database is open', async () => {
    const ended = vi.spyOn(pg.Client.prototype, 'end');
    const { db } = await open();
    const closed = ended.mock.contexts.map((client) => (client as pg.Client).database);
    ended.mockRestore();
    expect(closed).toContain(new URL(ADMIN_URL).pathname.slice(1));
    expect(await sql`select 1 as one`.execute(db)).toMatchObject({ rows: [{ one: 1 }] });
  });

  it('keeps to a small pool however many queries wait', async () => {
    const { db } = await open();
    const backends = await Promise.all(
      Array.from({ length: 12 }, async () => {
        const { rows } = await sql<{ pid: number }>`
          select pg_backend_pid() as pid, pg_sleep(0.05)`.execute(db);
        return rows[0]?.pid;
      }),
    );
    expect(new Set(backends).size).toBeLessThanOrEqual(TEST_POOL_SIZE);
  });

  it('reports a migration target that does not exist', async () => {
    await expect(
      createTestDatabase({ fromScratch: true, migrateTo: '9999-laser-mouse' }),
    ).rejects.toThrow('Unknown migration 9999-laser-mouse');
  });
});

describe('migrationSources', () => {
  it('holds the code this run loaded as well as the text on disk', async () => {
    const sources = await migrationSources();
    expect(sources['0001-printers.ts']).toContain('createTable');
    expect(sources[LOADED_CODE]).toContain(String(MIGRATIONS['0001-printers']?.up));
  });
});

describe('templateName', () => {
  const sources = { 'migrations.ts': 'list', '0001-printers.ts': 'cat tree' };

  it('stays the same for the same sources, in any order', () => {
    const reordered = { '0001-printers.ts': 'cat tree', 'migrations.ts': 'list' };
    expect(templateName(reordered)).toBe(templateName(sources));
  });

  it('changes when the text of one migration changes', () => {
    const edited = { ...sources, '0001-printers.ts': 'scratching post' };
    expect(templateName(edited)).not.toBe(templateName(sources));
  });

  it('changes when a migration is added', () => {
    const added = { ...sources, '0002-accounts.ts': 'laser mouse' };
    expect(templateName(added)).not.toBe(templateName(sources));
  });

  it('gives each migration target its own template', () => {
    expect(templateName(sources, '0026-builtin-roles')).toMatch(
      /^pb_tpl_[0-9a-f]{12}_0026_builtin_roles$/,
    );
    expect(templateName(sources)).toMatch(/^pb_tpl_[0-9a-f]{12}_latest$/);
  });

  it('fits a PostgreSQL name, which would be cut short without a word', () => {
    expect(templateName(sources, `0001-${'cat-wand-'.repeat(20)}`).length).toBeLessThanOrEqual(63);
  });
});

describe('ensureTemplate', () => {
  const clients: pg.Client[] = [];
  const names: string[] = [];

  async function client(): Promise<pg.Client> {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    clients.push(admin);
    return admin;
  }

  /** A template of this test alone: nothing else in the clone builds or copies it. */
  function freshName(): string {
    const name = templateName({ 'test.ts': randomBytes(6).toString('hex') });
    names.push(name, buildingName(name));
    return name;
  }

  async function exists(name: string): Promise<boolean> {
    const admin = await client();
    const { rows: found } = await admin.query('select 1 from pg_database where datname = $1', [
      name,
    ]);
    return found.length > 0;
  }

  afterEach(async () => {
    const admin = await client();
    for (const name of names.splice(0)) {
      const { rows: found } = await admin.query('select 1 from pg_database where datname = $1', [
        name,
      ]);
      if (found.length === 0) continue;
      await admin.query(`alter database ${name} with is_template false`);
      await admin.query(`drop database ${name} with (force)`);
    }
    await Promise.all(clients.splice(0).map((open) => open.end()));
  });

  it('builds once when several workers ask at the same time', async () => {
    const template = freshName();
    let builds = 0;
    const migrate = async (db: Kysely<Database>) => {
      builds += 1;
      await migrateToLatest(db);
    };
    const admins = await Promise.all([client(), client(), client(), client()]);
    await Promise.all(
      admins.map((admin) => ensureTemplate({ admin, adminUrl: ADMIN_URL, template, migrate })),
    );
    expect(builds).toBe(1);
    expect(await exists(template)).toBe(true);
    expect(await exists(buildingName(template))).toBe(false);
  });

  it('does not build a template that exists', async () => {
    const template = freshName();
    let builds = 0;
    const migrate = async () => {
      builds += 1;
    };
    const admin = await client();
    await ensureTemplate({ admin, adminUrl: ADMIN_URL, template, migrate });
    await ensureTemplate({ admin, adminUrl: ADMIN_URL, template, migrate });
    expect(builds).toBe(1);
  });

  it('marks the template so that nobody can connect to it or drop it by accident', async () => {
    const template = freshName();
    const admin = await client();
    await ensureTemplate({ admin, adminUrl: ADMIN_URL, template, migrate: async () => {} });
    const { rows: found } = await admin.query(
      'select datistemplate, datallowconn from pg_database where datname = $1',
      [template],
    );
    expect(found).toEqual([{ datistemplate: true, datallowconn: false }]);
  });

  it('leaves no template and frees the lock when a migration fails', async () => {
    const template = freshName();
    const admin = await client();
    await expect(
      ensureTemplate({
        admin,
        adminUrl: ADMIN_URL,
        template,
        migrate: async () => {
          throw new Error('the cat sat on the keyboard');
        },
      }),
    ).rejects.toThrow('the cat sat on the keyboard');
    expect(await exists(template)).toBe(false);

    const other = await client();
    const { rows: locked } = await other.query(
      'select pg_try_advisory_lock($1) as free, pg_advisory_unlock($1)',
      [lockKey(template)],
    );
    expect(locked[0]?.free).toBe(true);
  });

  it('builds over what a crashed run left behind', async () => {
    const template = freshName();
    const admin = await client();
    await admin.query(`create database ${buildingName(template)}`);
    await ensureTemplate({ admin, adminUrl: ADMIN_URL, template, migrate: migrateToLatest });
    expect(await exists(template)).toBe(true);
    expect(await exists(buildingName(template))).toBe(false);
  });

  it('builds over a crash between marking the template and naming it', async () => {
    const template = freshName();
    const admin = await client();
    const building = buildingName(template);
    await admin.query(`create database ${building}`);
    await admin.query(`alter database ${building} with is_template true allow_connections false`);
    await ensureTemplate({ admin, adminUrl: ADMIN_URL, template, migrate: migrateToLatest });
    expect(await exists(template)).toBe(true);
    expect(await exists(building)).toBe(false);
  });

  it('waits for a run that is building, then uses what it built', async () => {
    const template = freshName();
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = () => {};
    const building = new Promise<void>((resolve) => {
      started = resolve;
    });
    const slow = ensureTemplate({
      admin: await client(),
      adminUrl: ADMIN_URL,
      template,
      migrate: async () => {
        started();
        await held;
      },
    });
    await building;
    let builds = 0;
    const waiting = await client();
    const second = ensureTemplate({
      admin: waiting,
      adminUrl: ADMIN_URL,
      template,
      migrate: async () => {
        builds += 1;
      },
    });
    const watcher = await client();
    try {
      await vi.waitFor(
        async () => {
          const { rows: seen } = await watcher.query(
            'select wait_event from pg_stat_activity where pid = $1',
            [(waiting as unknown as { processID: number }).processID],
          );
          expect(seen[0]?.wait_event).toBe('advisory');
        },
        { timeout: 10_000 },
      );
    } finally {
      release();
    }
    await Promise.all([slow, second]);
    expect(builds).toBe(0);
  });
});

describe('copyTemplate', () => {
  const clients: pg.Client[] = [];
  const names: string[] = [];

  async function client(): Promise<pg.Client> {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    clients.push(admin);
    return admin;
  }

  async function waitingOn(watcher: pg.Client, statement: string): Promise<void> {
    await vi.waitFor(
      async () => {
        const { rows: seen } = await watcher.query(
          "select 1 from pg_stat_activity where query = $1 and wait_event_type = 'Lock'",
          [statement],
        );
        expect(seen).toHaveLength(1);
      },
      { timeout: 10_000 },
    );
  }

  afterEach(async () => {
    const admin = await client();
    for (const name of names.splice(0)) {
      const { rows: found } = await admin.query('select 1 from pg_database where datname = $1', [
        name,
      ]);
      if (found.length === 0) continue;
      await admin.query(`alter database ${name} with is_template false`);
      await admin.query(`drop database ${name} with (force)`);
    }
    await Promise.all(clients.splice(0).map((open) => open.end()));
  });

  it('builds the template again when a cleaner drops it during the copy', async () => {
    const template = templateName({ 'cat.ts': randomBytes(6).toString('hex') });
    const copy = `pb_test_${randomBytes(6).toString('hex')}`;
    names.push(template, buildingName(template), copy);
    let builds = 0;
    const migrate = async () => {
      builds += 1;
    };
    const admin = await client();
    await ensureTemplate({ admin, adminUrl: ADMIN_URL, template, migrate });

    // A cleaner has the template's lock for its drop and waits for the catalog row.
    const cleaner = await client();
    await cleaner.query(`alter database ${template} with is_template false`);
    const blocker = await client();
    await blocker.query('begin');
    await blocker.query('select 1 from pg_database where datname = $1 for update', [template]);
    const dropStatement = `drop database ${template}`;
    const dropped = cleaner.query(dropStatement);
    const watcher = await client();
    await waitingOn(watcher, dropStatement);

    const copied = copyTemplate({ admin, adminUrl: ADMIN_URL, template, migrate, name: copy });
    await waitingOn(watcher, `create database ${copy} template ${template}`);
    await blocker.query('rollback');
    await dropped;
    await copied;

    expect(builds).toBe(2);
    const { rows: found } = await watcher.query('select 1 from pg_database where datname = $1', [
      copy,
    ]);
    expect(found).toHaveLength(1);
  });
});

describe('cleanTestDatabases', () => {
  let admin: pg.Client;
  const made: string[] = [];
  const mine = (name: string) => made.includes(name);
  const hex = () => randomBytes(6).toString('hex');

  async function make(name: string, options: { template?: boolean } = {}): Promise<string> {
    await admin.query(`create database ${name}`);
    made.push(name);
    if (options.template === true) {
      await admin.query(`alter database ${name} with is_template true allow_connections false`);
    }
    return name;
  }

  async function left(): Promise<string[]> {
    const { rows: found } = await admin.query<{ datname: string }>(
      'select datname from pg_database where datname = any($1) order by datname',
      [made],
    );
    return found.map((row) => row.datname);
  }

  beforeEach(async () => {
    admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
  });

  afterEach(async () => {
    for (const name of await left()) {
      await admin.query(`alter database ${name} with is_template false`);
      await admin.query(`drop database ${name} with (force)`);
    }
    made.splice(0);
    await admin.end();
  });

  it('drops abandoned test databases, templates and half-built templates', async () => {
    const test = await make(`pb_test_${hex()}`);
    const template = await make(templateName({ 'cat.ts': hex() }), { template: true });
    const building = await make(buildingName(templateName({ 'cat.ts': hex() })), {
      template: true,
    });

    const cleaned = await cleanTestDatabases({ minAgeSeconds: 0, only: mine });

    expect(cleaned.dropped.sort()).toEqual([building, test, template].sort());
    expect(cleaned.inUse).toEqual([]);
    expect(await left()).toEqual([]);
  });

  it('leaves a database somebody is connected to', async () => {
    const test = await make(`pb_test_${hex()}`);
    const url = new URL(ADMIN_URL);
    url.pathname = `/${test}`;
    const user = new pg.Client({ connectionString: url.toString() });
    await user.connect();
    try {
      expect(await cleanTestDatabases({ minAgeSeconds: 0, only: mine })).toEqual({
        dropped: [],
        inUse: [test],
      });
    } finally {
      await user.end();
    }
    expect(await left()).toEqual([test]);
  });

  it('leaves a template that a test run is building', async () => {
    const template = templateName({ 'cat.ts': hex() });
    const building = await make(buildingName(template));
    const builder = new pg.Client({ connectionString: ADMIN_URL });
    await builder.connect();
    try {
      await builder.query('select pg_advisory_lock($1)', [lockKey(template)]);
      expect(await cleanTestDatabases({ minAgeSeconds: 0, only: mine })).toEqual({
        dropped: [],
        inUse: [building],
      });
    } finally {
      await builder.end();
    }
    expect(await left()).toEqual([building]);
  });

  it('leaves databases younger than the given age', async () => {
    const test = await make(`pb_test_${hex()}`);
    expect(await cleanTestDatabases({ minAgeSeconds: 3600, only: mine })).toEqual({
      dropped: [],
      inUse: [],
    });
    expect(await left()).toEqual([test]);
  });

  it('keeps the templates of the migrations this checkout has', async () => {
    const current = await make(templateName(await migrationSources(), 'cat-toy'), {
      template: true,
    });
    expect((await cleanTestDatabases({ minAgeSeconds: 0, only: mine })).dropped).toEqual([]);
    expect(await left()).toEqual([current]);
  });

  it('never touches a database outside the test names', async () => {
    const others = [
      await make(`pb_cat_${hex()}`),
      await make(`laser_mouse_${hex()}`),
      await make(`xpb_test_${hex()}`),
    ];
    expect((await cleanTestDatabases({ minAgeSeconds: 0, only: mine })).dropped).toEqual([]);
    expect(await left()).toEqual(others.sort());
  });
});
