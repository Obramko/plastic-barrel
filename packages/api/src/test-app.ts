import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { createMoonrakerAdapter } from '@plastic-barrel/adapter-moonraker';
import {
  BUILTIN_ROLES,
  type CatalogSource,
  createFarmHooks,
  type DocSection,
  FakeClock,
  FakeScheduler,
  type FarmHooks,
  FarmRuntime,
  type LightDriver,
  type LightService,
} from '@plastic-barrel/core';
import {
  AccountRepository,
  AiClientRepository,
  AiConnectionRepository,
  BedMeasurementRepository,
  CameraFeedRepository,
  CatalogInputRepository,
  ChannelMessageRepository,
  ChannelRepository,
  ColourRepository,
  ConfigBackupRepository,
  CustomerRepository,
  DensityCorrectionRepository,
  type DiskBackend,
  DistributionRepository,
  EffectRepository,
  ExternalServiceRepository,
  FarmActionRepository,
  FarmSecretRepository,
  FilamentChangeRepository,
  FilamentCurveRepository,
  type FileStore,
  FillBedRepository,
  FillJobRepository,
  HeaterActionRepository,
  HoldRepository,
  IdentityRepository,
  KioskRepository,
  LightRepository,
  LocationRepository,
  NotificationRepository,
  OnMyWayRepository,
  OrderRepository,
  OutsideSchedulerRepository,
  PartMergeRepository,
  PartRepository,
  PasskeyRepository,
  PasswordResetRepository,
  PauseRepository,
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
  ScheduleRepository,
  SchedulerModeChangeRepository,
  SearchRepository,
  SettingsRepository,
  ShiftEndQuestionRepository,
  SlicerEndpointRepository,
  SlicerPlateLinkRepository,
  SpoolHistoryRepository,
  SpoolWeightRepository,
  SystemStateRepository,
  TeamRepository,
  type UserRecord,
  VersionCleanupRepository,
} from '@plastic-barrel/db';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from '@plastic-barrel/db/testing';
import type { FastifyInstance } from 'fastify';
import { type AppDeps, buildApp } from './app.ts';
import type { OidcIssuer } from './auth/google.ts';
import { hashPassword } from './auth/passwords.ts';
import { FarmBackups } from './backup/farm-backups.ts';
import type { RestoreOutcome } from './backup/pending-restore.ts';
import type { AccessTokenMinter } from './channel-credentials.ts';
import type { PlateClearing } from './clearing.ts';
import type { EventsPace } from './events.ts';
import type { FilamentChanges } from './filament-change.ts';
import { filePolicy } from './file-policy.ts';
import { LogBook } from './log-book.ts';
import type { OneOffStarts } from './one-off-start.ts';
import { createPermissionRegistry, PERMISSIONS, type PermissionRegistry } from './permissions.ts';
import type { PlayerRuntime } from './player-runtime.ts';
import type { PrinterStarts } from './print-start.ts';
import type { PrinterDistributions } from './printer-distributions.ts';
import type { PrinterFileService } from './printer-files.ts';
import type { PushSend } from './push/send.ts';
import type { SubjectFacts } from './questions/facts.ts';
import type { Reconciler } from './reconciler.ts';
import type { Repeats } from './repeat.ts';
import type { RunTracker } from './run-tracker.ts';
import type { ServiceFiles } from './service-files.ts';
import type { ShiftEndQuestions } from './shift-end-questions.ts';
import type { SpoolSettling } from './spool-settling.ts';
import type { SpoolWeights } from './spool-weights.ts';
import { createFarmStore } from './store.ts';
import { TrustedProxies } from './trusted-proxies.ts';
import { VersionFileCleanup } from './version-file-cleanup.ts';

/** A WLED controller that is always off and takes every command, so a test calls no address. */
const offlineWled: LightDriver = {
  read: async () => ({ on: false, level: null }),
  set: async () => {},
};

