/**
 * Builds the image, starts the compose stack and checks it end to end: `pnpm docker:check`.
 * It runs under its own project name, port (18480, or `PB_CHECK_PORT`), image tag and env file, so it
 * never reads a person's `.env` and never touches their stack. `--keep` leaves the stack running
 * and prints how to log in. It connects to no printer, real or simulated.
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const PROJECT = 'plastic-barrel-check';
const ROOT = resolve(import.meta.dirname, '../..');
const PORT = Number(process.env.PB_CHECK_PORT ?? 18480);
const BASE = `http://127.0.0.1:${PORT}`;
const KEEP = process.argv.includes('--keep');
const ADMIN = 'whiskers';
const PASSWORD = randomBytes(12).toString('hex');
const WAIT = ['--wait', '--wait-timeout', '300'];

/** A 1x1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);
const PNG_SHA256 = createHash('sha256').update(PNG).digest('hex');
const PNG_PATH = `/api/images/${PNG_SHA256}`;
const INTERNAL_PATH = `/_files/${PNG_SHA256.slice(0, 2)}/${PNG_SHA256.slice(2, 4)}/${PNG_SHA256}`;

/** Well over the 1 MiB nginx takes by default. */
const GCODE = Buffer.alloc(16 * 1024 * 1024, 'G1 X1 Y1\n');

const folder = mkdtempSync(join(tmpdir(), `${PROJECT}-`));
const envFile = join(folder, 'check.env');
let cookie = '';
let stackCanExist = false;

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
  if (!condition) throw new CheckFailed(expected, String(got));
}

/**
 * A shell's own values win over an env file in compose, so what a person exported for their stack
 * stays out of this one.
 */
function cleanEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(COMPOSE_|POSTGRES_|PB_|TELEGRAM_)/.test(name),
    ),
  );
}

