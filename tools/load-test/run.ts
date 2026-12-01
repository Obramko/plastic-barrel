/**
 * A load test of the whole farm manager (public release plan, piece P7): `pnpm load:test`.
 *
 * It runs the real server against a fleet of simulated printers (`planFleet`, 60 by default) with
 * the scheduler on, and the Google Chat bot against a fake Google Chat with one group space and one
 * person's direct chat linked. The server, the bot and their PostgreSQL run capped to a small
 * server's size: PostgreSQL in its own container with `--cpus` and `--memory`, the server and the bot
 * each in a systemd scope with `CPUQuota` and `MemoryMax`. The simulators and this script run
 * outside the cap, at the lowest priority (start it with `nice -n 19`).
 *
 * The farm's time zone is picked so the run starts at 14:00 farm time; people are at the cat room
 * from 08:00 to 18:00. By day a person goes when the farm calls a visit: they clear every plate that
 * waits and put a new spool in each printer paused for one. `--dark-at-min` takes the whole fleet off
 * the network for `--dark-for-min` minutes. `--phone-at-min` opens the farm page in a headless
 * phone browser (needs the built web app, `pnpm build:web`, and the Playwright image);
 * `--phone-profile` also records a CPU profile of the tap that opens a printer page (build the web
 * app with `pnpm build:web --sourcemap` to read it by source file).
 *
 * Every minute it records the server's event loop delay and memory (its health view), the CPU and
 * memory of the control groups, the event stream's traffic and the chat messages. At the end it puts
 * them against the plan's limits, lists the database time per query kind (`pg_stat_statements`), and
 * writes everything to `.local-data/load-test/<start time>/`. It stops by itself after `--minutes`
 * and removes its database, its files and its containers, also on Ctrl+C.
 *
 * `--preset sixty-printers` takes the settings of `presets/sixty-printers.json` (the fleet, its mix,
 * the length, the dark minutes, the phone minutes and the caps); an option on the command line changes
 * one of them for this run. `--save <file>` also writes the numbers (`result.json`) there, to compare
 * a later run against: the release plan's piece P7 saved its run next to its report.
 */
import { execFileSync, spawn } from 'node:child_process';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { parseArgs } from 'node:util';
import { systemClock } from '@plastic-barrel/core';
import {
  ColourRepository,
  createDatabase,
  DatabaseBackend,
  DiskBackend,
  FileStore,
  GCODE_KIND,
  migrateToLatest,
  PartRepository,
  PlateFileRepository,
  PlateRepository,
  QueueRepository,
} from '@plastic-barrel/db';
import { seedDevelopment } from '@plastic-barrel/db/testing';
import { type Fleet, planFleet, startFleet } from '@plastic-barrel/moonraker-sim';
import { sql } from 'kysely';
import WsSocket from 'ws';
import { FakeChat } from '../../packages/ext-google-chat/src/fake-chat.ts';
import { measurePhone, type PhoneResult } from './phone.ts';
import { type Preset, resolveSettings } from './settings.ts';
import { type ChatMessageSeen, type Sample, summarise } from './summary.ts';

const { values: args } = parseArgs({
  options: {
    preset: { type: 'string' },
    save: { type: 'string' },
    minutes: { type: 'string' },
    printers: { type: 'string' },
    seed: { type: 'string' },
    'dark-at-min': { type: 'string' },
    'dark-for-min': { type: 'string' },
    'phone-at-min': { type: 'string', multiple: true },
    'cpu-slowdown': { type: 'string' },
    'trouble-cycle-min': { type: 'string' },
    'phone-search': { type: 'string' },
    'phone-tap': { type: 'string' },
    'phone-profile': { type: 'boolean' },
  },
});

const repositoryRoot = join(import.meta.dirname, '..', '..');
const presetPath =
  args.preset === undefined
    ? null
    : args.preset.endsWith('.json')
      ? args.preset
      : join(import.meta.dirname, 'presets', `${args.preset}.json`);
const preset: Preset = presetPath === null ? {} : JSON.parse(readFileSync(presetPath, 'utf8'));
const settings = resolveSettings(preset, args);
const MINUTES = settings.minutes;
const PRINTERS = settings.printers;
const RUN_MS = MINUTES * 60_000;
const API_KEY = 'load-key';
const ADMIN = { username: 'whiskers', password: 'load-test-only' };
const runId = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = join(repositoryRoot, '.local-data', 'load-test', runId);
mkdirSync(outDir, { recursive: true });
const tag = `pb-load-${process.pid}`;

