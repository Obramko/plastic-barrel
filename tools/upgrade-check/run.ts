/**
 * The upgrade check: `pnpm upgrade:check`. A busy farm on the baseline release upgrades to the
 * candidate built from this tree, keeps its data, takes the backup in its own place, and rolls back to
 * that backup on the older release, with the commands the docs give
 * (docs/user/en/running-the-server/docker-compose.md, "Upgrading" and "Replacing a farm that holds
 * data").
 *
 *   --from <commit or image>  the release to upgrade from; a commit is built here, an image is
 *                             pulled. Default: the baseline commit of `farm.ts`. The farm is SQL for
 *                             the baseline's schema, so this is the baseline or a release with the
 *                             same migrations, such as its published image.
 *   --to <image>              the candidate; default: built from this tree, as `pnpm docker:check`.
 *   --keep                    leave the stack running at the end and print how to reach it.
 *
 * It runs under its own project name, ports (18490 for the server and 18491 for PostgreSQL, or
 * `PB_UPGRADE_CHECK_PORT` and the port after it) and env file, so it never touches a farm. It
 * starts `app` and `db`, not nginx: `pnpm docker:check` covers nginx. Nothing answers at the
 * printers' addresses. It needs Docker and takes minutes; run it under `nice -n 19` on a laptop.
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { createDatabase, type Database } from '@plastic-barrel/db';
import { type Kysely, sql } from 'kysely';
import { BASELINE, busyFarm, PRINTER_NAMES } from './farm.ts';
import { lostRows, tableCounts } from './tables.ts';

const PROJECT = 'plastic-barrel-upgrade';
const ROOT = resolve(import.meta.dirname, '../..');
const PORT = Number(process.env.PB_UPGRADE_CHECK_PORT ?? 18490);
const DB_PORT = PORT + 1;
const BASE = `http://127.0.0.1:${PORT}`;
const IMAGE = 'plastic-barrel-upgrade';
const WAIT = ['--wait', '--wait-timeout', '300'];
const ADMIN = 'marmalade';
const PASSWORD = randomBytes(12).toString('hex');
const DB_PASSWORD = randomBytes(24).toString('hex');
const SECRET_KEY = randomBytes(32).toString('base64');
/** The container of the baseline started against the upgraded database, removed whatever happens. */
const REFUSED = `${PROJECT}-refused`;

const { values: args } = parseArgs({
  options: {
    from: { type: 'string', default: BASELINE },
    to: { type: 'string' },
    keep: { type: 'boolean', default: false },
  },
});
const FROM = args.from as string;
const isImage = (value: string) => value.includes(':') || value.includes('/');

const folder = mkdtempSync(join(tmpdir(), `${PROJECT}-`));
const envFile = join(folder, 'upgrade.env');
const fromCompose = join(folder, 'from-compose.yml');
const toCompose = join(ROOT, 'docker-compose.yml');
const ports = join(folder, 'ports.yml');
const archive = join(folder, 'before-upgrade.tar');
const farm = busyFarm();
let cookie = '';
let stackCanExist = false;
let composeFile = fromCompose;
let beforeUpgrade: Record<string, number> = {};
/** How many migrations the baseline had, and how many the candidate added. */
let baselineMigrations = 0;
let newMigrations = 0;

class CheckFailed extends Error {
  readonly expected: string;
  readonly got: string;
  constructor(expected: string, got: string) {
    super('check failed');
    this.expected = expected;
    this.got = got;
  }
}

function expect(condition: boolean, expected: string, got: unknown): void {
  if (!condition)
    throw new CheckFailed(expected, typeof got === 'string' ? got : JSON.stringify(got));
}

/** A shell's own values win over an env file in compose, so a person's exports stay out. */
function cleanEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(COMPOSE_|POSTGRES_|PB_|TELEGRAM_)/.test(name),
    ),
  );
}