/**
 * Every service file switched off, for a farm's settings in a test that counts the files on a
 * printer: in a real farm each one is on until switched off (M2c spec 5.1).
 */
/** Reads the user documentation as the server does, for a test server that answers from it. */
export { loadPages } from './questions/pages.ts';

export const SERVICE_FILES_OFF = {
  serviceFileCleared: 'off',
  serviceFileAllRejected: 'off',
  serviceFileSomeRejected: 'off',
  serviceFileRepeat: 'off',
  serviceFileSpoolReplaced: 'off',
  serviceFileRepair: 'off',
  serviceFileRepairAllRejected: 'off',
} as const;

export interface TestApp {
  app: FastifyInstance;
  /** The farm's permission registry; a test may declare permissions on it. */
  permissions: PermissionRegistry;
  database: TestDatabase;
  accounts: AccountRepository;
  kiosks: KioskRepository;
  channels: ChannelRepository;
  quietHours: QuietHoursRepository;
  printers: PrinterRepository;
  places: PlaceRepository;
  locations: LocationRepository;
  powerSources: PowerSourceRepository;
  customers: CustomerRepository;
  parts: PartRepository;
  partMerges: PartMergeRepository;
  products: ProductRepository;
  plates: PlateRepository;
  uploads: PlateUploadRepository;
  plateFiles: PlateFileRepository;
  versionCleanup: VersionFileCleanup;
  versionSettings: PlateVersionSettingsRepository;
  versionProjects: PlateVersionProjectRepository;
  slicerLinks: SlicerPlateLinkRepository;
  fillBeds: FillBedRepository;
  printerFiles: PrinterFileRepository;
  distributions: DistributionRepository;
  runs: PrintRunRepository;
  slicerEndpoints: SlicerEndpointRepository;
  orders: OrderRepository;
  catalogInputs: CatalogInputRepository;
  queues: QueueRepository;
  externalServices: ExternalServiceRepository;
  colours: ColourRepository;
  effects: EffectRepository;
  densityCorrections: DensityCorrectionRepository;
  filamentCurves: FilamentCurveRepository;
  spoolHistory: SpoolHistoryRepository;
  spoolWeights: SpoolWeightRepository;
  /** The app's own keeper of spool weights and what settles them in Spoolman. */
  spools: () => { settling: SpoolSettling; weights: SpoolWeights };
  farmActions: FarmActionRepository;
  lights: LightRepository;
  /** The lights' timers, on the test clock: `advance` moves both. */
  lightSchedule: FakeScheduler;
  /** The running light service, to call what has no route, such as the server's own pictures. */
  readonly lightService: LightService;
  /** The running print starts, to start a print without going through a route. */
  readonly printStarts: PrinterStarts;
  readonly filamentChange: FilamentChanges;
  /** The scheduler at work. */
  readonly player: PlayerRuntime;
  /** The running starts of one-off files with nobody at the dialog, as a slicer's send starts one. */
  readonly oneOffStarts: OneOffStarts;
  /** The running plate clearing, to clear as a printer or a bot does, without a route. */
  readonly clearing: PlateClearing;
  /** The repeats of the last print, to ask what a repeat would meet. */
  readonly repeats: Repeats;
  /** The running service files, to bring a printer's files up to date as a reconnect does. */
  readonly serviceFiles: ServiceFiles;
  readonly reconciler: Reconciler;
  readonly tracker: RunTracker;
  /** The questions until when, to feed them decision runs directly. */
  readonly shiftEnds: ShiftEndQuestions;
  /** The app's own distributions and file service. */
  readonly distributionService: PrinterDistributions;
  readonly printerFileService: PrinterFileService;
  printBlocks: PrintBlockRepository;
  shiftEndQuestions: ShiftEndQuestionRepository;
  schedulerModeChanges: SchedulerModeChangeRepository;
  playerDecisions: PlayerDecisionRepository;
  outsideSchedulers: OutsideSchedulerRepository;
  pauses: PauseRepository;
  teams: TeamRepository;
  filamentChanges: FilamentChangeRepository;
  schedules: ScheduleRepository;
  models: PrinterModelRepository;
  /** The file store over a throwaway folder, which `close` removes. */
  files: FileStore;
  /** Its disk backend, for a test that takes a file's bytes away. */
  disk: DiskBackend;
  /** The folder of the disk backend, as `PB_FILES_DIR`. */
  filesDir: string;
  /** The farm's `PB_SECRET_KEY`. */
  secretKey: Buffer;
  secrets: FarmSecretRepository;
  /** Outside accounts linked to users. */
  identities: IdentityRepository;
  /** One-time links that set a new password. */
  passwordResets: PasswordResetRepository;
  passkeys: PasskeyRepository;
  notifications: NotificationRepository;
  printerLog: PrinterLogRepository;
  heaterActions: HeaterActionRepository;
  bedMeasurements: BedMeasurementRepository;
  configBackups: ConfigBackupRepository;
  settings: SettingsRepository;
  /** Facts about the manager itself, the debug log categories among them. */
  aiClients: AiClientRepository;
  system: SystemStateRepository;
  /** The app's recent log and debug categories. */
  logBook: LogBook;
  farm: FarmRuntime;
  hooks: FarmHooks;
  clock: FakeClock;
  createUser(username: string, password: string, roles: string[]): Promise<UserRecord>;
  /** Logs in and returns the session cookie value. */
  login(username: string, password: string): Promise<string>;
  close(): Promise<void>;
}

