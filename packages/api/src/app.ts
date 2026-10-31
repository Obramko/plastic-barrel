import cookie from '@fastify/cookie';
import swagger from '@fastify/swagger';
import {
  type CatalogSource,
  type Clock,
  ConfigBackups,
  effectiveSettings,
  type FarmHooks,
  type FarmRuntime,
  PRINTER_SETTING_KEYS,
} from '@plastic-barrel/core';
import {
  type AccountRepository,
  type BedMeasurementRepository,
  type ChannelRepository,
  type ConfigBackupRepository,
  type FarmSecretRepository,
  type FileStore,
  IMAGE_MEDIA_TYPES,
  type NotificationRepository,
  type PlaceRepository,
  type PrinterLogRepository,
  type PrinterModelRepository,
  type PrinterRepository,
  type SettingsRepository,
} from '@plastic-barrel/db';
import Fastify, { type FastifyInstance } from 'fastify';
import Type from 'typebox';
import { AccountChanges } from './account-changes.ts';
import { registerAuth } from './auth/plugin.ts';
import { CatalogService } from './catalog.ts';
import { registerErrorHandler } from './errors.ts';
import { registerEvents } from './events.ts';
import { registerUploadParsers } from './files.ts';
import { NotificationChanges } from './notification-changes.ts';
import type { PermissionRegistry } from './permissions.ts';
import { authRoutes } from './routes/auth.ts';
import { bedMeasurementRoutes } from './routes/bed-measurements.ts';
import { catalogRoutes } from './routes/catalog.ts';
import { channelRoutes } from './routes/channels.ts';
import { configBackupRoutes } from './routes/config-backups.ts';
import { githubTokenRoutes } from './routes/github-token.ts';
import { holdRoutes } from './routes/hold.ts';
import { imageRoutes } from './routes/images.ts';
import { notificationRoutes } from './routes/notifications.ts';
import { permissionRoutes } from './routes/permissions.ts';
import { placeRoutes } from './routes/places.ts';
import { printerModelRoutes } from './routes/printer-models.ts';
import { printerRoutes } from './routes/printers.ts';
import { roleRoutes } from './routes/roles.ts';
import { settingOverrideRoutes } from './routes/setting-overrides.ts';
import { settingsRoutes } from './routes/settings.ts';
import { tokenRoutes } from './routes/tokens.ts';
import { userRoutes } from './routes/users.ts';
import { visitRoutes } from './routes/visit.ts';
import { registerSecurityHeaders } from './security-headers.ts';
import { SettingsService } from './settings.ts';
import { registerWebApp } from './static.ts';

export interface AppDeps {
  /** Every permission the farm knows; the same registry gives the admin role its permissions. */
  permissions: PermissionRegistry;
  farm: FarmRuntime;
  hooks: FarmHooks;
  accounts: AccountRepository;
  channels: ChannelRepository;
  printers: PrinterRepository;
  places: PlaceRepository;
  models: PrinterModelRepository;
  /** Stored files (file storage design); routes that take or send files use it. */
  files: FileStore;
  secrets: FarmSecretRepository;
  /** Printer databases models can be imported from (ADR 0012); none by default. */
  catalogs?: CatalogSource[];
  notifications: NotificationRepository;
  printerLog: PrinterLogRepository;
  bedMeasurements: BedMeasurementRepository;
  configBackups: ConfigBackupRepository;
  settings: SettingsRepository;
  clock: Clock;
  /** Set the Secure flag on the session cookie (behind HTTPS). */
  cookieSecure: boolean;
  logger?: boolean;
  /** How often open event streams re-check their credentials; 30 s by default. */
  eventsRecheckMs?: number;
  /** A built web app to serve at `/`, or null to serve only the API. */
  webDist?: string | null;
  /** How many holders of each role are kiosk accounts; none by default. */
  kioskCounts?: () => Promise<ReadonlyMap<string, number>>;
  /** How often the configuration backup schedule is checked; once a minute by default. */
  configBackupCheckMs?: number;
}

/**
 * Keeps the farm's health limits and the farm values of the settings a model and a printer may
 * override equal to the farm settings, now and after every change.
 */
