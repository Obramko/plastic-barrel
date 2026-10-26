import cookie from '@fastify/cookie';
import swagger from '@fastify/swagger';
import type { Clock, FarmHooks, FarmRuntime } from '@plastic-barrel/core';
import type {
  AccountRepository,
  ChannelRepository,
  NotificationRepository,
  PrinterRepository,
} from '@plastic-barrel/db';
import Fastify, { type FastifyInstance } from 'fastify';
import Type from 'typebox';
import { registerAuth } from './auth/plugin.ts';
import { registerEvents } from './events.ts';
import { authRoutes } from './routes/auth.ts';
import { channelRoutes } from './routes/channels.ts';
import { notificationRoutes } from './routes/notifications.ts';
import { printerRoutes } from './routes/printers.ts';
import { roleRoutes } from './routes/roles.ts';
import { tokenRoutes } from './routes/tokens.ts';
import { userRoutes } from './routes/users.ts';
import { visitRoutes } from './routes/visit.ts';
import { registerWebApp } from './static.ts';

export interface AppDeps {
  farm: FarmRuntime;
  hooks: FarmHooks;
  accounts: AccountRepository;
  channels: ChannelRepository;
  printers: PrinterRepository;
  notifications: NotificationRepository;
  clock: Clock;
  /** Set the Secure flag on the session cookie (behind HTTPS). */
  cookieSecure: boolean;
  logger?: boolean;
  /** How often open event streams re-check their credentials; 30 s by default. */
  eventsRecheckMs?: number;
  /** A built web app to serve at `/`, or null to serve only the API. */
  webDist?: string | null;
  /** How long a visit may wait for more printers to finish; 20 minutes by default (spec 4.3.4). */
  visitToleranceMin?: number;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: deps.logger ?? false });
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
  registerAuth(app, deps.accounts, deps.clock);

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
  userRoutes(app, deps);
  roleRoutes(app, deps);
  tokenRoutes(app, deps);
  printerRoutes(app, deps);
  notificationRoutes(app, deps);
  channelRoutes(app, deps);
  visitRoutes(app, deps);
  await registerEvents(app, deps);
  if (deps.webDist != null) await registerWebApp(app, deps.webDist);
  return app;
}
