/**
 * Server entry point: `node packages/api/src/main.ts`. Configuration comes from the environment
 * (see config.ts and CONTRIBUTING.md).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMoonrakerAdapter } from '@plastic-barrel/adapter-moonraker';
import { folderTransport, githubTransport, OrcaCatalogSource } from '@plastic-barrel/catalog-orca';
import { BUILTIN_ROLES, createFarmHooks, FarmRuntime, systemClock } from '@plastic-barrel/core';
import {
  AccountRepository,
  AiClientRepository,
  AiConnectionRepository,
  applyRestore,
  BedMeasurementRepository,
  CameraFeedRepository,
  CatalogInputRepository,
  ChannelMessageRepository,
  ChannelRepository,
  ColourRepository,
  ConfigBackupRepository,
  CustomerRepository,
  createDatabase,
  DatabaseBackend,
  DensityCorrectionRepository,
  DiskBackend,
  DistributionRepository,
  EffectRepository,
  ExternalServiceRepository,
  FarmActionRepository,
  FarmSecretRepository,
  FilamentChangeRepository,
  FilamentCurveRepository,
  FileStore,
  FillBedRepository,
  FillJobRepository,
  HeaterActionRepository,
  HoldRepository,
  IdentityRepository,
  KioskRepository,
  LightRepository,
  LocationRepository,
  migrateToLatest,
  NotificationRepository,
  OnMyWayRepository,
  OrderRepository,
  OutsideSchedulerRepository,
  PartMergeRepository,
  PartRepository,
  PasskeyRepository,
  PasswordResetRepository,
  PauseRepository,
  PLATE_FILE_RECIPES,
  PlaceRepository,
  PlateFileRepository,
  PlateRepository,
  PlateUploadRepository,
  PlateVersionProjectRepository,
  PlateVersionSettingsRepository,
  PlayerDecisionRepository,
  PowerSourceRepository,
  PrintBlockRepository,
  PrinterDowntimeRepository,
  PrinterFileRepository,
  PrinterHistoryRepository,
  PrinterLogRepository,
  PrinterModelRepository,
  PrinterRepository,
  PrinterStatsRepository,
  PrintRunRepository,
  ProductRepository,
  ProposalRepository,
  PushDeviceRepository,
  QueueRepository,
  QuietHoursRepository,
  RejectReasonRepository,
  refillFromOldPictures,
  ScheduleRepository,
  SchedulerModeChangeRepository,
  SearchRepository,
  ServerLockHeldError,
  SettingsRepository,
  ShiftEndQuestionRepository,
  SlicerEndpointRepository,
  SlicerPlateLinkRepository,
  SpoolHistoryRepository,
  SpoolWeightRepository,
  SystemStateRepository,
  TeamRepository,
  takeServerLock,
  VersionCleanupRepository,
} from '@plastic-barrel/db';
import { buildApp } from './app.ts';
import { hashPassword } from './auth/passwords.ts';
import { FarmBackups } from './backup/farm-backups.ts';
import { runPendingRestore } from './backup/pending-restore.ts';
import { recoverRestore } from './backup/recover-restore.ts';
import { loadConfig, replacedVariableWarnings } from './config.ts';
import { filePolicy } from './file-policy.ts';
import { LogBook } from './log-book.ts';
import { createPermissionRegistry, PERMISSIONS } from './permissions.ts';
import { loadPages, loadScreenshots } from './questions/pages.ts';
import { SlicerSettingsBackfill } from './slicer-settings-backfill.ts';
import { closeApp, stopInOrder } from './stop.ts';
import { StopRequest } from './stop-request.ts';
import { createFarmStore } from './store.ts';
import { TrustedProxies } from './trusted-proxies.ts';
import type { UploadService } from './uploads.ts';
import { VERSION } from './version.ts';
import { VersionFileCleanup } from './version-file-cleanup.ts';

const config = loadConfig(process.env);
const farmLocation = {
  databaseUrl: config.databaseUrl,
  secretKey: config.secretKey,
  filesDir: config.filesDir,
};
// A restore the web app asked for runs now, before anything else opens the database (backup and
// restore design, 6.4). The server's log does not exist yet; the outcome is logged once it does.
const restoreOutcome = await runPendingRestore(farmLocation, { clock: systemClock });
// The recent log (F74): the server's log lines and the debug entries of the categories that are on.
const logBook = new LogBook({ clock: systemClock });
// One server per database (spec 5.1.2): a second copy stops here, before it migrates the database or
// talks to a printer. After the restore, which refuses a database that something else is connected to.
// Until the server's log exists, what the lock reports goes to stderr.
let lockLost = (error: ServerLockHeldError): void => {
  console.error(error.message);
  process.exit(1);
};
let lockRetaken = () => console.warn('Took the server lock again after its connection dropped');
let lockRetryFailed = (error: Error) =>
  console.warn(`Could not take the server lock again yet: ${error.message}`);
const stopRequest = new StopRequest((why) => void shutdown(why));
const serverLock = await takeServerLock(config.databaseUrl, {
  lost: (error) => lockLost(error),
  retaken: () => lockRetaken(),
  retryFailed: (error) => lockRetryFailed(error),
}).catch((error: unknown) => {
  if (!(error instanceof ServerLockHeldError)) throw error;
  console.error(error.message);
  process.exit(1);
});
// A restore that was killed halfway ends here, as the old farm or the restored one, before anything
// reads the database or empties the folder its files wait in.
const recovery = await recoverRestore(farmLocation);
// The server's log does not exist yet when the database first answers; stderr until it does.
let warnLostConnection = (error: Error) =>
  console.warn(`Lost a database connection, connecting again: ${error.message}`);
const db = createDatabase(config.databaseUrl, undefined, (error) => warnLostConnection(error));
// The server's log does not exist yet; a migration's warning goes to stderr as one line.
await migrateToLatest(db, {
  warn: (message) => console.warn(message),
  filesDir: config.filesDir,
  lockWaitMs: config.migrationLockWaitMin * 60_000,
  waiting: ({ pid }) =>
    console.warn(
      `Another copy of the server is migrating the database (PostgreSQL process ${pid ?? 'unknown'}); waiting up to ${config.migrationLockWaitMin} minutes (PB_MIGRATION_LOCK_WAIT_MIN).`,
    ),
});
// The first start of a restored farm: its printers wait for a check, whatever the archive says.
const afterRestore = await applyRestore(db, systemClock.now());
const disk = new DiskBackend({ dir: config.filesDir, accelPrefix: config.filesAccelPrefix });
// Stops the start when PB_FILES_DIR is not the volume that holds this farm's files.
await disk.claim(db);
await disk.prepare();
const refill = await refillFromOldPictures(db, disk);
if (refill.refilled > 0 || refill.missing > 0) {
  console.warn(
    `File storage: ${refill.refilled} pictures missing on the volume were put back from the old table; ${refill.missing} other files are missing.`,
  );
}
const settings = new SettingsRepository(db);
const files = new FileStore({
  db,
  backends: [disk, new DatabaseBackend(db)],
  clock: systemClock,
  policy: filePolicy(settings),
  recipes: PLATE_FILE_RECIPES,
  // Purges run once the server is up, after the app below exists.
  onPurgeError: (error, sha256) =>
    app.log.warn({ err: error, sha256 }, 'Could not delete the bytes of a released file'),
});

const permissions = createPermissionRegistry(PERMISSIONS);
const accounts = new AccountRepository(db, () => permissions.list().map((p) => p.name));
// Before the bootstrap admin below, which needs the admin role.
await accounts.deliverBuiltinRoles(BUILTIN_ROLES, { warn: (message) => console.warn(message) });
const channels = new ChannelRepository(db);
const quietHours = new QuietHoursRepository(db);
const kiosks = new KioskRepository(db);
const printers = new PrinterRepository(db, config.secretKey, files);
const notifications = new NotificationRepository(db);
const locations = new LocationRepository(db);
const system = new SystemStateRepository(db);
const printerLog = new PrinterLogRepository(db);
const bedMeasurements = new BedMeasurementRepository(db);
const secrets = new FarmSecretRepository(db, config.secretKey);
// Orca Slicer's printer database: a local folder for farms without internet, else GitHub.
const orca = new OrcaCatalogSource(
  config.orcaProfilesDir === null
    ? githubTransport({ clock: systemClock, token: () => secrets.get('github_token') })
    : folderTransport(config.orcaProfilesDir, { clock: systemClock }),
);
const holds = new HoldRepository(db);
const ways = new OnMyWayRepository(db);

if (config.bootstrapAdmin !== null && (await accounts.countUsers()) === 0) {
  await accounts.createUser(
    config.bootstrapAdmin.username,
    await hashPassword(config.bootstrapAdmin.password),
    ['admin'],
  );
}

// The web app is optional: without a build the server still serves the API.
const webDist = config.webDist ?? fileURLToPath(new URL('../../web/dist', import.meta.url));
const webBuilt = existsSync(join(webDist, 'index.html'));
if (config.webDist !== null && !webBuilt) {
  throw new Error(`PB_WEB_DIST is set to ${config.webDist}, but it has no index.html`);
}
// The docs site (`pnpm build:docs`), served at /docs/ when it is built, as it is in the image.
const docsDist = fileURLToPath(new URL('../../docs-site/dist', import.meta.url));
const docsBuilt = existsSync(join(docsDist, 'index.html'));

const hooks = createFarmHooks();
const spoolHistory = new SpoolHistoryRepository(db);
const farmActions = new FarmActionRepository(db);
const farm = new FarmRuntime({
  store: createFarmStore({
    bedMeasurements,
    printers,
    notifications,
    locations,
    system,
    printerLog,
    holds,
    ways,
    settings,
    spoolHistory,
    actions: farmActions,
  }),
  hooks,
  clock: systemClock,
  adapters: (printer, secret) =>
    createMoonrakerAdapter(
      { baseUrl: printer.baseUrl, apiKey: secret },
      {
        version: VERSION,
        onDebug: (msg, fields) => {
          if (logBook.on('printer-link')) {
            logBook.write('printer-link', msg, { printerId: printer.id, ...fields });
          }
        },
      },
    ),
});
const runs = new PrintRunRepository(db);
const trustedProxies = new TrustedProxies(config.trustedProxies);
await trustedProxies.refresh();
// A proxy container that restarts gets a new address; it is trusted again at the next lookup.
const stopFollowingProxies = trustedProxies.follow(10_000);
const versionSettings = new PlateVersionSettingsRepository(db);
const plateFiles = new PlateFileRepository(db, files);
const versionCleanup = new VersionFileCleanup({
  versions: new VersionCleanupRepository(db, files, plateFiles),
  settings,
  clock: systemClock,
});
let uploadService: UploadService | null = null;
const parts = new PartRepository(db, files);
const app = await buildApp({
  onUploadService: (service) => {
    uploadService = service;
  },
  permissions,
  kiosks,
  system,
  farm,
  hooks,
  accounts,
  channels,
  quietHours,
  printers,
  places: new PlaceRepository(db),
  models: new PrinterModelRepository(db, files),
  files,
  uploadSessionsDir: join(disk.tempDir, 'sessions'),
  backups: new FarmBackups({
    farm: farmLocation,
    db,
    clock: systemClock,
    outcome: restoreOutcome,
    // The restart policy of the compose file starts the server again, and the restore runs then.
    restart: () => stopRequest.ask('restore'),
  }),
  locations,
  powerSources: new PowerSourceRepository(db),
  customers: new CustomerRepository(db),
  search: new SearchRepository(db),
  parts,
  partMerges: new PartMergeRepository(db, { files, parts, clock: systemClock }),
  products: new ProductRepository(db),
  plates: new PlateRepository(db),
  uploads: new PlateUploadRepository(db, files),
  plateFiles,
  versionCleanup,
  versionSettings,
  versionProjects: new PlateVersionProjectRepository(db, plateFiles, files),
  slicerLinks: new SlicerPlateLinkRepository(db),
  fillBeds: new FillBedRepository(db, new PlateRepository(db), files),
  fillJobs: new FillJobRepository(db),
  fillDir: join(disk.tempDir, 'fill'),
  printerFiles: new PrinterFileRepository(db),
  distributions: new DistributionRepository(db),
  spoolWeights: new SpoolWeightRepository(db),
  runs,
  slicerEndpoints: new SlicerEndpointRepository(db),
  orders: new OrderRepository(db, systemClock),
  catalogInputs: new CatalogInputRepository(db, files),
  queues: new QueueRepository(db),
  externalServices: new ExternalServiceRepository(db),
  colours: new ColourRepository(db),
  effects: new EffectRepository(db),
  densityCorrections: new DensityCorrectionRepository(db),
  filamentCurves: new FilamentCurveRepository(db),
  spoolHistory,
  farmActions,
  lights: new LightRepository(db),
  cameraFeeds: new CameraFeedRepository(db),
  allowPublicLightAddresses: config.allowPublicLightAddresses,
  printBlocks: new PrintBlockRepository(db),
  shiftEndQuestions: new ShiftEndQuestionRepository(db),
  schedulerModeChanges: new SchedulerModeChangeRepository(db),
  playerDecisions: new PlayerDecisionRepository(db),
  outsideSchedulers: new OutsideSchedulerRepository(db),
  pauses: new PauseRepository(db),
  teams: new TeamRepository(db),
  filamentChanges: new FilamentChangeRepository(db),
  channelRecord: new ChannelMessageRepository(db),
  proposals: new ProposalRepository(db),
  pushDevices: new PushDeviceRepository(db),
  schedules: new ScheduleRepository(db),
  secrets,
  aiConnections: new AiConnectionRepository(db, config.secretKey),
  aiClients: new AiClientRepository(db),
  identities: new IdentityRepository(db),
  passwordResets: new PasswordResetRepository(db),
  passkeys: new PasskeyRepository(db),
  catalogs: [orca],
  notifications,
  printerLog,
  heaterActions: new HeaterActionRepository(db),
  bedMeasurements,
  printerStats: new PrinterStatsRepository(db),
  rejectReasons: new RejectReasonRepository(db),
  printerHistory: new PrinterHistoryRepository(db),
  printerDowntime: new PrinterDowntimeRepository(db),
  configBackups: new ConfigBackupRepository(db, files),
  settings,
  clock: systemClock,
  cookieSecure: config.cookieSecure,
  logger: true,
  logStream: logBook.stream(process.stdout),
  logBook,
  commit: config.commit,
  publicUrl: config.publicUrl,
  trustedProxies,
  webDist: webBuilt ? webDist : null,
  docsDist: docsBuilt ? docsDist : null,
  docsPages: loadPages(fileURLToPath(new URL('../../../docs/user', import.meta.url))),
  docsScreenshots: loadScreenshots(docsDist),
});
warnLostConnection = (error) =>
  app.log.warn({ err: error }, 'Lost a database connection, connecting again');
// Another server took the lock while this one's connection was down: this one must not go on.
lockLost = (error) => {
  app.log.error({ holderPid: error.holderPid }, error.message);
  stopRequest.ask('server lock lost');
};
lockRetaken = () => app.log.warn('Took the server lock again after its connection dropped');
lockRetryFailed = (error) =>
  app.log.warn({ err: error }, 'Could not take the server lock again yet, trying again');
if (!webBuilt) app.log.warn({ webDist }, 'web app is not built, serving the API only');
if (restoreOutcome?.state === 'restored') {
  app.log.info(
    { archiveCreatedAt: restoreOutcome.archiveCreatedAt },
    'Restored the farm from an archive',
  );
} else if (restoreOutcome?.state === 'failed') {
  app.log.error(
    { code: restoreOutcome.code, reason: restoreOutcome.message },
    'The restore of an archive failed; the farm is as it was before',
  );
}
if (recovery !== null) {
  app.log.warn(
    recovery === 'undone'
      ? 'A restore did not finish and was undone; the farm is as it was before'
      : 'A restore was stopped before its files were in place; they are now',
  );
}
if (afterRestore !== null) {
  app.log.warn(
    afterRestore,
    'The farm was restored from an archive: every printer needs a check, and auto starts are off if a farm was replaced',
  );
}
if (config.allowPublicLightAddresses) {
  app.log.warn(
    'PB_ALLOW_PUBLIC_LIGHT_ADDRESSES is on: lights may be driven at any address, not only in private networks',
  );
}
for (const warning of replacedVariableWarnings(process.env)) app.log.warn(warning);
farm.setHookErrorHandler((error, tap) => app.log.error({ err: error, tap }, 'hook failed'));
// Before the farm starts: from here on only a clean stop leaves the printers without a check.
process.on('SIGINT', () => stopRequest.ask('SIGINT'));
process.on('SIGTERM', () => stopRequest.ask('SIGTERM'));
await farm.start();
// The one-off files and old versions' files the farm no longer keeps go first, so their files leave with the usual grace.
const stopFileCleanup = files.startCleanup(
  (error) => app.log.warn({ err: error }, 'File cleanup failed'),
  {
    before: async () => {
      await uploadService
        ?.removeExpiredOneOffs()
        .catch((error: unknown) => app.log.warn({ err: error }, 'File cleanup failed'));
      const versions = await versionCleanup.run();
      if (versions > 0) app.log.info({ versions }, 'Deleted the files of old plate versions');
    },
  },
);
await app.listen({ port: config.port, host: config.host });
// Versions stored before slicer settings were kept get them from their originals, in the background.
const settingsPass = new SlicerSettingsBackfill({
  versionSettings,
  files,
  clock: systemClock,
  onError: (error, versionId) =>
    app.log.warn({ err: error, versionId }, 'The slicer settings of a version were not read'),
});
settingsPass.start();
// Marked copies stored before 12.4bm become made from their originals, once, in the background.
void plateFiles
  .shareMarkedCopies((error, versionId) =>
    app.log.warn({ err: error, versionId }, 'The marked copy of a version was not merged'),
  )
  .then((shared) => {
    if (shared.built + shared.kept + shared.failed > 0) {
      app.log.info(shared, 'Marked copies are now made from their originals');
    }
  })
  .catch((error: unknown) => app.log.warn({ err: error }, 'Merging marked copies failed'));

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  app.log.info({ signal }, 'shutting down');
  stopFileCleanup();
  stopFollowingProxies();
  // farm.stop records the clean stop (spec 4.7.4), so a step before it must not keep it from running.
  await stopInOrder(
    [
      ['slicer settings', () => settingsPass.stop()],
      ['requests', () => closeApp(app)],
      ['farm', () => farm.stop()],
      ['database', () => db.destroy()],
      // Last: until the farm has stopped, no other server may take over the printers.
      ['server lock', () => serverLock.release()],
    ],
    (step, error) => app.log.error({ err: error, step }, 'A step of the shutdown failed'),
  );
  process.exit(0);
}
stopRequest.started();