function run(command: string, list: string[], options: { input?: Buffer; timeout?: number } = {}) {
  const result = spawnSync(command, list, {
    cwd: ROOT,
    env: cleanEnv(),
    input: options.input,
    timeout: options.timeout,
    maxBuffer: 1024 * 1024 * 1024,
  });
  const text = (bytes: Buffer | null) => bytes?.toString('utf8') ?? '';
  return {
    status: result.status,
    stdout: result.stdout ?? Buffer.alloc(0),
    output: `${text(result.stdout)}${text(result.stderr)}${result.error?.message ?? ''}`,
  };
}

function compose(list: string[], options: { input?: Buffer; timeout?: number } = {}) {
  const base = ['compose', '-p', PROJECT, '-f', composeFile, '-f', ports, '--env-file', envFile];
  return run('docker', [...base, ...list], options);
}

function composeOk(list: string[], options: { input?: Buffer } = {}): Buffer {
  const { status, stdout, output } = compose(list, options);
  expect(status === 0, `docker compose ${list.join(' ')} to succeed`, output.slice(-4000));
  return stdout;
}

function writeEnv(tag: 'from' | 'candidate'): void {
  const lines = [
    `POSTGRES_PASSWORD=${DB_PASSWORD}`,
    `PB_SECRET_KEY=${SECRET_KEY}`,
    `PB_BOOTSTRAP_ADMIN=${ADMIN}`,
    `PB_BOOTSTRAP_PASSWORD=${PASSWORD}`,
    `PB_IMAGE=${IMAGE}`,
    `PB_IMAGE_TAG=${tag}`,
  ];
  writeFileSync(envFile, `${lines.join('\n')}\n`, { mode: 0o600 });
}

async function withDatabase<T>(use: (db: Kysely<Database>) => Promise<T>): Promise<T> {
  const db = createDatabase(
    `postgres://plastic_barrel:${DB_PASSWORD}@127.0.0.1:${DB_PORT}/plastic_barrel`,
    1,
  );
  try {
    return await use(db);
  } finally {
    await db.destroy();
  }
}

async function api(path: string): Promise<Response> {
  return fetch(`${BASE}${path}`, { headers: { cookie } });
}

async function json<T>(path: string): Promise<T> {
  const response = await api(path);
  const body = await response.text();
  expect(response.status === 200, `GET ${path} to answer 200`, `${response.status} ${body}`);
  return JSON.parse(body) as T;
}

async function logIn(): Promise<void> {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: ADMIN, password: PASSWORD }),
  });
  expect(response.status === 200, 'login to answer 200', response.status);
  const session = response.headers.getSetCookie().find((line) => line.startsWith('pb_session='));
  expect(session !== undefined, 'a pb_session cookie', response.headers.getSetCookie());
  cookie = (session as string).split(';')[0] as string;
}

/** The printers the server lists, by name. */
async function printersAnswer(): Promise<void> {
  const printers = await json<Array<{ name: string }>>('/api/printers');
  const names = printers.map((p) => p.name).sort();
  const expected = [...PRINTER_NAMES].sort();
  expect(names.join() === expected.join(), expected.join(', '), names.join(', '));
}

/** A version's marked copy, as a printer would get it, has the bytes the baseline stored. */
async function markedCopiesAnswer(): Promise<void> {
  for (const version of [farm.versions[0], farm.versions[17], farm.versions[39]]) {
    if (version === undefined) continue;
    const response = await api(`/api/plate-versions/${version.id}/files/marked`);
    const body = Buffer.from(await response.arrayBuffer());
    expect(
      response.status === 200,
      `the marked copy of ${version.plateName} to answer 200`,
      response.status,
    );
    const hash = createHash('sha256').update(body).digest('hex');
    expect(
      hash === version.marked.sha256,
      `${version.marked.sha256} (${version.marked.size} bytes)`,
      `${hash} (${body.length} bytes)`,
    );
  }
}

