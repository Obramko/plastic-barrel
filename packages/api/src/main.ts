/**
 * Server entry point: `node packages/api/src/main.ts`. Configuration comes from the environment
 * (see config.ts and CONTRIBUTING.md).
 */
import { createMoonrakerAdapter } from '@plastic-barrel/adapter-moonraker';
import { createFarmHooks, FarmRuntime, systemClock } from '@plastic-barrel/core';
import {
  AccountRepository,
  ChannelRepository,
  createDatabase,
  migrateToLatest,
  NotificationRepository,
  PrinterRepository,
  SystemStateRepository,
} from '@plastic-barrel/db';
import { buildApp } from './app.ts';
import { hashPassword } from './auth/passwords.ts';
import { loadConfig } from './config.ts';
import { createFarmStore } from './store.ts';

const VERSION = '0.0.0';

const config = loadConfig(process.env);
const db = createDatabase(config.databaseUrl);
await migrateToLatest(db);

const accounts = new AccountRepository(db);
const channels = new ChannelRepository(db);
const printers = new PrinterRepository(db, config.secretKey);
const notifications = new NotificationRepository(db);
const system = new SystemStateRepository(db);

if (config.bootstrapAdmin !== null && (await accounts.countUsers()) === 0) {
  await accounts.createUser(
    config.bootstrapAdmin.username,
    await hashPassword(config.bootstrapAdmin.password),
    ['admin'],
  );
}

const hooks = createFarmHooks();
const farm = new FarmRuntime({
  store: createFarmStore({ printers, notifications, system }),
  hooks,
  clock: systemClock,
  adapters: (printer, secret) =>
    createMoonrakerAdapter({ baseUrl: printer.baseUrl, apiKey: secret }, { version: VERSION }),
});
const app = await buildApp({
  farm,
  hooks,
  accounts,
  channels,
  printers,
  notifications,
  clock: systemClock,
  cookieSecure: config.cookieSecure,
  logger: true,
});
farm.setHookErrorHandler((error, tap) => app.log.error({ err: error, tap }, 'hook failed'));
await farm.start();
await app.listen({ port: config.port, host: config.host });

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await farm.stop();
  await db.destroy();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
