import { BUILTIN_ROLES, type BuiltinRole } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountRepository, AccountRuleError } from './accounts.ts';
import { migrateTo, migrateToLatest } from './migrations.ts';
import { createTestDatabase, insertOldUser, type TestDatabase } from './test-db.ts';

/** The core's permissions in this version; the db package cannot import the api's list. */
const KNOWN = [
  'ai.connect',
  'blocks.manage',
  'catalog.manage',
  'catalog.merge',
  'catalog.view',
  'channels.link',
  'clearing.hold',
  'commands.give',
  'filaments.density',
  'filaments.map',
  'files.confirm',
  'files.distribute',
  'files.upload',
  'lights.control',
  'lights.manage',
  'lights.use',
  'locations.manage',
  'notifications.manage',
  'notifications.view',
  'orders.manage',
  'orders.view',
  'power.manage',
  'presence.manage',
  'presence.report',
  'presence.view',
  'printers.archive',
  'printers.control',
  'printers.delete',
  'printers.klipper_config',
  'printers.macros',
  'printers.maintain',
  'printers.manage',
  'printers.measure',
  'printers.operate',
  'printers.view',
  'prints.cancel',
  'prints.dispatch',
  'prints.override',
  'prints.pause',
  'prints.reject',
  'prints.start',
  'questions.ask',
  'queues.manage',
  'queues.rows',
  'queues.view',
  'rejects.view',
  'roles.manage',
  'scheduler.mode',
  'settings.manage',
  'teams.manage',
  'tokens.own',
  'users.manage',
];

const open: TestDatabase[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((test) => test.drop()));
});

async function fresh(migrateToName?: string): Promise<TestDatabase> {
  const test = await createTestDatabase(
    migrateToName === undefined ? {} : { migrateTo: migrateToName },
  );
  open.push(test);
  return test;
}

async function setup(known: readonly string[] = KNOWN) {
  const test = await fresh();
  return { test, accounts: new AccountRepository(test.db, () => known) };
}

async function record(test: TestDatabase): Promise<unknown> {
  const { rows } = await sql<{
    value: unknown;
  }>`select value from system_state where key = 'builtin_roles'`.execute(test.db);
  return rows[0]?.value;
}

function ruleCode(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    () => 'resolved',
    (error: unknown) => (error instanceof AccountRuleError ? error.code : String(error)),
  );
}

describe('the built-in roles migration', () => {
  it('migrating an old database keeps admin working', async () => {
    const test = await fresh('0025-profile-setting-values');
    const mina = { id: await insertOldUser(test.db, 'mina', ['admin']) };
    await sql`insert into roles (name, permissions) values ('night-shift', '{printers.view}')`.execute(
      test.db,
    );
    const socks = await insertOldUser(test.db, 'socks', ['night-shift']);
    await sql`update roles set permissions = array_remove(permissions, 'printers.operate')
              where name = 'operator'`.execute(test.db);
    await migrateToLatest(test.db);

    const accounts = new AccountRepository(test.db, () => KNOWN);
    const roles = await accounts.listRoles();
    expect(roles.find((r) => r.name === 'admin')?.isAdmin).toBe(true);
    expect(roles.filter((r) => r.isAdmin).map((r) => r.name)).toEqual(['admin']);
    expect((await accounts.getUser(mina.id))?.permissions).toEqual(KNOWN);
    // Migration 0079 gave every role the production views; 0125 took stock.view away.
    expect(roles.find((r) => r.name === 'operator')?.permissions).toEqual([
      'catalog.view',
      'notifications.view',
      'orders.view',
      'printers.view',
      'queues.view',
      'rejects.view',
      'tokens.own',
    ]);
    const { rows } = await sql<{
      n: number;
    }>`select count(*)::int as n from information_schema.columns
      where table_name = 'roles' and column_name = 'builtin'`.execute(test.db);
    expect(rows[0]?.n).toBe(0);
    expect(Object.keys((await record(test)) as object).sort()).toEqual([
      'admin',
      'operator',
      'viewer',
    ]);
    expect(await ruleCode(accounts.setUserRoles(mina.id, ['viewer']))).toBe('last_admin');
    const nightShift = [
      'catalog.view',
      'orders.view',
      'printers.view',
      'queues.view',
      'rejects.view',
    ];
    expect(roles.find((r) => r.name === 'night-shift')).toMatchObject({
      permissions: nightShift,
      labels: {},
      isAdmin: false,
      userCount: 1,
    });
    expect((await accounts.getUser(socks))?.permissions).toEqual(nightShift);
  });

  it('migrating says which permissions admin holds again', async () => {
    const test = await fresh('0025-profile-setting-values');
    await sql`update roles set permissions = array_remove(permissions, 'notifications.manage')
              where name = 'admin'`.execute(test.db);
    const warnings: string[] = [];
    await migrateToLatest(test.db, { warn: (message) => warnings.push(message) });
    expect(warnings).toEqual([
      'The admin role now holds every permission, including ones removed from it before: notifications.manage.',
    ]);
  });

  it('migrating an untouched admin says nothing', async () => {
    const test = await fresh('0025-profile-setting-values');
    const warnings: string[] = [];
    await migrateToLatest(test.db, { warn: (message) => warnings.push(message) });
    expect(warnings).toEqual([]);
  });

  it('migrating twice down and up gives the same record', async () => {
    const test = await fresh();
    const first = await record(test);
    await migrateTo(test.db, '0025-profile-setting-values');
    expect(await record(test)).toBeUndefined();
    const { rows } = await sql<{ comment: string }>`select col_description('roles'::regclass,
      (select attnum from pg_attribute where attrelid = 'roles'::regclass and attname = 'permissions'))
      as comment`.execute(test.db);
    expect(rows[0]?.comment).toBe('Permission names granted by this role.');
    await migrateToLatest(test.db);
    expect(await record(test)).toEqual(first);
  });
});

