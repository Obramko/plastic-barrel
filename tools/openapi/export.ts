/**
 * Regenerates the public API contract: `pnpm api:generate`.
 * Writes packages/sdk/openapi.json from the Fastify route schemas and packages/sdk/src/schema.d.ts
 * from it with openapi-typescript. With --check it only compares (used by `pnpm check` and CI).
 *
 * openapi-typescript needs the TypeScript 5 compiler API, which TypeScript 7 does not have, so it runs
 * through npx with pinned versions instead of being a dependency of this repository.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildApp, createPermissionRegistry, PERMISSIONS } from '@plastic-barrel/api';
import { createFarmHooks, type FarmRuntime, systemClock } from '@plastic-barrel/core';

const GENERATOR = [
  '--yes',
  '-p',
  'typescript@5.9.3',
  '-p',
  'openapi-typescript@7.13.0',
  'openapi-typescript',
];
const sdk = resolve(import.meta.dirname, '../../packages/sdk');
const check = process.argv.includes('--check');

// Routes only need their dependencies when they run; registering them for the schema needs none.
const unused = {} as never;
const app = await buildApp({
  permissions: createPermissionRegistry(PERMISSIONS),
  farm: {
    setHealthLimits: () => {},
    setSpoolman: () => {},
    setFarmSettings: async () => {},
    views: () => [],
    locations: () => [],
    setOpenBlocks: async () => {},
    setAudienceResolver: () => {},
    setShiftResolver: () => {},
    setAudiences: () => {},
    setServicePaths: () => {},
    setSnapshotObserver: () => {},
    setEventObserver: () => {},
  } as unknown as FarmRuntime,
  hooks: createFarmHooks(),
  filamentChanges: { list: async () => [] } as never,
  accounts: unused,
  passwordResets: unused,
  passkeys: unused,
  kiosks: unused,
  channels: unused,
  quietHours: unused,
  printers: unused,
  places: unused,
  locations: unused,
  powerSources: { list: async () => [] } as never,
  customers: unused,
  parts: unused,
  partMerges: unused,
  products: unused,
  plates: unused,
  uploads: unused,
  plateFiles: unused,
  versionCleanup: unused,
  versionSettings: unused,
  versionProjects: unused,
  slicerLinks: unused,
  fillBeds: unused,
  fillJobs: unused,
  fillDir: '',
  printerFiles: unused,
  distributions: {
    interrupted: async () => {},
    nextRetry: async () => null,
    withUntold: async () => [],
    waiting: async () => [],
  } as never,
  runs: { openRuns: async () => [] } as never,
  slicerEndpoints: unused,
  orders: unused,
  catalogInputs: unused,
  queues: unused,
  teams: unused,
  externalServices: unused,
  rejectReasons: unused,
  colours: unused,
  effects: unused,
  aiConnections: unused,
  aiClients: { prune: async () => {} } as never,
  densityCorrections: unused,
  spoolHistory: unused,
  spoolWeights: unused,
  farmActions: unused,
  filamentCurves: unused,
  printBlocks: { listOpen: async () => [] } as never,
  shiftEndQuestions: { from: async () => [] } as never,
  schedulerModeChanges: { latest: async () => null, list: async () => [] } as never,
  playerDecisions: { list: async () => [], add: async () => '', prune: async () => 0 } as never,
  outsideSchedulers: { list: async () => [], get: async () => null } as never,
  pauses: { list: async () => [], inForce: async () => [] } as never,
  proposals: unused,
  // The daily prune of the record runs once at start; nothing is recorded here.
  channelRecord: { pruneBefore: async () => ({ messages: 0, presses: 0 }) } as never,
  pushDevices: unused,
  schedules: unused,
  // The lights load while the app is built.
  models: { listProfiles: async () => [] } as never,
  lights: {
    descriptors: async () => [],
    sharedLights: async () => [],
    modes: async () => [],
  } as never,
  cameraFeeds: unused,
  files: unused,
  // No session is opened while the schema is read, so the folder is never made.
  uploadSessionsDir: '/nonexistent',
  backups: unused,
  secrets: unused,
  identities: unused,
  // Those that wait for their time to be pushed are read while the app is built.
  notifications: { open: async () => [] } as never,
  printerLog: unused,
  // The heater commands still followed are read while the app is built.
  heaterActions: { open: async () => [], waitHeats: async () => [] } as never,
  bedMeasurements: unused,
  printerStats: unused,
  printerHistory: unused,
  printerDowntime: { open: async () => [] } as never,
  configBackups: unused,
  search: unused,
  // The farm's health limits are read from the settings while the app is built.
  settings: { farm: async () => ({}) } as never,
  system: { debugCategories: async () => [] } as never,
  clock: systemClock,
  cookieSecure: false,
});
await app.ready();
const spec = `${JSON.stringify(app.swagger(), null, 2)}\n`;
await app.close();

const work = mkdtempSync(join(tmpdir(), 'pb-openapi-'));
let types: string;
try {
  writeFileSync(join(work, 'openapi.json'), spec);
  execFileSync('npx', [...GENERATOR, join(work, 'openapi.json'), '-o', join(work, 'schema.d.ts')], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  types = readFileSync(join(work, 'schema.d.ts'), 'utf8');
} finally {
  rmSync(work, { recursive: true, force: true });
}

const outputs: Array<[string, string]> = [
  [join(sdk, 'openapi.json'), spec],
  [join(sdk, 'src/schema.d.ts'), types],
];
if (check) {
  const stale = outputs.filter(([path, content]) => {
    try {
      return readFileSync(path, 'utf8') !== content;
    } catch {
      return true;
    }
  });
  if (stale.length > 0) {
    console.error(
      'The API contract in packages/sdk is out of date. Run `pnpm api:generate` and commit the result.',
    );
    process.exit(1);
  }
  console.log('The API contract in packages/sdk is up to date.');
} else {
  for (const [path, content] of outputs) writeFileSync(path, content);
  console.log('Wrote packages/sdk/openapi.json and packages/sdk/src/schema.d.ts');
}