const log = (line: string) => {
  const stamped = `${new Date().toISOString().slice(11, 19)} ${line}`;
  console.log(stamped);
  appendFileSync(join(outDir, 'run.log'), `${stamped}\n`);
};

// The farm's clock: 14:00 at the start, people there from 08:00 to 18:00.
const utcHour = new Date().getUTCHours();
const offsetH = ((((14 - utcHour + 12) % 24) + 24) % 24) - 12;
const timeZone = offsetH === 0 ? 'UTC' : `Etc/GMT${offsetH > 0 ? '-' : '+'}${Math.abs(offsetH)}`;
const farmHour = (atMs: number) => (new Date(atMs).getUTCHours() + offsetH + 24) % 24;
const isDay = (atMs: number) => farmHour(atMs) >= 8 && farmHour(atMs) < 18;

const cleanups: Array<() => Promise<void> | void> = [];
let stopping = false;
async function cleanUp(): Promise<void> {
  if (stopping) return;
  stopping = true;
  for (const cleanup of cleanups.reverse()) {
    try {
      await cleanup();
    } catch (error) {
      console.error(error);
    }
  }
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => {
    log(`${signal}: stopping`);
    void cleanUp().then(() => process.exit(130));
  });
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() =>
        typeof address === 'object' && address !== null ? resolve(address.port) : reject(),
      );
    });
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(what: string, check: () => Promise<T | null>, ms: number): Promise<T> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value !== null) return value;
    } catch {}
    await sleep(500);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** The memory and CPU time of the control group a process runs in, read from cgroup v2. */
function groupOf(pid: number): { cpuSeconds: () => number; memoryBytes: () => number } {
  // Read each time: right after the start the process may not have moved into its scope yet.
  const dir = () => {
    const line = readFileSync(`/proc/${pid}/cgroup`, 'utf8').trim().split('\n').at(-1) ?? '';
    return join('/sys/fs/cgroup', line.split('::')[1] ?? '');
  };
  return {
    cpuSeconds: () => {
      const usage = /usage_usec (\d+)/.exec(readFileSync(join(dir(), 'cpu.stat'), 'utf8'));
      return Number(usage?.[1] ?? 0) / 1e6;
    },
    memoryBytes: () => Number(readFileSync(join(dir(), 'memory.current'), 'utf8')),
  };
}