describe('migration 0043-archive-permissions', () => {
  async function tokenPermissions(test: TestDatabase, name: string): Promise<string[]> {
    const { rows } = await sql<{ permissions: string[] }>`select permissions from api_tokens
      where name = ${name}`.execute(test.db);
    return rows[0]?.permissions ?? [];
  }

  async function rolePermissions(test: TestDatabase, name: string): Promise<string[]> {
    const { rows } = await sql<{ permissions: string[] }>`select permissions from roles
      where name = ${name}`.execute(test.db);
    return rows[0]?.permissions ?? [];
  }

  it('migration gives printers.archive to every role and API token with printers.manage and printers.delete to none', async () => {
    const test = await fresh('0042-printer-archive');
    const mina = await insertOldUser(test.db, 'mina', []);
    await sql`insert into roles (name, permissions)
      values ('print-shop', '{printers.view,printers.manage}'), ('print-shop-too', '{printers.manage}')`.execute(
      test.db,
    );
    await sql`insert into api_tokens (user_id, name, token_hash, permissions, created_at)
      values (${mina}, 'bot', 'hash-bot', '{printers.view,printers.manage}', now())`.execute(
      test.db,
    );

    await migrateTo(test.db, '0043-archive-permissions');

    expect(await rolePermissions(test, 'print-shop')).toEqual([
      'printers.view',
      'printers.manage',
      'printers.archive',
    ]);
    expect(await rolePermissions(test, 'print-shop-too')).toEqual([
      'printers.manage',
      'printers.archive',
    ]);
    expect(await tokenPermissions(test, 'bot')).toEqual([
      'printers.view',
      'printers.manage',
      'printers.archive',
    ]);
    const { rows } = await sql<{ n: number }>`select (
      (select count(*) from roles where 'printers.delete' = any(permissions)) +
      (select count(*) from api_tokens where 'printers.delete' = any(permissions)))::int as n`.execute(
      test.db,
    );
    expect(rows[0]?.n).toBe(0);
  });

  it('a role without printers.manage does not get printers.archive', async () => {
    const test = await fresh('0042-printer-archive');
    const mina = await insertOldUser(test.db, 'mina', []);
    await sql`insert into roles (name, permissions) values ('watchers', '{printers.view}')`.execute(
      test.db,
    );
    await sql`insert into api_tokens (user_id, name, token_hash, permissions, created_at)
      values (${mina}, 'viewer-bot', 'hash-viewer', '{printers.operate}', now())`.execute(test.db);

    await migrateTo(test.db, '0043-archive-permissions');

    expect(await rolePermissions(test, 'watchers')).toEqual(['printers.view']);
    expect(await tokenPermissions(test, 'viewer-bot')).toEqual(['printers.operate']);
  });

  it('a role that holds printers.archive already is not given it twice', async () => {
    const test = await fresh('0042-printer-archive');
    const mina = await insertOldUser(test.db, 'mina', []);
    await sql`insert into roles (name, permissions)
      values ('print-shop', '{printers.manage,printers.archive}')`.execute(test.db);
    await sql`insert into api_tokens (user_id, name, token_hash, permissions, created_at)
      values (${mina}, 'bot', 'hash-bot', '{printers.archive,printers.manage}', now())`.execute(
      test.db,
    );

    await migrateTo(test.db, '0043-archive-permissions');

    expect(await rolePermissions(test, 'print-shop')).toEqual([
      'printers.manage',
      'printers.archive',
    ]);
    expect(await tokenPermissions(test, 'bot')).toEqual(['printers.archive', 'printers.manage']);
  });

  it('migrating down removes both names again', async () => {
    const test = await fresh('0042-printer-archive');
    await sql`insert into roles (name, permissions)
      values ('print-shop', '{printers.manage}'), ('cleaners', '{printers.view,printers.delete}')`.execute(
      test.db,
    );
    await migrateToLatest(test.db);

    await migrateTo(test.db, '0042-printer-archive');

    expect(await rolePermissions(test, 'print-shop')).toEqual(['printers.manage']);
    expect(await rolePermissions(test, 'cleaners')).toEqual(['printers.view']);
  });
});