function compose(args: string[], extra: string[] = [], env: NodeJS.ProcessEnv = {}) {
  // Named with -f, so that a person's docker-compose.override.yml stays out of the check.
  const base = ['compose', '-p', PROJECT, '-f', 'docker-compose.yml', '--env-file', envFile];
  const result = spawnSync('docker', [...base, ...extra, ...args], {
    cwd: ROOT,
    env: { ...cleanEnv(), ...env },
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    output: `${result.stdout ?? ''}${result.stderr ?? ''}${result.error?.message ?? ''}`,
  };
}

function composeOk(args: string[]): string {
  const { status, output } = compose(args);
  expect(status === 0, `docker compose ${args.join(' ')} to succeed`, output);
  return output;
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

async function pictureThroughNginx(): Promise<Response> {
  const response = await fetch(`${BASE}${PNG_PATH}`, { headers: { cookie } });
  expect(response.status === 200, 'the picture to answer 200', response.status);
  const body = Buffer.from(await response.arrayBuffer());
  expect(body.equals(PNG), `the ${PNG.length} bytes of the picture`, `${body.length} bytes`);
  return response;
}

async function dockerIsThere(): Promise<void> {
  const { status } = compose(['version']);
  if (status !== 0) throw new CheckFailed('Docker with Compose v2 is needed', 'no docker compose');
  stackCanExist = existsSync(join(ROOT, 'docker-compose.yml'));
}

async function writeEnvFile(): Promise<void> {
  const lines = [
    `POSTGRES_PASSWORD=${randomBytes(24).toString('hex')}`,
    `PB_SECRET_KEY=${randomBytes(32).toString('base64')}`,
    `PB_BOOTSTRAP_ADMIN=${ADMIN}`,
    `PB_BOOTSTRAP_PASSWORD=${PASSWORD}`,
    `PB_HTTP_PORT=${PORT}`,
    // A local name: the default is the published image, and this check builds its own.
    'PB_IMAGE=plastic-barrel',
    'PB_IMAGE_TAG=check',
  ];
  writeFileSync(envFile, `${lines.join('\n')}\n`, { mode: 0o600 });
}

async function imageIsItsOwn(): Promise<void> {
  const { stdout } = compose(['config', '--images']);
  expect(!stdout.includes('plastic-barrel:local'), 'an image tag no farm runs', stdout);
}

/**
 * Without PB_IMAGE and PB_IMAGE_TAG a farm runs the newest published release. An empty value counts
 * as unset, which is what a fresh copy of `.env.example` holds.
 */
async function imagesArePublishedByDefault(): Promise<void> {
  const { stdout } = compose(['config', '--images'], ['--profile', 'telegram'], {
    PB_IMAGE: '',
    PB_IMAGE_TAG: '',
  });
  const ours = stdout
    .trim()
    .split('\n')
    .filter((image) => image.includes('plastic-barrel'))
    .sort()
    .join(' ');
  const expected = [
    'ghcr.io/obramko/plastic-barrel-nginx:latest',
    'ghcr.io/obramko/plastic-barrel:latest',
    'ghcr.io/obramko/plastic-barrel:latest',
  ]
    .sort()
    .join(' ');
  expect(ours === expected, expected, stdout);
}

/** The bot and the tunnel are optional: each runs only when its profile is on. */
async function optionalServicesWaitForAProfile(): Promise<void> {
  const services = (extra: string[] = []) =>
    compose(['config', '--services'], extra).stdout.trim().split('\n').sort().join(' ');
  expect(services() === 'app db nginx', 'app, db and nginx without a profile', services());
  const all = services([
    '--profile',
    'telegram',
    '--profile',
    'google-chat',
    '--profile',
    'cloudflared',
  ]);
  expect(
    all === 'app cloudflared db google-chat nginx telegram',
    'the bots and the tunnel with their profiles',
    all,
  );
}

/**
 * A farm that pulls built images names their repository; the tag stays PB_IMAGE_TAG. nginx has an
 * image of its own next to it, with `-nginx` added to the name.
 */
async function imageCanComeFromARegistry(): Promise<void> {
  const { stdout } = compose(['config', '--images'], ['--profile', 'telegram'], {
    PB_IMAGE: 'registry.example.cat/cat-farm/plastic-barrel',
  });
  const ours = stdout
    .trim()
    .split('\n')
    .filter((image) => image.includes('plastic-barrel'))
    .sort()
    .join(' ');
  const expected = [
    'registry.example.cat/cat-farm/plastic-barrel-nginx:check',
    'registry.example.cat/cat-farm/plastic-barrel:check',
    'registry.example.cat/cat-farm/plastic-barrel:check',
  ]
    .sort()
    .join(' ');
  expect(ours === expected, expected, stdout);
}

/**
 * A stack that a tool deploys from its own copy of the repository, such as Portainer, cannot mount
 * a file of that copy: the host has no such path. So no service mounts a file from the host.
 */
async function noServiceMountsAHostFile(): Promise<void> {
  const { stdout } = compose(
    ['config', '--format', 'json'],
    ['--profile', 'telegram', '--profile', 'cloudflared'],
  );
  const { services } = JSON.parse(stdout) as {
    services: Record<string, { volumes?: Array<{ type: string; source?: string }> }>;
  };
  const binds = Object.entries(services).flatMap(([name, { volumes }]) =>
    (volumes ?? []).filter((v) => v.type === 'bind').map((v) => `${name}: ${v.source}`),
  );
  expect(binds.length === 0, 'no bind mounts', binds.join(', '));
}

async function logsHaveALimit(): Promise<void> {
  const { stdout } = compose(
    ['config', '--format', 'json'],
    ['--profile', 'telegram', '--profile', 'cloudflared'],
  );
  const { services } = JSON.parse(stdout) as {
    services: Record<string, { logging?: { options?: Record<string, string> } }>;
  };
  for (const [name, { logging }] of Object.entries(services)) {
    const limit = logging?.options?.['max-size'];
    expect(limit !== undefined, `a log size limit on ${name}`, JSON.stringify(logging));
  }
}

/**
 * Each chat bot has a healthcheck, so `up --wait` and Portainer see a bot that restarts in a loop
 * or hangs.
 */
async function botsHaveAHealthcheck(): Promise<void> {
  const { stdout } = compose(
    ['config', '--format', 'json'],
    ['--profile', 'telegram', '--profile', 'google-chat'],
  );
  const { services } = JSON.parse(stdout) as {
    services: Record<string, { healthcheck?: { test?: string[] } }>;
  };
  for (const name of ['telegram', 'google-chat']) {
    const test = services[name]?.healthcheck?.test ?? [];
    expect(test.includes(name), `a healthcheck of ${name}`, JSON.stringify(test));
  }
}

/**
 * The app's healthcheck starts a fresh node every 10 s. `fetch` loads undici first, which took 4.4 to
 * 5.6 s of its 5 s under QEMU on arm64, and the app turned unhealthy while it answered in 100 ms;
 * `node:http` took 1.8 to 2.4 s there.
 */
async function appHealthcheckIsLight(): Promise<void> {
  const { stdout } = compose(['config', '--format', 'json']);
  const { services } = JSON.parse(stdout) as {
    services: Record<string, { healthcheck?: { test?: string[]; timeout?: string } }>;
  };
  const test = (services.app?.healthcheck?.test ?? []).join(' ');
  expect(
    test.includes('node:http') && !test.includes('fetch('),
    'the app healthcheck to ask with node:http, not fetch',
    test,
  );
}

async function stackStarts(): Promise<void> {
  composeOk(['up', '-d', '--build', ...WAIT]);
}

async function healthAnswers(): Promise<void> {
  const response = await fetch(`${BASE}/api/health`);
  const body = await response.text();
  expect(response.status === 200, 'health to answer 200', response.status);
  expect(body === '{"ok":true}', '{"ok":true}', body);
}

async function webAppIsServed(): Promise<void> {
  const response = await fetch(`${BASE}/`);
  const type = response.headers.get('content-type') ?? '';
  expect(response.status === 200, '/ to answer 200', response.status);
  expect(type.startsWith('text/html'), 'an HTML page', type);
}

/** Nothing behind nginx compresses, so nginx gzips the web app's text files for the browser. */
async function nginxCompressesTheWebApp(): Promise<void> {
  const gzipped = async (path: string): Promise<string> => {
    const response = await fetch(`${BASE}${path}`, { headers: { 'accept-encoding': 'gzip' } });
    const body = await response.text();
    const encoding = response.headers.get('content-encoding');
    const vary = response.headers.get('vary') ?? '';
    expect(response.status === 200, `${path} to answer 200`, response.status);
    expect(encoding === 'gzip', `${path} gzipped`, encoding);
    expect(/accept-encoding/i.test(vary), `${path} with Vary: Accept-Encoding`, vary);
    return body;
  };
  const page = await gzipped('/');
  const script = /<script[^>]+src="([^"]+\.js)"/.exec(page)?.[1];
  expect(script !== undefined, 'a script in the page', page.slice(0, 300));
  await gzipped(script as string);
  const style = /<link[^>]+rel="stylesheet"[^>]+href="([^"]+\.css)"/.exec(page)?.[1];
  expect(style !== undefined, 'a stylesheet in the page', page.slice(0, 300));
  await gzipped(style as string);
}

