import { randomBytes } from 'node:crypto';
import { createMoonrakerAdapter } from '@plastic-barrel/adapter-moonraker';
import {
  BUILTIN_ROLES,
  type CatalogSource,
  createFarmHooks,
  FakeClock,
  type FarmHooks,
  FarmRuntime,
} from '@plastic-barrel/core';
import {
  AccountRepository,
  BedMeasurementRepository,
  ChannelRepository,
  ConfigBackupRepository,
  type DiskBackend,
  FarmSecretRepository,
  type FileStore,
  HoldRepository,
  LocationRepository,
  NotificationRepository,
  OnMyWayRepository,
  PlaceRepository,
  PowerSourceRepository,
  PrintBlockRepository,
  PrinterLogRepository,
  PrinterModelRepository,
  PrinterRepository,
  ScheduleRepository,
  SettingsRepository,
  SystemStateRepository,
  type UserRecord,
} from '@plastic-barrel/db';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from '@plastic-barrel/db/testing';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.ts';
import { hashPassword } from './auth/passwords.ts';
import { filePolicy } from './file-policy.ts';
import { createPermissionRegistry, PERMISSIONS, type PermissionRegistry } from './permissions.ts';
import { createFarmStore } from './store.ts';

export interface TestApp {
  app: FastifyInstance;
  /** The farm's permission registry; a test may declare permissions on it. */
  permissions: PermissionRegistry;
  database: TestDatabase;
  accounts: AccountRepository;
  channels: ChannelRepository;
  printers: PrinterRepository;
  places: PlaceRepository;
  locations: LocationRepository;
  powerSources: PowerSourceRepository;
  printBlocks: PrintBlockRepository;
  schedules: ScheduleRepository;
  models: PrinterModelRepository;
  /** The file store over a throwaway folder, which `close` removes. */
  files: FileStore;
  /** Its disk backend, for a test that takes a file's bytes away. */
  disk: DiskBackend;
  secrets: FarmSecretRepository;
  notifications: NotificationRepository;
  printerLog: PrinterLogRepository;
  bedMeasurements: BedMeasurementRepository;
  configBackups: ConfigBackupRepository;
  settings: SettingsRepository;
  farm: FarmRuntime;
  hooks: FarmHooks;
  clock: FakeClock;
  createUser(username: string, password: string, roles: string[]): Promise<UserRecord>;
  /** Logs in and returns the session cookie value. */
  login(username: string, password: string): Promise<string>;
  close(): Promise<void>;
}

export interface TestAppOptions {
  /** A built web app directory to serve, as `PB_WEB_DIST` does for the server. */
  webDist?: string;
  /** How often event streams re-check their credentials; 50 ms by default, so tests see it quickly. */
  eventsRecheckMs?: number;
  /** How many holders of each role are kiosk accounts; none by default. */
  kioskCounts?: () => Promise<ReadonlyMap<string, number>>;
  /** Printer databases to import from; none by default. */
  catalogs?: (deps: { secrets: FarmSecretRepository; clock: FakeClock }) => CatalogSource[];
}

/** A full app over a throwaway database. Printers connect through the real Moonraker adapter. */
export async function createTestApp(options: TestAppOptions = {}): Promise<TestApp> {
  const database = await createTestDatabase();
  const permissions = createPermissionRegistry(PERMISSIONS);
  const accounts = new AccountRepository(database.db, () => permissions.list().map((p) => p.name));
  await accounts.deliverBuiltinRoles(BUILTIN_ROLES);
  const channels = new ChannelRepository(database.db);
  const secretKey = randomBytes(32);
  const clock = new FakeClock(new Date('2026-10-26T03:00:00Z'));
  const settings = new SettingsRepository(database.db);
  const storage: TestFiles = await createTestFiles(database.db, {
    clock,
    policy: filePolicy(settings),
  });
  const printers = new PrinterRepository(database.db, secretKey, storage.files);
  const secrets = new FarmSecretRepository(database.db, secretKey);
  const places = new PlaceRepository(database.db);
  const models = new PrinterModelRepository(database.db, storage.files);
  const notifications = new NotificationRepository(database.db);
  const locations = new LocationRepository(database.db);
  const powerSources = new PowerSourceRepository(database.db);
  const printBlocks = new PrintBlockRepository(database.db);
  const schedules = new ScheduleRepository(database.db);
  const system = new SystemStateRepository(database.db);
  const holds = new HoldRepository(database.db);
  const ways = new OnMyWayRepository(database.db);
  const printerLog = new PrinterLogRepository(database.db);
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
    }),
    hooks,
    clock,
    adapters: (printer, secret) =>
      createMoonrakerAdapter(
        { baseUrl: printer.baseUrl, apiKey: secret },
        {
          version: 'test',
          backoffInitialMs: 20,
          backoffMaxMs: 80,
          pollMs: 20,
          requestTimeoutMs: 1000,
        },
      ),
  });
  await farm.start();
  const app = await buildApp({
    permissions,
    farm,
    hooks,
    accounts,
    channels,
    printers,
    places,
    locations,
    powerSources,
    printBlocks,
    schedules,
    models,
    files: storage.files,
    secrets,
    catalogs: options.catalogs?.({ secrets, clock }) ?? [],
    notifications,
    printerLog,
    bedMeasurements,
    configBackups,
    settings,
    clock,
    cookieSecure: false,
    eventsRecheckMs: options.eventsRecheckMs ?? 50,
    webDist: options.webDist ?? null,
    ...(options.kioskCounts === undefined ? {} : { kioskCounts: options.kioskCounts }),
  });
  await app.ready();
  return {
    app,
    permissions,
    database,
    accounts,
    channels,
    printers,
    places,
    locations,
    powerSources,
    printBlocks,
    schedules,
    models,
    files: storage.files,
    disk: storage.disk,
    secrets,
    notifications,
    printerLog,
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