describe('roles', () => {
  it('admin holds every known permission, including ones added later', async () => {
    const { accounts } = await setup([...KNOWN, 'cats.pet']);
    const socks = await accounts.createUser('socks', 'hash', ['admin']);
    expect((await accounts.getUser(socks.id))?.permissions).toEqual([...KNOWN, 'cats.pet'].sort());
    const admin = (await accounts.listRoles()).find((r) => r.name === 'admin');
    expect(admin?.permissions).toEqual([...KNOWN, 'cats.pet'].sort());
    expect(admin?.userCount).toBe(1);
  });

  it('admin cannot be deleted', async () => {
    const { accounts } = await setup();
    expect(await ruleCode(accounts.deleteRole('admin'))).toBe('admin_role_protected');
  });

  it('admin cannot have its permissions edited', async () => {
    const { accounts } = await setup();
    expect(await ruleCode(accounts.updateRole('admin', { permissions: KNOWN }))).toBe(
      'admin_role_protected',
    );
    const renamed = await accounts.updateRole('admin', {
      labels: { en: ' Head cat ', uk: 'Головний кіт' },
    });
    expect(renamed.labels).toEqual({ en: 'Head cat', uk: 'Головний кіт' });
    const cleared = await accounts.updateRole('admin', { labels: { en: 'Head cat', uk: '' } });
    expect(cleared.labels).toEqual({ en: 'Head cat' });
    expect(cleared.isAdmin).toBe(true);
  });

  it('operator can be deleted and its holders are left without roles', async () => {
    const { accounts } = await setup();
    const mina = await accounts.createUser('mina', 'hash', ['operator']);
    await accounts.deleteRole('operator');
    expect((await accounts.listRoles()).map((r) => r.name)).toEqual(['admin', 'viewer']);
    expect(await accounts.getUser(mina.id)).toMatchObject({ roles: [], permissions: [] });
    await accounts.deleteRole('scratching_post');
  });

  it('a new role needs a valid machine name and a label', async () => {
    const { accounts } = await setup();
    const label = { labels: { en: 'Camera watchers' } };
    for (const name of ['Camera', 'cam-watchers', `c${'a'.repeat(32)}`]) {
      expect(await ruleCode(accounts.createRole(name, label)), name).toBe('invalid_role');
    }
    expect(await ruleCode(accounts.createRole('camera_watchers', { labels: {} }))).toBe(
      'invalid_role',
    );
    expect(await ruleCode(accounts.createRole('camera_watchers', { labels: { en: '  ' } }))).toBe(
      'invalid_role',
    );
    const created = await accounts.createRole('camera_watchers', label);
    expect(created).toEqual({
      name: 'camera_watchers',
      labels: { en: 'Camera watchers' },
      permissions: [],
      isAdmin: false,
      userCount: 0,
    });
    const ticked = await accounts.updateRole('camera_watchers', {
      permissions: ['printers.view'],
    });
    expect(ticked).toMatchObject({
      labels: { en: 'Camera watchers' },
      permissions: ['printers.view'],
    });
  });

  it('a taken machine name is refused, and only an existing role can be edited', async () => {
    const { accounts } = await setup();
    await accounts.createRole('cat_sitters', { labels: { en: 'Cat sitters' } });
    expect(
      await ruleCode(accounts.createRole('cat_sitters', { labels: { en: 'Other sitters' } })),
    ).toBe('name_taken');
    expect(await ruleCode(accounts.createRole('viewer', { labels: { en: 'Watchers' } }))).toBe(
      'name_taken',
    );
    expect((await accounts.listRoles()).find((r) => r.name === 'cat_sitters')?.labels).toEqual({
      en: 'Cat sitters',
    });
    expect(await ruleCode(accounts.updateRole('laser_mice', { labels: { en: 'Laser' } }))).toBe(
      'role_not_found',
    );
  });

  it('a permission the farm does not know cannot be added, but a stored one may stay or go', async () => {
    const { test, accounts } = await setup();
    expect(
      await ruleCode(
        accounts.createRole('cat_sitters', {
          labels: { en: 'Cat sitters' },
          permissions: ['cats.pet'],
        }),
      ),
    ).toBe('unknown_permissions');
    await sql`insert into roles (name, permissions) values ('night_shift', '{printers.dance,printers.view}')`.execute(
      test.db,
    );
    expect(
      (await accounts.updateRole('night_shift', { permissions: ['printers.dance', 'tokens.own'] }))
        .permissions,
    ).toEqual(['printers.dance', 'tokens.own']);
    expect(
      await ruleCode(
        accounts.updateRole('night_shift', { permissions: ['tokens.own', 'cats.pet'] }),
      ),
    ).toBe('unknown_permissions');
    expect(
      (await accounts.updateRole('night_shift', { permissions: ['tokens.own'] })).permissions,
    ).toEqual(['tokens.own']);
    expect(
      await ruleCode(accounts.updateRole('night_shift', { permissions: ['printers.dance'] })),
    ).toBe('unknown_permissions');
  });

  it('a permission declared on top of the core can be given to a role', async () => {
    const { accounts } = await setup([...KNOWN, 'cameras.watch']);
    const role = await accounts.createRole('camera_watchers', {
      labels: { en: 'Camera watchers' },
      permissions: ['cameras.watch'],
    });
    expect(role.permissions).toEqual(['cameras.watch']);
  });

  it('an old role keeps its odd name', async () => {
    const { test, accounts } = await setup();
    await sql`insert into roles (name, permissions) values ('night-shift', '{printers.view}')`.execute(
      test.db,
    );
    const edited = await accounts.updateRole('night-shift', { permissions: ['printers.operate'] });
    expect(edited).toMatchObject({
      name: 'night-shift',
      labels: {},
      permissions: ['printers.operate'],
    });
    expect((await accounts.listRoles()).map((r) => r.name)).toContain('night-shift');
  });

  it('the last admin keeps the role', async () => {
    const { accounts } = await setup();
    const mina = await accounts.createUser('mina', 'hash', ['admin']);
    expect(await ruleCode(accounts.setUserRoles(mina.id, ['operator']))).toBe('last_admin');
    expect(await ruleCode(accounts.deleteUser(mina.id))).toBe('last_admin');
    const socks = await accounts.createUser('socks', 'hash', ['admin']);
    await accounts.setUserRoles(mina.id, ['operator']);
    expect(await ruleCode(accounts.deleteUser(socks.id))).toBe('last_admin');
    expect(await ruleCode(accounts.setUserRoles(socks.id, ['admin', 'viewer']))).toBe('resolved');
  });
});