async function orderAnswers(): Promise<void> {
  const { known } = farm;
  const order = await json<{ name: string; target: { kits?: number } }>(
    `/api/orders/${known.order.id}`,
  );
  expect(
    order.name === known.order.name && order.target.kits === known.order.quantity,
    `${known.order.name}, ${known.order.quantity} kits`,
    `${order.name}, ${order.target.kits} kits`,
  );
}

async function dockerIsThere(): Promise<void> {
  const { status } = run('docker', ['compose', 'version']);
  if (status !== 0) throw new CheckFailed('Docker with Compose v2 is needed', 'no docker compose');
}

async function baselineImage(): Promise<void> {
  if (isImage(FROM)) {
    const pulled =
      run('docker', ['image', 'inspect', FROM]).status === 0 ||
      run('docker', ['pull', FROM]).status === 0;
    expect(pulled, `the image ${FROM}`, 'no such image');
    expect(run('docker', ['tag', FROM, `${IMAGE}:from`]).status === 0, 'the image tagged', FROM);
    writeFileSync(fromCompose, readFileSync(toCompose));
    return;
  }
  const commit = run('git', ['rev-parse', '--short', `${FROM}^{commit}`]);
  expect(commit.status === 0, `the commit ${FROM}`, commit.output);
  const sha = commit.stdout.toString().trim();
  const compose = run('git', ['show', `${sha}:docker-compose.yml`]);
  expect(compose.status === 0, `docker-compose.yml at ${sha}`, compose.output);
  writeFileSync(fromCompose, compose.stdout);
  // The tree of the commit as the build context, so this tree's changes stay out.
  const built = run('sh', [
    '-c',
    `git archive --format=tar ${sha} | docker build -q --build-arg PB_COMMIT=${sha} -t ${IMAGE}:from -`,
  ]);
  expect(built.status === 0, `the image of ${sha} to build`, built.output.slice(-4000));
}

async function candidateImage(): Promise<void> {
  if (args.to !== undefined) {
    const there =
      run('docker', ['image', 'inspect', args.to]).status === 0 ||
      run('docker', ['pull', args.to]).status === 0;
    expect(there, `the image ${args.to}`, 'no such image');
    expect(
      run('docker', ['tag', args.to, `${IMAGE}:candidate`]).status === 0,
      'the image tagged',
      args.to,
    );
    return;
  }
  const commit = run('git', ['rev-parse', '--short', 'HEAD']).stdout.toString().trim();
  const built = run('docker', [
    'build',
    '-q',
    '--build-arg',
    `PB_COMMIT=${commit}`,
    '-t',
    `${IMAGE}:candidate`,
    '.',
  ]);
  expect(built.status === 0, 'the candidate to build from this tree', built.output.slice(-4000));
}

async function stackFiles(): Promise<void> {
  writeEnv('from');
  writeFileSync(
    ports,
    [
      'services:',
      '  app:',
      `    ports: ["127.0.0.1:${PORT}:8080"]`,
      '  db:',
      `    ports: ["127.0.0.1:${DB_PORT}:5432"]`,
      '',
    ].join('\n'),
  );
  stackCanExist = true;
}

async function baselineStarts(): Promise<void> {
  // The other starts never pull, so that a missing image of this check is an error; PostgreSQL's
  // comes from the registry, and a fresh machine does not have it.
  composeOk(['pull', '--policy', 'missing', 'db']);
  composeOk(['up', '-d', '--pull', 'never', ...WAIT, 'app']);
}

/** With the server stopped, as a farm the server never saw being filled. */
async function farmIsFilled(): Promise<void> {
  composeOk(['stop', 'app']);
  await withDatabase(async (db) => {
    const before = await tableCounts(db);
    await db.transaction().execute((trx) => sql.raw(farm.sql).execute(trx));
    const after = await tableCounts(db);
    for (const [table, added] of Object.entries(farm.added)) {
      const got = (after[table] ?? 0) - (before[table] ?? 0);
      expect(got === added, `${added} rows added to ${table}`, got);
    }
  });
  composeOk(['up', '-d', '--pull', 'never', ...WAIT, 'app']);
}