async function followFarmSettings(
  app: FastifyInstance,
  farm: FarmRuntime,
  settings: SettingsService,
): Promise<void> {
  const apply = async () => {
    const effective = effectiveSettings(await settings.farm(), {});
    farm.setHealthLimits({
      hostTemperatureC: effective.hostTemperatureLimitC,
      mcuTemperatureC: effective.mcuTemperatureLimitC,
    });
    await farm.setFarmSettings(
      Object.fromEntries(PRINTER_SETTING_KEYS.map((key) => [key, effective[key]])),
    );
  };
  await apply();
  const stop = settings.onChange((change) => {
    if (change.userId !== null) return;
    apply().catch((error: unknown) =>
      app.log.warn({ error }, 'Could not apply the new farm settings'),
    );
  });
  app.addHook('onClose', async () => stop());
}

/**
 * Backs up every printer's configuration files (spec 4.15) on the farm's schedule, now and after every
 * change of the farm settings, until the app closes.
 */
async function startConfigBackups(
  app: FastifyInstance,
  deps: AppDeps,
  settings: SettingsService,
): Promise<ConfigBackups> {
  const backups = new ConfigBackups({
    files: deps.farm,
    store: {
      latest: (printerId) => deps.configBackups.latest(printerId),
      save: (printerId, takenAt, versions, keep) =>
        deps.configBackups.save(printerId, takenAt, versions, keep),
      logChange: async (printerId, paths, at) => {
        await deps.printerLog.addEvent(
          printerId,
          { condition: 'config_changed', subject: paths.join(', ') },
          at,
        );
      },
    },
    hooks: deps.hooks,
    clock: deps.clock,
    onError: (error, printerId) =>
      app.log.warn({ err: error, printerId }, 'Could not back up the configuration files'),
    ...(deps.configBackupCheckMs === undefined ? {} : { checkMs: deps.configBackupCheckMs }),
  });
  const apply = async () => {
    const effective = effectiveSettings(await settings.farm(), {});
    backups.setSchedule({
      intervalH: effective.configBackupIntervalH,
      keepVersions: effective.configBackupKeepVersions,
    });
  };
  await apply();
  const stop = settings.onChange((change) => {
    if (change.userId !== null) return;
    apply().catch((error: unknown) =>
      app.log.warn({ error }, 'Could not apply the new backup schedule'),
    );
  });
  backups.start();
  app.addHook('onClose', async () => {
    stop();
    await backups.stop();
  });
  return backups;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: deps.logger ?? false });
  const settings = new SettingsService(deps.settings, deps.clock);
  const notificationChanges = new NotificationChanges();
  const accountChanges = new AccountChanges();
  const catalog = new CatalogService({ ...deps, sources: deps.catalogs ?? [], log: app.log });
  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: { title: 'plastic-barrel', version: '0.0.0' },
      components: {
        securitySchemes: {
          session: { type: 'apiKey', in: 'cookie', name: 'pb_session' },
          token: { type: 'http', scheme: 'bearer' },
        },
      },
      security: [{ session: [] }, { token: [] }],
    },
  });
  await app.register(cookie);
  registerErrorHandler(app);
  registerSecurityHeaders(app);
  registerAuth(app, deps.accounts, deps.clock);
  await followFarmSettings(app, deps.farm, settings);
  const backups = await startConfigBackups(app, deps, settings);
  registerUploadParsers(app, IMAGE_MEDIA_TYPES);

  app.get(
    '/api/health',
    {
      config: { permission: null },
      schema: { tags: ['system'], response: { 200: Type.Object({ ok: Type.Boolean() }) } },
    },
    async () => ({ ok: true }),
  );
  app.get('/api/openapi.json', { config: { permission: null }, schema: { hide: true } }, async () =>
    app.swagger(),
  );

  authRoutes(app, deps);
  userRoutes(app, { ...deps, accountChanges });
  roleRoutes(app, { ...deps, accountChanges });
  tokenRoutes(app, { ...deps, accountChanges });
  permissionRoutes(app, { permissions: deps.permissions });
  printerRoutes(app, deps);
  bedMeasurementRoutes(app, deps);
  configBackupRoutes(app, { ...deps, backups });
  holdRoutes(app, deps);
  placeRoutes(app, deps);
  printerModelRoutes(app, deps);
  imageRoutes(app, deps);
  catalogRoutes(app, { catalog, clock: deps.clock });
  githubTokenRoutes(app, deps);
  notificationRoutes(app, { ...deps, notificationChanges });
  channelRoutes(app, { ...deps, settings });
  settingsRoutes(app, { settings });
  settingOverrideRoutes(app, { ...deps, settings });
  visitRoutes(app, { ...deps, settings });
  await registerEvents(app, { ...deps, settings, notificationChanges, accountChanges });
  if (deps.webDist != null) await registerWebApp(app, deps.webDist);
  return app;
}