let modelId = '';

async function modelIsCreated(): Promise<void> {
  const response = await fetch(`${BASE}/api/printer-models`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      vendor: 'Whisker Works',
      name: 'Laser Mouse One',
      bed: {
        polygon: [
          [0, 0],
          [220, 0],
          [220, 220],
          [0, 220],
        ],
        maxHeight: 250,
      },
    }),
  });
  const body = await response.text();
  expect(response.status === 201, 'the model to answer 201', `${response.status} ${body}`);
  modelId = (JSON.parse(body) as { id: string }).id;
}

async function pictureIsStored(): Promise<void> {
  const response = await fetch(`${BASE}/api/printer-models/${modelId}/image`, {
    method: 'PUT',
    headers: { cookie, 'content-type': 'image/png' },
    body: PNG,
  });
  const body = await response.text();
  expect(response.status === 200, 'the picture to answer 200', `${response.status} ${body}`);
}

async function nginxKeepsTheHeaders(): Promise<void> {
  const response = await pictureThroughNginx();
  const type = response.headers.get('content-type');
  const sniff = response.headers.get('x-content-type-options');
  expect(type === 'image/png', 'Content-Type: image/png', type);
  expect(sniff === 'nosniff', 'X-Content-Type-Options: nosniff', sniff);
}

async function nginxSendsTheBytes(): Promise<void> {
  const script = `
    const response = await fetch('http://127.0.0.1:8080${PNG_PATH}', {
      headers: { cookie: process.env.PB_CHECK_COOKIE },
    });
    const body = await response.arrayBuffer();
    console.log(JSON.stringify({
      accel: response.headers.get('x-accel-redirect'),
      length: body.byteLength,
    }));`;
  const { status, output } = compose([
    'exec',
    '-T',
    '-e',
    `PB_CHECK_COOKIE=${cookie}`,
    'app',
    'node',
    '--input-type=module',
    '-e',
    script,
  ]);
  expect(status === 0, 'the request from inside app to run', output);
  const { accel, length } = JSON.parse(output) as { accel: string | null; length: number };
  expect(accel === INTERNAL_PATH, `X-Accel-Redirect: ${INTERNAL_PATH}`, accel);
  expect(length === 0, 'an empty body from the server', `${length} bytes`);
}

async function internalLocationIsClosed(): Promise<void> {
  const response = await fetch(`${BASE}${INTERNAL_PATH}`, { headers: { cookie } });
  expect(response.status === 404, `${INTERNAL_PATH} to answer 404`, response.status);
}