async function baselineReadsTheFarm(): Promise<void> {
  await logIn();
  await printersAnswer();
  await markedCopiesAnswer();
  await orderAnswers();
}

/** As the docs say: the backup command, with the server running. */
async function backupIsTaken(): Promise<void> {
  beforeUpgrade = await withDatabase(tableCounts);
  baselineMigrations = (await withDatabase(migrationNames)).length;
  const tar = composeOk([
    'run',
    '--rm',
    '-T',
    'app',
    'node',
    'packages/api/src/backup.ts',
    'backup',
    '-',
  ]);
  expect(tar.length > 1024 * 1024, 'an archive of the farm', `${tar.length} bytes`);
  writeFileSync(archive, tar);
}

/** As the docs say: the new release's compose file, the new tag in `.env`, then `up -d --wait`. */
async function upgradeRuns(): Promise<void> {
  composeFile = toCompose;
  writeEnv('candidate');
  composeOk(['up', '-d', '--pull', 'never', ...WAIT, 'app']);
}

async function migrationNames(db: Kysely<Database>): Promise<string[]> {
  const { rows } = await sql<{ name: string }>`
    select name from kysely_migration order by name`.execute(db);
  return rows.map((row) => row.name);
}

async function migrationsRan(): Promise<void> {
  const listed = run('docker', [
    'run',
    '--rm',
    '--entrypoint',
    'ls',
    `${IMAGE}:candidate`,
    'packages/db/src/migrations',
  ]);
  const expected = listed.stdout
    .toString()
    .split('\n')
    .filter((name) => /^\d{4}-.*\.ts$/.test(name) && !name.endsWith('.test.ts'))
    .map((name) => name.replace(/\.ts$/, ''))
    .sort();
  const ran = await withDatabase(migrationNames);
  expect(expected.length > 0, 'the migrations of the candidate', listed.output);
  expect(
    ran.join() === expected.join(),
    `${expected.length} migrations, last ${expected.at(-1)}`,
    `${ran.length}, last ${ran.at(-1)}`,
  );
  newMigrations = ran.length - baselineMigrations;
}

async function noRowsAreLost(): Promise<void> {
  const after = await withDatabase(tableCounts);
  const lost = lostRows(beforeUpgrade, after);
  expect(lost.length === 0, 'no table to lose rows', lost.join('; '));
}

async function knownRowsCameThrough(): Promise<void> {
  const { known } = farm;
  await withDatabase(async (db) => {
    for (const queue of farm.queues) {
      const { rows } = await sql<{ conditions: unknown }>`
        select conditions from queues where id = ${queue.id}`.execute(db);
      const got = rows[0]?.conditions;
      expect(
        isDeepStrictEqual(got, queue.conditions),
        `${queue.name}: ${JSON.stringify(queue.conditions)}`,
        got,
      );
    }
    const printer = await sql<{ tags: string[]; runs: string }>`
      select tags, (select count(*) from print_runs where printer_id = printers.id) as runs
      from printers where id = ${known.printer.id}`.execute(db);
    const p = printer.rows[0];
    expect(
      p?.tags.join() === known.printer.tags.join() && Number(p?.runs) === known.printer.runs,
      `${known.printer.name}: ${known.printer.tags.join()}, ${known.printer.runs} runs`,
      p,
    );
    const run = await sql<{ printer_name: string; outcome: string; printed_s: number }>`
      select printer_name, outcome, printed_s from print_runs where id = ${known.run.id}`.execute(
      db,
    );
    const r = run.rows[0];
    expect(
      r?.printer_name === known.run.printer &&
        r.outcome === known.run.outcome &&
        r.printed_s === known.run.printedS,
      JSON.stringify(known.run),
      r,
    );
  });
}