export interface TestAppOptions {
  /**
   * How long a printer's adapter waits before it reconnects, first and at most; 20 and 80 ms by
   * default, so tests see a reconnect quickly. A test of reconnect load passes a server's own.
   */
  reconnect?: { initialMs: number; maxMs: number };
  /** A built web app directory to serve, as `PB_WEB_DIST` does for the server. */
  webDist?: string;
  /** A built docs site directory to serve at `/docs/`. */
  docsDist?: string;
  docsPages?: readonly DocSection[];
  docsScreenshots?: AppDeps['docsScreenshots'];
  subjectFacts?: SubjectFacts;
  collectMs?: number;
  /** Where the server's log lines go; nothing is logged without it. */
  logStream?: AppDeps['logStream'];
  /** How often event streams re-check their credentials; 50 ms by default, so tests see it quickly. */
  eventsRecheckMs?: number;
  /**
   * How often event streams send readings and the forecast; by default readings every 50 ms and the
   * forecast at the pace of other throttled messages, so tests see them quickly.
   */
  eventsPace?: EventsPace;
  /** How many holders of each role are kiosk accounts; none by default. */
  kioskCounts?: () => Promise<ReadonlyMap<string, number>>;
  /** Printer databases to import from; none by default. */
  catalogs?: (deps: { secrets: FarmSecretRepository; clock: FakeClock }) => CatalogSource[];
  /** Lets WLED over HTTP reach any address, so tests can use a controller on the loopback. */
  allowPublicLightAddresses?: boolean;
  /** The driver for WLED over HTTP; by default a fake that never calls an address. */
  wledDriver?: (address: string) => LightDriver;
  /** Keeps `plastic-barrel.cfg` on the simulated printers (F213); off by default, as it writes to them. */
  farmConfig?: boolean;
  /** The issuer of sign-in with Google: a fake one, as no test reaches Google. Google by default. */
  googleIssuer?: OidcIssuer;
  /** How the server reaches AI providers: by default a fetch that refuses, as no test reaches one. */
  aiFetch?: typeof fetch;
  /** How the server reads what an AI client says about itself: by default a refusal, as no test reaches one. */
  fetchClientDocument?: AppDeps['fetchClientDocument'];
  /** How long the farm waits for an AI; 60 s by default, tests that hang a provider shorten it. */
  aiLimitMs?: number;
  /** The public address the server's environment sets (`PB_WEB_URL`); none by default. */
  publicUrl?: string;
  /** What exchanges the Chat app's key for a token: a fake one, as no test reaches Google. */
  googleTokenMinter?: AccessTokenMinter;
  /** What sends push messages: by default a fake that takes them all, as no test calls a service. */
  pushSend?: PushSend;
  /** The proxies whose `X-Forwarded-For` names the client, as `PB_TRUSTED_PROXIES` does; none by default. */
  trustedProxies?: string[];
  /**
   * When the routes' schemas compile; on each route's first use by default, since a test answers
   * few routes and compiling all of them takes most of the start. `pnpm api:generate` and the
   * server compile them all at start.
   */
  schemaCompilation?: 'at-start' | 'on-first-use';
  /**
   * Backup and restore: the environment of `pg_dump` (`process.env` by default), what a restart
   * does (nothing by default) and how long the server waits before it (no wait by default).
   */
  backup?: {
    env?: NodeJS.ProcessEnv;
    restart?: () => void;
    restartDelayMs?: number;
    outcome?: RestoreOutcome | null;
  };
}