async function largeUploadPasses(): Promise<void> {
  const response = await fetch(`${BASE}/api/uploads?name=laser-mouse.gcode`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'text/x-gcode' },
    body: GCODE,
  });
  const body = await response.text();
  expect(response.status === 201, 'the 16 MiB gcode to answer 201', `${response.status} ${body}`);
}

function eventStreamUpgrades(): Promise<void> {
  return new Promise((done, failed) => {
    const upgrade = request(`${BASE}/api/events`, {
      headers: {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-key': randomBytes(16).toString('base64'),
        'sec-websocket-version': '13',
        cookie,
        origin: BASE,
      },
    });
    upgrade.on('upgrade', (response, socket) => {
      socket.destroy();
      if (response.statusCode === 101) done();
      else failed(new CheckFailed('status 101', String(response.statusCode)));
    });
    upgrade.on('response', (response) => {
      response.resume();
      failed(new CheckFailed('status 101', String(response.statusCode)));
    });
    upgrade.on('error', failed);
    upgrade.end();
  });
}

/**
 * `fetch` still holds connections that nginx closed, and each one fails once when it is reused.
 * `compose` blocks the event loop, so `fetch` learns of a close only after it. A compose step that
 * runs longer than nginx's 65 s keep-alive, as on arm64 under emulation, leaves such connections.
 */
async function dropDeadConnections(): Promise<void> {
  for (let tries = 0; tries < 5; tries += 1) {
    const healthy = await fetch(`${BASE}/api/health`).then(
      (response) => response.ok,
      () => false,
    );
    if (healthy) return;
  }
}

async function dataSurvivesARestart(): Promise<void> {
  composeOk(['down']);
  composeOk(['up', '-d', ...WAIT]);
  await dropDeadConnections();
  await logIn();
  await pictureThroughNginx();
}

/**
 * The backup command of the image: an archive of the running farm, restored into a second, empty
 * database and files folder of the same stack, then read back with the account and the picture.
 */
async function backupRestores(): Promise<void> {
  const query = (sqlText: string) =>
    `node --input-type=module -e "import pg from 'pg'; const c = new pg.Client(process.env.DATABASE_URL); await c.connect(); const r = await c.query('${sqlText}'); console.log(JSON.stringify(r.rows)); await c.end();"`;
  const blob = `/tmp/restored-files/blobs/${PNG_SHA256.slice(0, 2)}/${PNG_SHA256.slice(2, 4)}/${PNG_SHA256}`;
  const script = [
    'set -e',
    'node packages/api/src/backup.ts backup /tmp/farm.tar',
    // pg comes with the db package, so a script that imports it runs from that folder.
    `(cd packages/db && ${query('create database restored')})`,
    'export DATABASE_URL="$(dirname "$DATABASE_URL")/restored" PB_FILES_DIR=/tmp/restored-files',
    'node packages/api/src/backup.ts restore - < /tmp/farm.tar',
    `(cd packages/db && ${query('select username from users')})`,
    `test -f ${blob} && echo picture restored`,
  ].join('\n');
  const { status, output } = compose(['run', '--rm', '-T', '--no-deps', 'app', 'sh', '-c', script]);
  expect(status === 0, 'backup and restore to run', output);
  expect(output.includes(`[{"username":"${ADMIN}"}]`), `the account ${ADMIN} restored`, output);
  expect(output.includes('picture restored'), 'the picture restored', output);
}

/**
 * After a reboot or an upgrade `app` can come back at another address while nginx keeps running.
 * A one-off container takes the old address here.
 */
async function nginxFollowsTheApp(): Promise<void> {
  const name = `${PROJECT}-address-taken`;
  composeOk(['stop', 'app']);
  const taken = compose(
    ['run', '-d', '--name', name, '--no-deps', 'telegram', 'sleep', '300'],
    ['--profile', 'telegram'],
  );
  expect(taken.status === 0, 'a container to take the address of app', taken.output);
  try {
    composeOk(['up', '-d', '--no-deps', ...WAIT, 'app']);
    await dropDeadConnections();
    await healthAnswers();
  } finally {
    spawnSync('docker', ['rm', '-f', name]);
  }
}

/** The module is a file that no import names, so a build that leaves it out fails only here. */
async function bedsCanBeFilled(): Promise<void> {
  const load = `const { readFile } = await import('node:fs/promises');
    const file = new URL(import.meta.resolve('@plastic-barrel/nest/sparrow.wasm'));
    const module = await WebAssembly.compile(await readFile(file));
    console.log(WebAssembly.Module.exports(module).length > 0);`;
  const args = ['exec', '-T', '-w', '/app/packages/api', 'app', 'node', '--input-type=module'];
  const answer = composeOk([...args, '-e', load]).trim();
  expect(answer === 'true', 'the module that fills beds loads', answer);
}

