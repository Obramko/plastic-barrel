import cookie from '@fastify/cookie';
import swagger from '@fastify/swagger';
import {
  type CatalogSource,
  type Clock,
  effectiveSettings,
  type FarmHooks,
  type FarmRuntime,
} from '@plastic-barrel/core';
import type {
  AccountRepository,
  ChannelRepository,
  FarmSecretRepository,
  ImageRepository,
  NotificationRepository,
  PlaceRepository,
  PrinterLogRepository,
  PrinterModelRepository,
  PrinterRepository,
  SettingsRepository,
} from '@plastic-barrel/db';
import Fastify, { type FastifyInstance } from 'fastify';
import Type from 'typebox';
import { AccountChanges } from './account-changes.ts';
import { registerAuth } from './auth/plugin.ts';
import { CatalogService } from './catalog.ts';
import { registerErrorHandler } from './errors.ts';
import { registerEvents } from './events.ts';
import { registerImageParser } from './images.ts';
import { NotificationChanges } from './notification-changes.ts';
import { authRoutes } from './routes/auth.ts';
import { catalogRoutes } from './routes/catalog.ts';
import { channelRoutes } from './routes/channels.ts';
import { githubTokenRoutes } from './routes/github-token.ts';
import { holdRoutes } from './routes/hold.ts';
import { imageRoutes } from './routes/images.ts';
import { notificationRoutes } from './routes/notifications.ts';
import { placeRoutes } from './routes/places.ts';
import { printerModelRoutes } from './routes/printer-models.ts';
import { printerRoutes } from './routes/printers.ts';
import { roleRoutes } from './routes/roles.ts';
import { settingsRoutes } from './routes/settings.ts';
import { tokenRoutes } from './routes/tokens.ts';
import { userRoutes } from './routes/users.ts';
import { visitRoutes } from './routes/visit.ts';
import { registerSecurityHeaders } from './security-headers.ts';
import { SettingsService } from './settings.ts';
import { registerWebApp } from './static.ts';

export interface AppDeps {
  farm: FarmRuntime;
  hooks: FarmHooks;
  accounts: AccountRepository;
  channels: ChannelRepository;
  printers: PrinterRepository;
  places: PlaceRepository;
  models: PrinterModelRepository;
  images: ImageRepository;
  secrets: FarmSecretRepository;
  /** Printer databases models can be imported from (ADR 0012); none by default. */
  catalogs?: CatalogSource[];
  notifications: NotificationRepository;
  printerLog: PrinterLogRepository;
  settings: SettingsRepository;
  clock: Clock;
  /** Set the Secure flag on the session cookie (behind HTTPS). */
  cookieSecure: boolean;
  logger?: boolean;
  /** How often open event streams re-check their credentials; 30 s by default. */
  eventsRecheckMs?: number;
  /** A built web app to serve at `/`, or null to serve only the API. */
  webDist?: string | null;
}

/**
 * Keeps the farm's health limits and cooling time equal to the farm settings, now and after every
 * change.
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
    await farm.setCooling(effective.coolingMin * 60);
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
  registerImageParser(app);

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
  printerRoutes(app, deps);
  holdRoutes(app, deps);
  placeRoutes(app, deps);
  printerModelRoutes(app, deps);
  imageRoutes(app, deps);
  catalogRoutes(app, { catalog, clock: deps.clock });
  githubTokenRoutes(app, deps);
  notificationRoutes(app, { ...deps, notificationChanges });
  channelRoutes(app, { ...deps, settings });
  settingsRoutes(app, { settings });
  visitRoutes(app, { ...deps, settings });
  await registerEvents(app, { ...deps, settings, notificationChanges, accountChanges });
  if (deps.webDist != null) await registerWebApp(app, deps.webDist);
  return app;
}