/** A full app over a throwaway database. Printers connect through the real Moonraker adapter. */
export async function createTestApp(options: TestAppOptions = {}): Promise<TestApp> {
  const database = await createTestDatabase();
  const permissions = createPermissionRegistry(PERMISSIONS);
  const accounts = new AccountRepository(database.db, () => permissions.list().map((p) => p.name));
  await accounts.deliverBuiltinRoles(BUILTIN_ROLES);
  const channels = new ChannelRepository(database.db);
  const quietHours = new QuietHoursRepository(database.db);
  const kiosks = new KioskRepository(database.db);
  const secretKey = randomBytes(32);
  const clock = new FakeClock(new Date('2026-10-26T03:00:00Z'));
  const settings = new SettingsRepository(database.db);
  const storage: TestFiles = await createTestFiles(database.db, {
    clock,
    policy: filePolicy(settings),
  });
  const printers = new PrinterRepository(database.db, secretKey, storage.files);
  const secrets = new FarmSecretRepository(database.db, secretKey);
  const identities = new IdentityRepository(database.db);
  const passwordResets = new PasswordResetRepository(database.db);
  const passkeys = new PasskeyRepository(database.db);
  const aiClients = new AiClientRepository(database.db);
  const places = new PlaceRepository(database.db);
  const models = new PrinterModelRepository(database.db, storage.files);
  const notifications = new NotificationRepository(database.db);
  const locations = new LocationRepository(database.db);
  const powerSources = new PowerSourceRepository(database.db);
  const customers = new CustomerRepository(database.db);
  const search = new SearchRepository(database.db);
  const parts = new PartRepository(database.db, storage.files);
  const partMerges = new PartMergeRepository(database.db, { files: storage.files, parts, clock });
  const products = new ProductRepository(database.db);
  const plates = new PlateRepository(database.db);
  const uploads = new PlateUploadRepository(database.db, storage.files);
  const plateFiles = new PlateFileRepository(database.db, storage.files);
  const versionCleanup = new VersionFileCleanup({
    versions: new VersionCleanupRepository(database.db, storage.files, plateFiles),
    settings,
    clock,
  });
  const versionSettings = new PlateVersionSettingsRepository(database.db);
  const versionProjects = new PlateVersionProjectRepository(database.db, plateFiles, storage.files);
  const slicerLinks = new SlicerPlateLinkRepository(database.db);
  const fillBeds = new FillBedRepository(database.db, plates, storage.files);
  const printerFiles = new PrinterFileRepository(database.db);
  const distributions = new DistributionRepository(database.db);
  const runs = new PrintRunRepository(database.db);
  const slicerEndpoints = new SlicerEndpointRepository(database.db);
  const orders = new OrderRepository(database.db, clock);
  const catalogInputs = new CatalogInputRepository(database.db, storage.files);
  const queues = new QueueRepository(database.db);
  const externalServices = new ExternalServiceRepository(database.db);
  const colours = new ColourRepository(database.db);
  const effects = new EffectRepository(database.db);
  const densityCorrections = new DensityCorrectionRepository(database.db);
  const filamentCurves = new FilamentCurveRepository(database.db);
  const spoolHistory = new SpoolHistoryRepository(database.db);
  const spoolWeights = new SpoolWeightRepository(database.db);
  let spools: { settling: SpoolSettling; weights: SpoolWeights } | null = null;
  const farmActions = new FarmActionRepository(database.db);
  const lights = new LightRepository(database.db);
  const lightSchedule = new FakeScheduler(clock);
  let lightService: LightService | null = null;
  let shiftEnds: ShiftEndQuestions | null = null;
  let printStarts: PrinterStarts | null = null;
  let filamentChange: FilamentChanges | null = null;
  let player: PlayerRuntime | null = null;
  let clearing: PlateClearing | null = null;
  let repeats: Repeats | null = null;
  let oneOffStarts: OneOffStarts | null = null;
  let serviceFiles: ServiceFiles | null = null;
  let reconciler: Reconciler | null = null;
  let tracker: RunTracker | null = null;
  let running: { distributions: PrinterDistributions; files: PrinterFileService } | null = null;
  const printBlocks = new PrintBlockRepository(database.db);
  const shiftEndQuestions = new ShiftEndQuestionRepository(database.db);
  const channelRecord = new ChannelMessageRepository(database.db);
  const schedules = new ScheduleRepository(database.db);
  const system = new SystemStateRepository(database.db);
  const holds = new HoldRepository(database.db);
  const schedulerModeChanges = new SchedulerModeChangeRepository(database.db);
  const playerDecisions = new PlayerDecisionRepository(database.db);
  const outsideSchedulers = new OutsideSchedulerRepository(database.db);
  const pauses = new PauseRepository(database.db);
  const teams = new TeamRepository(database.db);
  const filamentChanges = new FilamentChangeRepository(database.db);
  const ways = new OnMyWayRepository(database.db);
  const printerLog = new PrinterLogRepository(database.db);
  const heaterActions = new HeaterActionRepository(database.db);
  const bedMeasurements = new BedMeasurementRepository(database.db);
  const configBackups = new ConfigBackupRepository(database.db, storage.files);
  const hooks = createFarmHooks();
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
    clock,
    adapters: (printer, secret) =>
      createMoonrakerAdapter(
        { baseUrl: printer.baseUrl, apiKey: secret },
        {
          version: 'test',
          backoffInitialMs: options.reconnect?.initialMs ?? 20,
          backoffMaxMs: options.reconnect?.maxMs ?? 80,
          pollMs: 20,
          requestTimeoutMs: 1000,
          printStartTimeoutMs: 200,
        },
      ),
  });
  await farm.start();
  const logBook = new LogBook({ clock });
  const app = await buildApp({
    logBook,
    permissions,
    kiosks,
    system,
    farm,
    hooks,
    accounts,
    channels,
    quietHours,
    printers,
    places,
    locations,
    powerSources,
    customers,
    search,
    parts,
    partMerges,
    products,
    plates,
    uploads,
    plateFiles,
    versionCleanup,
    versionSettings,
    versionProjects,
    slicerLinks,
    fillBeds,
    fillJobs: new FillJobRepository(database.db),
    fillDir: join(storage.disk.tempDir, 'fill'),
    printerFiles,
    distributions,
    runs,
    slicerEndpoints,
    orders,
    catalogInputs,
    queues,
    externalServices,
    colours,
    effects,
    densityCorrections,
    filamentCurves,
    spoolHistory,
    farmActions,
    lights,
    cameraFeeds: new CameraFeedRepository(database.db),
    lightSchedule,
    spoolWeights,
    onSpoolSettling: (settling, weights) => {
      spools = { settling, weights };
    },
    onDistributions: (distributions, files) => {
      running = { distributions, files };
    },
    onFilamentChange: (service) => {
      filamentChange = service;
    },
    onPrintStarts: (service) => {
      printStarts = service;
    },
    onPlayer: (service) => {
      player = service;
    },
    onClearing: (service) => {
      clearing = service;
    },
    onRepeats: (service) => {
      repeats = service;
    },
    onOneOffStarts: (service) => {
      oneOffStarts = service;
    },
    onReconciler: (made) => {
      reconciler = made;
    },
    onTracker: (made) => {
      tracker = made;
    },
    onServiceFiles: (service) => {
      serviceFiles = service;
    },
    onLights: (service) => {
      lightService = service;
    },
    onShiftEnds: (questions) => {
      shiftEnds = questions;
    },
    allowPublicLightAddresses: options.allowPublicLightAddresses ?? false,
    wledDriver: options.wledDriver ?? (() => offlineWled),
    printBlocks,
    shiftEndQuestions,
    schedulerModeChanges,
    playerDecisions,
    outsideSchedulers,
    pauses,
    teams,
    filamentChanges,
    channelRecord,
    proposals: new ProposalRepository(database.db),
    pushDevices: new PushDeviceRepository(database.db),
    pushSend: options.pushSend ?? (async () => 'sent'),
    schedules,
    models,
    files: storage.files,
    uploadSessionsDir: join(storage.disk.tempDir, 'sessions'),
    backups: new FarmBackups({
      farm: { databaseUrl: database.url, secretKey, filesDir: storage.dir },
      db: database.db,
      clock,
      ...(options.backup?.env === undefined ? {} : { env: options.backup.env }),
      outcome: options.backup?.outcome ?? null,
      restart: options.backup?.restart ?? (() => {}),
      restartDelayMs: options.backup?.restartDelayMs ?? 0,
    }),
    secrets,
    aiConnections: new AiConnectionRepository(database.db, secretKey),
    aiClients,
    fetchClientDocument:
      options.fetchClientDocument ??
      (async () => {
        throw new TypeError('No test reaches an AI client');
      }),
    aiFetch:
      options.aiFetch ??
      (async () => {
        throw new TypeError('No test reaches an AI provider');
      }),
    ...(options.aiLimitMs === undefined ? {} : { aiLimitMs: options.aiLimitMs }),
    identities,
    passwordResets,
    passkeys,
    ...(options.googleIssuer === undefined ? {} : { googleIssuer: options.googleIssuer }),
    ...(options.publicUrl === undefined ? {} : { publicUrl: options.publicUrl }),
    // No test reaches Google: without a fake, minting a token fails at once.
    googleTokenMinter:
      options.googleTokenMinter ??
      (async () => {
        throw new Error('No test reaches Google');
      }),
    catalogs: options.catalogs?.({ secrets, clock }) ?? [],
    notifications,
    printerLog,
    heaterActions,
    bedMeasurements,
    printerStats: new PrinterStatsRepository(database.db),
    rejectReasons: new RejectReasonRepository(database.db),
    printerHistory: new PrinterHistoryRepository(database.db),
    printerDowntime: new PrinterDowntimeRepository(database.db),
    configBackups,
    settings,
    clock,
    cookieSecure: false,
    schemaCompilation: options.schemaCompilation ?? 'on-first-use',
    eventsRecheckMs: options.eventsRecheckMs ?? 50,
    eventsPace: options.eventsPace ?? { liveMs: 50, shownMs: 50, forecastMs: 500 },
    webDist: options.webDist ?? null,
    docsDist: options.docsDist ?? null,
    ...(options.docsPages === undefined ? {} : { docsPages: options.docsPages }),
    ...(options.docsScreenshots === undefined ? {} : { docsScreenshots: options.docsScreenshots }),
    ...(options.subjectFacts === undefined ? {} : { subjectFacts: options.subjectFacts }),
    ...(options.collectMs === undefined ? {} : { collectMs: options.collectMs }),
    ...(options.logStream === undefined ? {} : { logger: true, logStream: options.logStream }),
    farmConfig: options.farmConfig ?? false,
    ...(options.kioskCounts === undefined ? {} : { kioskCounts: options.kioskCounts }),
    ...(options.trustedProxies === undefined
      ? {}
      : { trustedProxies: new TrustedProxies(options.trustedProxies) }),
  });
  await app.ready();
  return {
    app,
    logBook,
    system,
    permissions,
    database,
    aiClients,
    accounts,
    kiosks,
    channels,
    quietHours,
    printers,
    places,
    locations,
    powerSources,
    customers,
    parts,
    partMerges,
    products,
    plates,
    uploads,
    plateFiles,
    versionCleanup,
    versionSettings,
    versionProjects,
    slicerLinks,
    fillBeds,
    printerFiles,
    distributions,
    runs,
    slicerEndpoints,
    orders,
    catalogInputs,
    queues,
    externalServices,
    colours,
    effects,
    densityCorrections,
    filamentCurves,
    spoolHistory,
    spoolWeights,
    spools() {
      if (spools === null) throw new Error('The app has not started');
      return spools;
    },
    farmActions,
    lights,
    lightSchedule,
    get distributionService(): PrinterDistributions {
      if (running === null) throw new Error('The distributions have not started');
      return running.distributions;
    },
    get printerFileService(): PrinterFileService {
      if (running === null) throw new Error('The distributions have not started');
      return running.files;
    },
    get repeats(): Repeats {
      if (repeats === null) throw new Error('The repeats have not started');
      return repeats;
    },
    get clearing(): PlateClearing {
      if (clearing === null) throw new Error('The plate clearing has not started');
      return clearing;
    },
    get reconciler(): Reconciler {
      if (reconciler === null) throw new Error('The reconciler has not started');
      return reconciler;
    },
    get tracker(): RunTracker {
      if (tracker === null) throw new Error('The run tracker has not started');
      return tracker;
    },
    get serviceFiles(): ServiceFiles {
      if (serviceFiles === null) throw new Error('The service files have not started');
      return serviceFiles;
    },
    get oneOffStarts(): OneOffStarts {
      if (oneOffStarts === null) throw new Error('The one-off starts have not started');
      return oneOffStarts;
    },
    get player(): PlayerRuntime {
      if (player === null) throw new Error('The scheduler has not started');
      return player;
    },
    get filamentChange(): FilamentChanges {
      if (filamentChange === null) throw new Error('The filament changes have not started');
      return filamentChange;
    },
    get printStarts(): PrinterStarts {
      if (printStarts === null) throw new Error('The print starts have not started');
      return printStarts;
    },
    get shiftEnds(): ShiftEndQuestions {
      if (shiftEnds === null) throw new Error('The questions until when have not started');
      return shiftEnds;
    },
    get lightService(): LightService {
      if (lightService === null) throw new Error('The light service has not started');
      return lightService;
    },
    printBlocks,
    shiftEndQuestions,
    schedulerModeChanges,
    playerDecisions,
    outsideSchedulers,
    pauses,
    teams,
    filamentChanges,
    schedules,
    models,
    files: storage.files,
    disk: storage.disk,
    filesDir: storage.dir,
    secretKey,
    secrets,
    identities,
    passwordResets,
    passkeys,
    notifications,
    printerLog,
    heaterActions,
    bedMeasurements,
    configBackups,
    settings,
    farm,
    hooks,
    clock,
    async createUser(username, password, roles) {
      return accounts.createUser(username, await hashPassword(password), roles);
    },
    async login(username, password) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username, password },
      });
      const cookie = response.cookies.find((c) => c.name === 'pb_session');
      if (cookie === undefined) throw new Error(`Login failed for ${username}: ${response.body}`);
      return cookie.value;
    },
    async close() {
      await app.close();
      await farm.stop();
      await storage.remove();
      await database.drop();
    },
  };
}