async function sameImageRunsTheBot(): Promise<void> {
  const { status, output } = compose(
    ['run', '--rm', '--no-deps', 'telegram'],
    ['--profile', 'telegram'],
  );
  expect(status === 1, 'the bot to exit with code 1', `${status}: ${output}`);
  expect(output.includes('TELEGRAM_BOT_TOKEN is not set'), 'the missing token named', output);
}

/** The image runs the bots' healthcheck, which fails while nothing has beaten yet. */
async function botHealthcheckRuns(): Promise<void> {
  const { status, output } = compose(
    [
      'run',
      '--rm',
      '--no-deps',
      'telegram',
      'node',
      'packages/channel-kit/src/health-check.ts',
      'telegram',
    ],
    ['--profile', 'telegram'],
  );
  expect(status === 1, 'the healthcheck to exit with code 1', `${status}: ${output}`);
  expect(output.includes('no heartbeat yet'), 'the missing heartbeat named', output);
}

/** The Google Chat bot runs from the same image and names the token it lacks. */
async function sameImageRunsTheGoogleChatBot(): Promise<void> {
  const { status, output } = compose(
    ['run', '--rm', '--no-deps', 'google-chat'],
    ['--profile', 'google-chat'],
  );
  expect(status === 1, 'the Google Chat bot to exit with code 1', `${status}: ${output}`);
  expect(output.includes('PB_API_TOKEN is not set'), 'the missing token named', output);
}

/** nginx starts without the Google Chat bot and answers 502 on its path while the profile is off. */
async function googleChatPathWaitsForTheBot(): Promise<void> {
  const response = await fetch(`${BASE}/ext/google-chat/events`, { method: 'POST', body: '{}' });
  expect(response.status === 502, '/ext/google-chat/events to answer 502', response.status);
}

const steps: Array<[string, () => Promise<void>]> = [
  ['docker compose is there', dockerIsThere],
  ['env file written', writeEnvFile],
  ["the image tag is not a farm's", imageIsItsOwn],
  ['images are the published ones by default', imagesArePublishedByDefault],
  ['optional services wait for a profile', optionalServicesWaitForAProfile],
  ['the image can come from a registry', imageCanComeFromARegistry],
  ['no service mounts a file from the host', noServiceMountsAHostFile],
  ['every service limits its logs', logsHaveALimit],
  ['the bots have a healthcheck', botsHaveAHealthcheck],
  ['the app healthcheck is light', appHealthcheckIsLight],
  ['stack builds and starts', stackStarts],
  ['health answers through nginx', healthAnswers],
  ['web app is served', webAppIsServed],
  ['nginx compresses the web app', nginxCompressesTheWebApp],
  ['login gives a session', logIn],
  ['printer model created', modelIsCreated],
  ['picture stored', pictureIsStored],
  ['picture comes through nginx with its headers', nginxKeepsTheHeaders],
  ['nginx sends the bytes, not the server', nginxSendsTheBytes],
  ['internal location is closed to browsers', internalLocationIsClosed],
  ['large gcode upload passes through nginx', largeUploadPasses],
  ['event stream upgrades through nginx', eventStreamUpgrades],
  ['account and picture survive a restart', dataSurvivesARestart],
  ['backup restores into an empty farm', backupRestores],
  ['nginx follows app to a new address', nginxFollowsTheApp],
  ['nginx answers 502 for the Google Chat bot that is off', googleChatPathWaitsForTheBot],
  ['the image has the module that fills beds', bedsCanBeFilled],
  ['same image starts the telegram bot', sameImageRunsTheBot],
  ['same image runs the bot healthcheck', botHealthcheckRuns],
  ['same image starts the Google Chat bot', sameImageRunsTheGoogleChatBot],
];

function report(step: string, error: unknown): void {
  console.error(`FAILED ${step}`);
  if (error instanceof CheckFailed) {
    console.error(`expected: ${error.expected}`);
    console.error(`got: ${error.got}`);
  } else {
    console.error(error);
  }
  if (stackCanExist) console.error(compose(['logs', '--tail', '100']).output);
}

function cleanUp(): void {
  if (KEEP) {
    console.log(`left running at ${BASE}, log in as ${ADMIN} with ${PASSWORD}`);
    console.log(`stop it with: docker compose -p ${PROJECT} --env-file ${envFile} down -v`);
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
  for (const [name, run] of steps) {
    current = name;
    await run();
    console.log(`ok ${name}`);
  }
  console.log('docker check passed');
} catch (error) {
  report(current, error);
  process.exitCode = 1;
} finally {
  cleanUp();
}