/** Starts a Node program in a systemd scope capped to `cpus` cores and `memory`. */
function startCapped(
  name: string,
  script: string,
  env: Record<string, string>,
  cap: { cpus: number; memory: string },
) {
  const child = spawn(
    'systemd-run',
    [
      '--user',
      '--scope',
      '--quiet',
      `--unit=${tag}-${name}`,
      '-p',
      `CPUQuota=${Math.round(cap.cpus * 100)}%`,
      '-p',
      `MemoryMax=${cap.memory}`,
      // A last guard: the scope ends even if this script dies without cleaning up.
      '-p',
      `RuntimeMaxSec=${Math.round(RUN_MS / 1000) + 1800}`,
      process.execPath,
      script,
    ],
    {
      cwd: repositoryRoot,
      env: { ...process.env, ...env, NODE_ENV: 'production' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const file = join(outDir, `${name}.log`);
  child.stdout.on('data', (data) => appendFileSync(file, data));
  child.stderr.on('data', (data) => appendFileSync(file, data));
  cleanups.push(async () => {
    if (child.exitCode !== null) return;
    child.kill('SIGTERM');
    await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(20_000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
  });
  return child;
}

// --- PostgreSQL in its own capped container, with pg_stat_statements ---

const dbPort = await freePort();
const dbName = `${tag}-db`;
const dbUrl = `postgres://postgres:load@127.0.0.1:${dbPort}/postgres`;
execFileSync('docker', [
  'run',
  '-d',
  '--rm',
  '--name',
  dbName,
  '--cpus',
  String(settings.caps.database.cpus),
  '--memory',
  settings.caps.database.memory,
  '-e',
  'POSTGRES_PASSWORD=load',
  '-p',
  `127.0.0.1:${dbPort}:5432`,
  '--entrypoint',
  'sh',
  'postgres:18',
  '-c',
  // It stops by itself half an hour after the run should have ended.
  `exec timeout ${Math.round(RUN_MS / 1000) + 1800} docker-entrypoint.sh postgres -c shared_preload_libraries=pg_stat_statements -c pg_stat_statements.track=top`,
]);
cleanups.push(() => {
  execFileSync('docker', ['rm', '-f', dbName], { stdio: 'ignore' });
});
const filesDir = mkdtempSync(join(tmpdir(), `${tag}-files-`));
cleanups.push(() => rmSync(filesDir, { recursive: true, force: true }));
// An empty printer model folder, so the server never asks GitHub for Orca Slicer's models.
const orcaDir = mkdtempSync(join(tmpdir(), `${tag}-orca-`));
cleanups.push(() => rmSync(orcaDir, { recursive: true, force: true }));

let fleet: Fleet | null = null;
try {
  const db = createDatabase(dbUrl);
  cleanups.push(() => db.destroy());
  await until(
    'PostgreSQL',
    async () => {
      await sql`select 1`.execute(db);
      return true;
    },
    60_000,
  );
  log(
    `PostgreSQL ${dbName} on ${dbPort}, capped to ${String(settings.caps.database.cpus)} CPU and ${settings.caps.database.memory}`,
  );
  await migrateToLatest(db, { filesDir });
  await sql`create extension if not exists pg_stat_statements`.execute(db);
  const disk = new DiskBackend({ dir: filesDir });
  await disk.claim(db);
  await disk.prepare();
  const files = new FileStore({
    db,
    backends: [disk, new DatabaseBackend(db)],
    clock: systemClock,
    policy: {
      backendFor: async () => null,
      reserveBytes: async () => 0,
      compressionLevel: async () => null,
      compressibleMediaTypes: [],
    },
  });
  const seeded = await seedDevelopment(db, files);
  const profileId = seeded.printerProfileId;

  // --- The fleet ---
  const plan = planFleet(PRINTERS, { seed: settings.seed, mix: settings.mix });
  fleet = await startFleet(plan, {
    apiKey: API_KEY,
    now: new Date(),
    seed: settings.seed,
    troubleCycleS: settings.troubleCycleMin * 60,
  });
  const theFleet = fleet;
  cleanups.push(() => theFleet.stop());
  const tick = setInterval(() => theFleet.step(1), 1000);
  cleanups.push(() => clearInterval(tick));
  log(`${PRINTERS} simulated printers: ${roleCounts(plan.map((printer) => printer.role))}`);

  // --- The server, capped ---
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const server = startCapped(
    'server',
    join(repositoryRoot, 'packages/api/src/main.ts'),
    {
      DATABASE_URL: dbUrl,
      PB_SECRET_KEY: Buffer.alloc(32, 7).toString('base64'),
      PORT: String(port),
      HOST: '127.0.0.1',
      PB_BOOTSTRAP_ADMIN: ADMIN.username,
      PB_BOOTSTRAP_PASSWORD: ADMIN.password,
      PB_FILES_DIR: filesDir,
      PB_ORCA_PROFILES_DIR: orcaDir,
      PB_WEB_DIST: join(repositoryRoot, 'packages/web/dist'),
    },
    settings.caps.server,
  );
  await until(
    'the server',
    async () => ((await fetch(`${baseUrl}/api/health`)).ok ? true : null),
    120_000,
  );
  const serverPid = server.pid ?? 0;
  const serverGroup = groupOf(serverPid);
  log(
    `Server on ${baseUrl}, pid ${serverPid}, capped to ${settings.caps.server.cpus} CPU and ${settings.caps.server.memory}`,
  );

  // --- Signing in and setting the farm up over the API ---
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(ADMIN),
  });
  const session = /pb_session=([^;]+)/.exec(login.headers.get('set-cookie') ?? '')?.[1];
  if (session === undefined) throw new Error(`Sign-in failed: ${login.status}`);
  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        cookie: `pb_session=${session}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok)
      throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 300)}`);
    return text === '' ? null : JSON.parse(text);
  };
  await api('PUT', '/api/settings/farm', {
    timeZone,
    printerPathTemplate: '{plate}',
    publicUrl: baseUrl,
  });

  const printerIds: string[] = [];
  const simOf = new Map<string, (typeof theFleet.printers)[number]>();
  for (const member of theFleet.printers) {
    const view = await api('POST', '/api/printers', {
      name: member.plan.name,
      baseUrl: member.sim.url,
      apiKey: API_KEY,
      profileId,
    });
    printerIds.push(view.id);
    simOf.set(view.id, member);
  }
  await until(
    'the printers to connect',
    async () => {
      const views = (await api('GET', '/api/printers')) as Array<{
        snapshot: { connection: string };
      }>;
      const online = views.filter((view) => view.snapshot.connection === 'online').length;
      return online >= PRINTERS - plan.filter((printer) => printer.role === 'offline').length
        ? true
        : null;
    },
    180_000,
  );
  await api('POST', '/api/printers/needs-check/clear', { ids: printerIds });
  for (const id of printerIds) await api('PUT', `/api/printers/${id}/mode`, { mode: 'auto' });

  // The cat toy plates the scheduler plays, as in tools/player-day.
  const parts = new PartRepository(db, files);
  const plates = new PlateRepository(db);
  const plateFiles = new PlateFileRepository(db, files);
  const queues = new QueueRepository(db);
  const colours = new ColourRepository(db);
  const pla = await colours.createProfile({
    name: 'Cat PLA Black',
    printerProfileId: profileId,
    material: 'PLA',
  });
  await colours.linkProfile(pla.id, ['cat-black']);
  const gcode = readFileSync(
    join(repositoryRoot, 'packages/core/src/printing/fixtures/orca-wand-handles-one-slot.gcode'),
  );
  const toy = async (name: string, hours: number, partName: string, count: number) => {
    const { id: partId } = await parts.create(partName);
    const stored = await files.put(Readable.from([gcode]), GCODE_KIND);
    const plate = await plates.create({ name, printerProfileId: profileId, requiredTags: [] });
    const version = await plates.addVersion(plate.id, {
      yields: { [partId]: count },
      slots: [{ slot: 0, filamentProfileId: pla.id, grams: 30 }],
      bedTempC: 60,
      durationS: Math.round(hours * 3600),
    });
    await db.transaction().execute(async (trx) => {
      await plateFiles.attach(trx, version.id, 'marked', stored.sha256);
    });
    for (const { sim } of theFleet.printers)
      sim.setFileMetadata(`${name}.gcode`, { estimated_time: hours * 3600 });
    return { plateId: plate.id, partId };
  };
  const walk = await queues.forPrinter(printerIds[0] ?? '');
  const queueOf = (preset: string) => {
    const found = walk.location.find((queue) => queue.preset === preset);
    if (found === undefined) throw new Error(`No ${preset} queue`);
    return found.id;
  };
  const add = async (preset: string, plate: { plateId: string; partId: string }, target: number) =>
    queues.addRow(
      queueOf(preset),
      { plateIds: [plate.plateId], targets: { [plate.partId]: target }, rules: {} },
      { newAt: 1_000 },
    );
  await add('day', await toy('Wand handles x10', 4, 'Wand handle', 10), 5_000);
  await add('day', await toy('Feather clips x24', 1.75, 'Feather clip', 24), 5_000);
  await add('night', await toy('Laser mouse x4', 7, 'Laser mouse', 4), 5_000);
  await add('rest', await toy('Post caps x4', 1.5, 'Post cap', 4), 5_000);
  await api('PUT', `/api/locations/${walk.locationId}/hours`, {
    weekly: [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, from: '08:00', to: '18:00' })),
    breaks: [],
  });
  await api('PUT', '/api/scheduler/mode', { mode: 'on' });
  log(`Farm set up: time zone ${timeZone}, scheduler on, ${PRINTERS} printers in auto`);

  // --- The Google Chat bot against a fake Google Chat ---
  const chat = await FakeChat.start(0);
  cleanups.push(() => chat.stop());
  const { token } = await api('POST', '/api/tokens', {
    name: 'Google Chat bot',
    permissions: [
      'channels.link',
      'channels.credentials',
      'notifications.view',
      'printers.view',
      'presence.view',
    ],
  });
  const botPort = await freePort();
  const bot = startCapped(
    'bot',
    join(repositoryRoot, 'packages/ext-google-chat/src/main.ts'),
    {
      PB_API_URL: baseUrl,
      PB_API_TOKEN: token,
      PB_GOOGLE_CHAT_PORT: String(botPort),
      GOOGLE_CHAT_API_ROOT: chat.url,
      GOOGLE_CHAT_CERTS_URL: chat.certsUrl,
      GOOGLE_CHAT_FAKE_TOKEN: 'fake-load',
    },
    settings.caps.bot,
  );
  const botGroup = groupOf(bot.pid ?? 0);
  const botUrl = `http://127.0.0.1:${botPort}/ext/google-chat/events`;
  const user = { name: 'users/1000', displayName: 'Whiskers', type: 'HUMAN' };
  const chats = {
    'spaces/CATROOM': 'Cat room (group)',
    'spaces/WHISKERS': 'Whiskers (direct)',
  } as Record<string, string>;
  const sendToBot = async (space: object, text: string) => {
    const response = await fetch(botUrl, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${chat.signToken(`${baseUrl}/ext/google-chat/events`, new Date())}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        type: 'MESSAGE',
        eventTime: new Date().toISOString(),
        user,
        space,
        message: { text, argumentText: text },
        common: { userLocale: 'en' },
      }),
    });
    if (!response.ok) throw new Error(`The bot answered ${response.status}`);
  };
  await until(
    'the bot',
    async () => {
      const { code } = await api('POST', '/api/channel-links/codes', { channel: 'google-chat' });
      await sendToBot(
        { name: 'spaces/CATROOM', spaceType: 'SPACE', displayName: 'Cat room' },
        `/link ${code}`,
      );
      return true;
    },
    60_000,
  );
  const { code } = await api('POST', '/api/channel-links/codes', { channel: 'google-chat' });
  await sendToBot(
    { name: 'spaces/WHISKERS', spaceType: 'DIRECT_MESSAGE', singleUserBotDm: true },
    `/link ${code}`,
  );
  log('Google Chat bot linked to the Cat room space and to Whiskers directly');

  // --- What the chats get ---
  const chatSeen: ChatMessageSeen[] = [];
  const seenText = new Map<string, string>();
  const watchChat = () => {
    for (const message of chat.messages.values()) {
      const text = JSON.stringify([message.text, message.cardsV2]);
      const before = seenText.get(message.name);
      if (before === text) continue;
      const space = message.name.split('/messages/')[0] ?? '';
      const entry: ChatMessageSeen = {
        chat: chats[space] ?? space,
        atMs: Date.now(),
        kind: before === undefined ? 'post' : 'edit',
      };
      seenText.set(message.name, text);
      // The answers to linking are not the farm talking.
      if (measuring) {
        chatSeen.push(entry);
        appendFileSync(
          join(outDir, 'chat.jsonl'),
          `${JSON.stringify({ ...entry, text: message.text?.slice(0, 200) ?? null })}\n`,
        );
      }
    }
  };

  // --- The event stream, as the farm page gets it ---
  // A browser offers permessage-deflate and the farm page watches every printer and leaves out the
  // visit forecast; `ws` offers the extension too, and tells what came over the wire.
  let streamBytes = 0;
  let streamMessages = 0;
  const stream = new WsSocket(`${baseUrl.replace('http', 'ws')}/api/events`, {
    headers: { cookie: `pb_session=${session}` },
  });
  await new Promise<void>((resolve, reject) => {
    stream.once('open', () => resolve());
    stream.once('error', reject);
  });
  stream.send(JSON.stringify({ type: 'watch', live: [], shown: null, forecast: false }));
  /** What the stream's connection has read, compressed as sent, frames and upgrade included. */
  const streamWireBytes = () =>
    (stream as unknown as { _socket: { bytesRead: number } })._socket.bytesRead;
  let streamTypes = new Map<string, { messages: number; bytes: number }>();
  stream.on('message', (data) => {
    const text = String(data);
    const bytes = Buffer.byteLength(text);
    streamBytes += bytes;
    streamMessages += 1;
    const type = /^\{"type":"([a-z_]+)"/.exec(text)?.[1] ?? 'other';
    const entry = streamTypes.get(type) ?? { messages: 0, bytes: 0 };
    entry.messages += 1;
    entry.bytes += bytes;
    streamTypes.set(type, entry);
  });
  cleanups.push(() => stream.close());

  // --- Measuring from here on ---
  // How big each table is, to see what grows over a run.
  const tableSizes = async () =>
    (
      await sql<{ name: string; rows: string; bytes: string }>`
        select relname as name, n_live_tup as rows, pg_total_relation_size(relid) as bytes
        from pg_stat_user_tables`.execute(db)
    ).rows;
  const tablesAtStart = await tableSizes();
  await sql`select pg_stat_statements_reset()`.execute(db);
  let measuring = true;
  const startMs = Date.now();
  const firstPage = await fetch(`${baseUrl}/api/printers`, {
    headers: { cookie: `pb_session=${session}`, 'accept-encoding': 'gzip' },
  });
  const farmPageBytes = (await firstPage.arrayBuffer()).byteLength;
  log(`Measuring for ${MINUTES} minutes; /api/printers is ${Math.round(farmPageBytes / 1024)} KiB`);

  const samples: Array<Sample & Record<string, unknown>> = [];
  const markers: Array<{ atMs: number; what: string }> = [];
  const phone: Array<PhoneResult & { atMin: number }> = [];
  const darkAtMin = settings.darkAtMin;
  const darkForMin = settings.darkForMin;
  const phoneAt = new Set(settings.phoneAtMin);
  let lastStreamBytes = 0;
  let lastStreamWireBytes = streamWireBytes();
  let lastStreamMessages = 0;
  let lastVisitCheck = 0;

  for (let minute = 1; Date.now() - startMs < RUN_MS; minute++) {
    const minuteEnds = startMs + minute * 60_000;
    while (Date.now() < minuteEnds) {
      watchChat();
      // The person: by day, when the farm calls, clear what waits and change the empty spools.
      if (isDay(Date.now()) && Date.now() - lastVisitCheck >= 60_000) {
        lastVisitCheck = Date.now();
        await visit(api, simOf, markers).catch((error: unknown) =>
          log(`visit failed: ${error instanceof Error ? error.message : String(error)}`),
        );
      }
      await sleep(2_000);
    }
    if (darkAtMin !== null && minute === darkAtMin) {
      theFleet.setOffline(true);
      markers.push({ atMs: Date.now(), what: 'the whole fleet goes off the network' });
      log('The whole fleet goes off the network');
    }
    if (darkAtMin !== null && minute === darkAtMin + darkForMin) {
      theFleet.setOffline(false);
      markers.push({ atMs: Date.now(), what: 'the fleet is back' });
      log('The fleet is back on the network');
    }
    const health = await api('GET', '/api/system/health');
    const sample: Sample & Record<string, unknown> = {
      atMs: Date.now(),
      loopP99Ms: health.server.loopDelay?.p99Ms ?? 0,
      loopMaxMs: health.server.loopDelay?.maxMs ?? 0,
      rssBytes: health.server.memory.rssBytes,
      heapUsedBytes: health.server.memory.heapUsedBytes,
      cpuSeconds: serverGroup.cpuSeconds(),
      groupMemoryBytes: serverGroup.memoryBytes(),
      botCpuSeconds: botGroup.cpuSeconds(),
      botMemoryBytes: botGroup.memoryBytes(),
      streamBytes: streamBytes - lastStreamBytes,
      streamWireBytes: streamWireBytes() - lastStreamWireBytes,
      streamMessages: streamMessages - lastStreamMessages,
      streamTypes: Object.fromEntries(streamTypes),
      printerEventsPerMinute: (health.printers as Array<{ eventsLastMinute: number }>).reduce(
        (sum, printer) => sum + printer.eventsLastMinute,
        0,
      ),
      maxEventWaitMs: Math.max(
        0,
        ...(health.printers as Array<{ waitMaxMs: number | null }>).map((p) => p.waitMaxMs ?? 0),
      ),
      online: (health.printers as Array<{ connection: string }>).filter(
        (p) => p.connection === 'online',
      ).length,
      openNotifications: health.queues.notifications.open,
      offlineAttempts: theFleet.printers.reduce(
        (sum, member) => sum + member.sim.offlineAttempts,
        0,
      ),
    };
    streamTypes = new Map();
    lastStreamBytes = streamBytes;
    lastStreamWireBytes = streamWireBytes();
    lastStreamMessages = streamMessages;
    samples.push(sample);
    appendFileSync(join(outDir, 'samples.jsonl'), `${JSON.stringify(sample)}\n`);
    log(
      `min ${minute}: loop p99 ${sample.loopP99Ms} ms (max ${sample.loopMaxMs}), rss ${Math.round(sample.rssBytes / 2 ** 20)} MiB, ` +
        `stream ${Math.round((sample.streamBytes as number) / 1024)} KiB (${Math.round((sample.streamWireBytes as number) / 1024)} KiB sent)/${sample.streamMessages} msgs, online ${sample.online}, chat ${chatSeen.length}`,
    );
    if (phoneAt.has(minute)) {
      try {
        const result = await measurePhone({
          baseUrl,
          sessionCookie: session,
          expectedTiles: PRINTERS,
          search: settings.phoneSearch,
          tap: settings.phoneTap,
          cpuSlowdown: settings.cpuSlowdown,
          containerName: `${tag}-browser`,
          failureShot: join(outDir, `phone-failed-${minute}.png`),
          ...(args['phone-profile'] === true
            ? { tapProfile: join(outDir, `printer-page-tap-${minute}.cpuprofile`) }
            : {}),
        });
        phone.push({ ...result, atMin: minute });
        log(
          `phone: page in ${result.pageShownMs} ms, ${result.pageHeightPx} px tall, ${result.tiles} tiles ${result.tilesShownMs} ms after the tap, slowest tap ${result.slowestInteractionMs} ms, printer page ${result.printerPageAfterTapMs} ms after its tap (${result.tapReachedPageMs} ms of it before the touch reached the page; all of the page ${result.printerPageFullAfterTapMs} ms), stream ${Math.round(result.streamBytesPerMinute / 1024)} KiB/min, long tasks ${result.longTasksMsPerMinute} ms/min`,
        );
      } catch (error) {
        log(`phone failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  watchChat();
  measuring = false;

  // --- Database time per query kind ---
  const tablesAtEnd = await tableSizes();
  const tables = tablesAtEnd
    .map((end) => {
      const start = tablesAtStart.find((table) => table.name === end.name);
      return {
        name: end.name,
        rowsStart: Number(start?.rows ?? 0),
        rowsEnd: Number(end.rows),
        bytesStart: Number(start?.bytes ?? 0),
        bytesEnd: Number(end.bytes),
      };
    })
    .filter((table) => table.rowsEnd !== table.rowsStart || table.bytesEnd !== table.bytesStart)
    .sort((a, b) => b.bytesEnd - b.bytesStart - (a.bytesEnd - a.bytesStart));
  const { rows: queries } = await sql<{
    query: string;
    calls: string;
    total_ms: number;
    mean_ms: number;
    rows: string;
  }>`select query, calls, total_exec_time as total_ms, mean_exec_time as mean_ms, rows
     from pg_stat_statements
     where query not ilike '%pg_stat_statements%'
     order by total_exec_time desc limit 40`.execute(db);

  const runs = await sql<{ state: string; count: string }>`
    select state, count(*) from print_runs group by state`.execute(db);
  const notices = await sql<{ kind: string; count: string }>`
    select kind, count(*) from notifications group by kind order by count(*) desc`.execute(db);

  // Why the scheduler started what it did, or nothing: its decisions, counted by outcome and reason.
  const decisions = new Map<string, number>();
  const log500 = (await api('GET', '/api/scheduler/decision-log?limit=500')) as {
    entries: Array<{ outcome: string; outcomeReason: string | null; sentence: string }>;
  };
  for (const entry of log500.entries) {
    const key = `${entry.outcome}${entry.outcomeReason === null ? '' : ` (${entry.outcomeReason})`}: ${entry.sentence.replace(/[A-Z][a-z]+ \d+/g, '<printer>').slice(0, 120)}`;
    decisions.set(key, (decisions.get(key) ?? 0) + 1);
  }

  const slowestTap =
    phone.length === 0 ? null : Math.max(...phone.map((p) => p.slowestInteractionMs));
  const summary = summarise({
    samples,
    chat: chatSeen,
    startMs,
    isDay,
    phoneInteractionMs: slowestTap,
  });
  // Stream traffic by message type, a minute on average over the minutes the fleet was online.
  const onlineSamples = samples.filter((sample) => (sample.online as number) > 0);
  const streamByType: Record<string, { messagesPerMinute: number; bytesPerMinute: number }> = {};
  for (const sample of onlineSamples) {
    for (const [type, value] of Object.entries(
      sample.streamTypes as Record<string, { messages: number; bytes: number }>,
    )) {
      const entry = streamByType[type] ?? { messagesPerMinute: 0, bytesPerMinute: 0 };
      entry.messagesPerMinute += value.messages / onlineSamples.length;
      entry.bytesPerMinute += value.bytes / onlineSamples.length;
      streamByType[type] = entry;
    }
  }
  for (const entry of Object.values(streamByType)) {
    entry.messagesPerMinute = Math.round(entry.messagesPerMinute);
    entry.bytesPerMinute = Math.round(entry.bytesPerMinute);
  }
  // The same minutes as sent over the network: compressed, all types together.
  const streamWireBytesPerMinute = Math.round(
    onlineSamples.reduce((sum, sample) => sum + (sample.streamWireBytes as number), 0) /
      Math.max(1, onlineSamples.length),
  );
  // Everything a later run is compared against; `format` changes when the shape does.
  const result = {
    format: 2,
    runId,
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repositoryRoot }).toString().trim(),
    command: `pnpm load:test ${process.argv.slice(2).join(' ')}`.trim(),
    preset: args.preset ?? null,
    settings,
    roles: roleCounts(plan.map((printer) => printer.role)),
    timeZone,
    streamByType,
    streamWireBytesPerMinute,
    farmPageBytes,
    summary,
    phone,
    markers: markers.map((marker) => ({
      atMin: Math.round(((marker.atMs - startMs) / 60_000) * 10) / 10,
      what: marker.what,
    })),
    runs: runs.rows,
    decisions: [...decisions].sort((a, b) => b[1] - a[1]).slice(0, 20),
    notices: notices.rows,
    queries: queries.map((query) => ({
      calls: Number(query.calls),
      totalMs: Math.round(query.total_ms),
      meanMs: Math.round(query.mean_ms * 100) / 100,
      rows: Number(query.rows),
      query: query.query.replace(/\s+/g, ' ').slice(0, 240),
    })),
    tables,
    samples: samples.map((sample) => ({
      ...sample,
      atMin: Math.round(((sample.atMs - startMs) / 60_000) * 10) / 10,
    })),
  };
  writeFileSync(join(outDir, 'result.json'), JSON.stringify(result, null, 2));
  if (args.save !== undefined) {
    writeFileSync(args.save, `${JSON.stringify(result, null, 2)}\n`);
    log(`Saved the numbers to ${args.save}`);
  }
  for (const limit of summary.limits) {
    const verdict = limit.passed === null ? 'not measured' : limit.passed ? 'within' : 'OVER';
    log(`${verdict}: ${limit.name}: ${limit.measured}`);
  }
  log(`Results in ${outDir}`);
} catch (error) {
  log(`Failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  process.exitCode = 1;
} finally {
  await cleanUp();
}

function roleCounts(roles: string[]): string {
  const counts = new Map<string, number>();
  for (const role of roles) counts.set(role, (counts.get(role) ?? 0) + 1);
  return [...counts].map(([role, count]) => `${count} ${role}`).join(', ');
}

/**
 * One person at the cat room: when the farm says it is time, they clear every plate that waits and
 * put a new spool in every printer paused for one, then resume it.
 */
async function visit(
  api: (method: string, path: string, body?: unknown) => Promise<unknown>,
  simOf: Map<
    string,
    { sim: { setFilament(present: boolean): void; resumePrint(): void }; plan: { role: string } }
  >,
  markers: Array<{ atMs: number; what: string }>,
): Promise<void> {
  const plan = (await api('GET', '/api/visit')) as {
    locations?: Array<{ plan?: { next?: { shouldGoAt?: string | null } } }>;
  } | null;
  const shouldGoAt = plan?.locations?.[0]?.plan?.next?.shouldGoAt ?? null;
  if (shouldGoAt === null || Date.parse(shouldGoAt) > Date.now()) return;
  const views = (await api('GET', '/api/printers')) as Array<{ id: string; state: string }>;
  const waiting = views.filter((view) => view.state === 'awaiting_clear');
  const paused = views.filter((view) => view.state === 'paused');
  if (waiting.length > 0) {
    await api('POST', '/api/printers/plate-cleared', {
      printers: waiting.map((view) => ({ id: view.id })),
    });
  }
  for (const view of paused) {
    const member = simOf.get(view.id);
    if (member === undefined) continue;
    member.sim.setFilament(true);
    member.sim.resumePrint();
  }
  if (waiting.length + paused.length > 0) {
    markers.push({
      atMs: Date.now(),
      what: `visit: ${waiting.length} plates cleared, ${paused.length} spools changed`,
    });
  }
}