function def(name: string, permissions: string[], isAdmin = false): BuiltinRole {
  return { name, isAdmin, labels: { en: name, uk: name }, permissions };
}

/** The defaults of the next version in the spec's upgrade example. */
const NEXT = [
  def('admin', [], true),
  def('operator', ['notifications.view', 'printers.clear', 'printers.operate', 'printers.view']),
  def('viewer', ['notifications.view', 'printers.clear', 'printers.view']),
  def('kiosk', ['printers.view']),
];

/** The next version's farm knows the permission it adds. */
const NEXT_KNOWN = [...KNOWN, 'printers.clear'];

async function roleMap(accounts: AccountRepository) {
  return Object.fromEntries((await accounts.listRoles()).map((r) => [r.name, r]));
}

describe('delivering built-in roles', () => {
  it('the upgrade example from the spec', async () => {
    const { test, accounts } = await setup(NEXT_KNOWN);
    // The example starts on a farm from before the kiosk role, which NEXT brings.
    await accounts.deliverBuiltinRoles(BUILTIN_ROLES.filter((role) => role.name !== 'kiosk'));
    await accounts.updateRole('operator', {
      permissions: ['notifications.view', 'printers.view', 'tokens.own'],
    });
    await accounts.deleteRole('viewer');
    await accounts.updateRole('admin', { labels: { en: 'Head cat' } });

    await accounts.deliverBuiltinRoles(NEXT);
    const roles = await roleMap(accounts);
    expect(roles.operator?.permissions).toContain('printers.clear');
    expect(roles.operator?.permissions).not.toContain('printers.operate');
    expect(roles.viewer).toBeUndefined();
    expect(roles.kiosk).toMatchObject({
      permissions: ['printers.view'],
      labels: {},
      isAdmin: false,
    });
    expect(roles.admin?.labels).toEqual({ en: 'Head cat' });
    expect(((await record(test)) as Record<string, string[]>).viewer).toContain('printers.clear');
  });

  it('a second delivery changes nothing', async () => {
    const { test, accounts } = await setup(NEXT_KNOWN);
    await accounts.deliverBuiltinRoles(NEXT);
    const roles = await accounts.listRoles();
    const delivered = await record(test);
    await accounts.deliverBuiltinRoles(NEXT);
    expect(await accounts.listRoles()).toEqual(roles);
    expect(await record(test)).toEqual(delivered);
  });

  it('a name collision is left alone', async () => {
    const { test, accounts } = await setup(NEXT_KNOWN);
    await accounts.createRole('kiosk', {
      labels: { en: 'Cat kiosk' },
      permissions: ['notifications.view'],
    });
    await accounts.deliverBuiltinRoles(NEXT);
    expect((await roleMap(accounts)).kiosk).toMatchObject({
      labels: { en: 'Cat kiosk' },
      permissions: ['notifications.view'],
    });
    expect((await record(test)) as object).toHaveProperty('kiosk', ['printers.view']);
  });

  it('a malformed record stops delivery and says why', async () => {
    const { test, accounts } = await setup(NEXT_KNOWN);
    for (const value of ['"meow"', '{"operator": "printers.view"}', '{"operator": [1]}', '[]']) {
      await sql`update system_state set value = ${value}::jsonb where key = 'builtin_roles'`.execute(
        test.db,
      );
      await expect(accounts.deliverBuiltinRoles(NEXT), value).rejects.toThrow(/builtin_roles/);
    }
    expect((await accounts.listRoles()).map((r) => r.name)).not.toContain('kiosk');
  });

  it('a missing record on a farm with users is delivered with a warning', async () => {
    const { test, accounts } = await setup(NEXT_KNOWN);
    await sql`delete from system_state where key = 'builtin_roles'`.execute(test.db);
    const quiet: string[] = [];
    await accounts.deliverBuiltinRoles(NEXT, { warn: (message) => quiet.push(message) });
    expect(quiet).toEqual([]);

    await sql`delete from system_state where key = 'builtin_roles'`.execute(test.db);
    await accounts.createUser('mina', 'hash', ['viewer']);
    const warnings: string[] = [];
    await accounts.deliverBuiltinRoles(NEXT, { warn: (message) => warnings.push(message) });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/builtin_roles/);
    expect(await record(test)).toBeDefined();
  });

  it('two deliveries at once create the role once', async () => {
    const { test, accounts } = await setup(NEXT_KNOWN);
    await sql`delete from system_state where key = 'builtin_roles'`.execute(test.db);
    await Promise.all([accounts.deliverBuiltinRoles(NEXT), accounts.deliverBuiltinRoles(NEXT)]);
    expect((await accounts.listRoles()).filter((r) => r.name === 'kiosk')).toHaveLength(1);
    const { rows } = await sql<{ n: number }>`select count(*)::int as n from system_state
      where key = 'builtin_roles'`.execute(test.db);
    expect(rows[0]?.n).toBe(1);
  });

  it('a fresh database ends with every built-in role and a full record', async () => {
    const { test, accounts } = await setup(NEXT_KNOWN);
    await accounts.deliverBuiltinRoles(BUILTIN_ROLES);
    const roles = await roleMap(accounts);
    expect(Object.keys(roles).sort()).toEqual([
      'admin',
      'dispatcher',
      'kiosk',
      'manager',
      'operator',
      'viewer',
    ]);
    expect(roles.admin?.isAdmin).toBe(true);
    for (const builtin of BUILTIN_ROLES.filter((r) => !r.isAdmin)) {
      expect(roles[builtin.name]?.permissions).toEqual([...builtin.permissions].sort());
    }
    const delivered = (await record(test)) as Record<string, string[]>;
    for (const builtin of BUILTIN_ROLES) {
      expect(delivered[builtin.name]).toEqual(expect.arrayContaining([...builtin.permissions]));
    }
  });

  it('refuses a default permission the farm does not know, before writing anything', async () => {
    const { test, accounts } = await setup(NEXT_KNOWN);
    const before = await record(test);
    const typo = [...NEXT, def('scratcher', ['notification.view'])];
    await expect(accounts.deliverBuiltinRoles(typo)).rejects.toThrow(/notification\.view/);
    expect((await accounts.listRoles()).map((r) => r.name)).not.toContain('scratcher');
    expect(await record(test)).toEqual(before);
  });

  it('a role created by hand with the name of a deleted built-in role counts as that built-in role', async () => {
    const { accounts } = await setup(NEXT_KNOWN);
    await accounts.deliverBuiltinRoles(BUILTIN_ROLES);
    await accounts.deleteRole('viewer');
    await accounts.createRole('viewer', { labels: { en: 'Watcher' } });
    await accounts.deliverBuiltinRoles(NEXT);
    expect((await roleMap(accounts)).viewer?.permissions).toEqual(['printers.clear']);
  });
});