async function candidateAnswers(): Promise<void> {
  await logIn();
  await printersAnswer();
  await markedCopiesAnswer();
  await orderAnswers();
  const weekend = farm.queues.find((queue) => queue.name === 'Weekend batch');
  const locations = await json<Array<{ id: string; name: string }>>('/api/locations');
  const annex = locations.find((location) => location.name === 'Cattery annex');
  expect(
    annex !== undefined,
    'the location Cattery annex',
    locations.map((l) => l.name),
  );
  const queues = await json<Array<{ id: string; conditions: unknown }>>(
    `/api/locations/${annex?.id}/queues`,
  );
  const got = queues.find((queue) => queue.id === weekend?.id);
  expect(
    isDeepStrictEqual(got?.conditions, weekend?.conditions),
    JSON.stringify(weekend?.conditions),
    got,
  );
}

/**
 * As the docs say, "Replacing a farm that holds data": the candidate puts the older archive in the
 * place of the upgraded farm. It refuses first, then keeps a copy, and its next start migrates again.
 */
async function replacementRuns(): Promise<void> {
  composeOk(['stop', 'app']);
  const tar = readFileSync(archive);
  const restore = ['node', 'packages/api/src/backup.ts', 'restore'];
  const refused = compose(['run', '--rm', '-T', 'app', ...restore, '-'], { input: tar });
  expect(
    refused.status === 1 &&
      refused.output.includes('This farm holds data, and nothing has changed'),
    'the farm not to be replaced unasked',
    `${refused.status}: ${refused.output.slice(-2000)}`,
  );
  const lostCopy = compose(
    ['run', '--rm', '-T', 'app', ...restore, '--replace', '--copy-to', '/tmp/copy.tar', '-'],
    { input: tar },
  );
  expect(
    lostCopy.status === 1 && lostCopy.output.includes('is inside the container'),
    'a copy inside the container to be refused',
    `${lostCopy.status}: ${lostCopy.output.slice(-2000)}`,
  );
  // The image's user writes there, whatever the uid of the person who runs this check.
  const copies = join(folder, 'copies');
  mkdirSync(copies);
  chmodSync(copies, 0o777);
  composeOk(
    [
      ...['run', '--rm', '-T', '-v', `${copies}:/backup`, 'app', ...restore],
      ...['--replace', '--copy-to', '/backup/replaced-farm.tar', '-'],
    ],
    { input: tar },
  );
  expect(existsSync(join(copies, 'replaced-farm.tar')), 'a copy of the replaced farm', 'none');
  composeOk(['up', '-d', '--pull', 'never', ...WAIT, 'app']);
}

async function replacedFarmAnswers(): Promise<void> {
  await migrationsRan();
  await noRowsAreLost();
  await candidateAnswers();
  const printers =
    await json<Array<{ name: string; needsCheck: { reason: string } | null }>>('/api/printers');
  const unchecked = printers.filter((printer) => printer.needsCheck === null);
  expect(
    unchecked.length === 0,
    'every printer to need a check',
    unchecked.map((printer) => printer.name),
  );
}

/** The docs promise that an older release does not start on a database a newer one migrated. */
async function baselineRefusesTheUpgrade(): Promise<void> {
  composeOk(['stop', 'app']);
  composeFile = fromCompose;
  writeEnv('from');
  if (newMigrations === 0) {
    console.log('  skipped: the candidate has no migration the baseline lacks');
    return;
  }
  const started = compose(['run', '--rm', '--no-deps', '--name', REFUSED, 'app'], {
    timeout: 120_000,
  });
  run('docker', ['rm', '-f', REFUSED]);
  expect(
    started.status !== null && started.status !== 0,
    'the baseline to exit with an error',
    `${started.status}: ${started.output.slice(-2000)}`,
  );
  expect(
    !started.output.includes('Another server is running'),
    'the migrations, not the server lock, to stop it',
    started.output.slice(-2000),
  );
  expect(
    /previously executed migration \S+ is missing/.test(started.output),
    'a migration of the candidate named as missing',
    started.output.slice(-2000),
  );
}