describe('restoring built-in roles', () => {
  const viewer = BUILTIN_ROLES.find((r) => r.name === 'viewer') as BuiltinRole;
  const operator = BUILTIN_ROLES.find((r) => r.name === 'operator') as BuiltinRole;

  it('restoring a deleted role creates it with the defaults and nobody holds it', async () => {
    const { test, accounts } = await setup();
    const mina = await accounts.createUser('mina', 'hash', ['viewer']);
    await accounts.deleteRole('viewer');
    const restored = await accounts.restoreBuiltinRole(viewer);
    expect(restored).toEqual({
      name: 'viewer',
      labels: {},
      permissions: [...viewer.permissions].sort(),
      isAdmin: false,
      userCount: 0,
    });
    expect((await accounts.getUser(mina.id))?.roles).toEqual([]);
    expect(((await record(test)) as Record<string, string[]>).viewer).toEqual(viewer.permissions);
  });

  it('restore defaults replaces permissions and clears labels', async () => {
    const { test, accounts } = await setup();
    await accounts.updateRole('operator', {
      labels: { en: 'Feeder' },
      permissions: ['printers.view', 'printers.manage'],
    });
    const restored = await accounts.restoreBuiltinRole(operator);
    expect(restored.labels).toEqual({});
    expect(restored.permissions).toEqual([...operator.permissions].sort());
    expect(((await record(test)) as Record<string, string[]>).operator).toEqual(
      operator.permissions,
    );
  });

  it('restoring admin is refused', async () => {
    const { accounts } = await setup();
    const admin = BUILTIN_ROLES.find((r) => r.isAdmin) as BuiltinRole;
    expect(await ruleCode(accounts.restoreBuiltinRole(admin))).toBe('admin_role_protected');
  });
});