/** As the docs say: drop the upgraded farm, restore the backup with the old release, start it. */
async function rollbackRuns(): Promise<void> {
  composeOk(['down', '-v']);
  composeOk(['up', '-d', '--pull', 'never', ...WAIT, 'db']);
  const tar = readFileSync(archive);
  composeOk(['run', '--rm', '-T', 'app', 'node', 'packages/api/src/backup.ts', 'restore', '-'], {
    input: tar,
  });
  composeOk(['up', '-d', '--pull', 'never', ...WAIT, 'app']);
}

async function rolledBackFarmAnswers(): Promise<void> {
  const restored = await withDatabase(tableCounts);
  const lost = lostRows(beforeUpgrade, restored, {});
  expect(lost.length === 0, 'the farm as it was before the upgrade', lost.join('; '));
  for (const table of ['print_runs', 'orders', 'plate_versions', 'stored_file_bytes']) {
    expect(
      restored[table] === beforeUpgrade[table],
      `${beforeUpgrade[table]} rows in ${table}`,
      restored[table],
    );
  }
  await logIn();
  await printersAnswer();
  await markedCopiesAnswer();
  await orderAnswers();
}

const steps: Array<[string, () => Promise<void>]> = [
  ['docker compose is there', dockerIsThere],
  [`the baseline image (${FROM})`, baselineImage],
  [`the candidate image (${args.to ?? 'this tree'})`, candidateImage],
  ['env and compose files written', stackFiles],
  ['the baseline starts', baselineStarts],
  ['a busy farm is filled in', farmIsFilled],
  ['the baseline reads the farm', baselineReadsTheFarm],
  ['a backup is taken', backupIsTaken],
  ['the upgrade runs', upgradeRuns],
  ['every migration of the candidate ran', migrationsRan],
  ['no table lost rows', noRowsAreLost],
  ['known rows came through', knownRowsCameThrough],
  ['the candidate answers with the farm', candidateAnswers],
  ['the archive replaces the upgraded farm', replacementRuns],
  ['the replaced farm answers', replacedFarmAnswers],
  ['the baseline refuses the upgraded database', baselineRefusesTheUpgrade],
  ['the rollback restores the backup', rollbackRuns],
  ['the rolled-back farm answers', rolledBackFarmAnswers],
];

function report(step: string, error: unknown): void {
  console.error(`FAILED ${step}`);
  if (error instanceof CheckFailed) {
    console.error(`expected: ${error.expected}`);
    console.error(`got: ${error.got}`);
  } else {
    console.error(error);
  }
  if (stackCanExist) console.error(compose(['logs', '--tail', '100', 'app']).output);
}

function cleanUp(): void {
  if (args.keep) {
    console.log(`left running at ${BASE}, log in as ${ADMIN} with ${PASSWORD}`);
    console.log(
      `stop it with: docker compose -p ${PROJECT} -f ${composeFile} -f ${ports} --env-file ${envFile} down -v`,
    );
    return;
  }
  if (stackCanExist) {
    const { status, output } = compose(['down', '-v', '--remove-orphans']);
    if (status !== 0) {
      console.error(`cleanup failed: ${output}`);
      process.exitCode = 1;
    }
  }
  rmSync(folder, { recursive: true, force: true });
}

let current = '';
try {
  for (const [name, step] of steps) {
    current = name;
    const started = Date.now();
    await step();
    console.log(`ok ${name} (${Math.round((Date.now() - started) / 1000)} s)`);
  }
  console.log('upgrade check passed');
} catch (error) {
  report(current, error);
  process.exitCode = 1;
} finally {
  cleanUp();
}
