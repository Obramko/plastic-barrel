import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { effectiveSettings, type FarmRuntime } from '@plastic-barrel/core';
import type { AccountRepository, SystemStateRepository } from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import type { Health } from '../health.ts';
import { DEBUG_CATEGORIES, type DebugCategory, type LogBook } from '../log-book.ts';
import type { KnownName } from '../redact.ts';
import { ErrorBody } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';

const tags = ['system'];
const health = { permission: 'system.view' as const };
const logs = { permission: 'logs.manage' as const };

const Bytes = Type.Integer({ minimum: 0, description: 'Bytes.' });
const Ms = Type.Union([Type.Number({ minimum: 0 }), Type.Null()], {
  description: 'Milliseconds; null when nothing was measured.',
});
const At = Type.Union([Type.String({ format: 'date-time' }), Type.Null()]);

const HealthBody = Type.Object({
  readAt: Type.String({ format: 'date-time' }),
  server: Type.Object({
    version: Type.String(),
    commit: Type.Union([Type.String(), Type.Null()], {
      description: 'The commit the image was built from (`PB_COMMIT`); null when not given.',
    }),
    node: Type.String({ description: 'The Node.js version, such as `v24.11.0`.' }),
    startedAt: Type.String({ format: 'date-time' }),
    uptimeS: Type.Integer({ minimum: 0 }),
    memory: Type.Object({ rssBytes: Bytes, heapUsedBytes: Bytes, heapTotalBytes: Bytes }),
    loopDelay: Type.Union(
      [
        Type.Object({
          p50Ms: Type.Number({ minimum: 0 }),
          p99Ms: Type.Number({ minimum: 0 }),
          maxMs: Type.Number({ minimum: 0 }),
        }),
        Type.Null(),
      ],
      { description: 'How late the event loop ran over the last minute; null before any reading.' },
    ),
  }),
  storage: Type.Object({
    database: Type.Object({
      bytes: Bytes,
      tables: Type.Array(Type.Object({ name: Type.String(), bytes: Bytes }), {
        description: 'The five largest tables with their indexes.',
      }),
    }),
    files: Type.Object({
      backends: Type.Array(
        Type.Object({
          backend: Type.String(),
          files: Type.Integer({ minimum: 0 }),
          bytes: Bytes,
        }),
      ),
      unused: Type.Integer({ minimum: 0, description: 'Stored files nothing uses any more.' }),
    }),
    volume: Type.Union([Type.Object({ totalBytes: Bytes, freeBytes: Bytes }), Type.Null()], {
      description: 'The volume of the files folder; null without a disk backend.',
    }),
  }),
  printers: Type.Array(
    Type.Object({
      id: Type.String(),
      name: Type.String(),
      connection: Type.String(),
      eventsLastMinute: Type.Integer({ minimum: 0 }),
      eventsPerMinute: Type.Number({
        minimum: 0,
        description: 'On average over the last 15 minutes, or since the server started.',
      }),
      lastEventAt: At,
      waitP95Ms: Ms,
      waitMaxMs: Ms,
      tookMaxMs: Ms,
      queued: Type.Integer({
        minimum: 0,
        description: 'Events waiting in the printer’s queue now.',
      }),
    }),
    { description: 'Each printer’s event stream; waits cover the last 5 minutes.' },
  ),
  queues: Type.Object({
    scheduler: Type.Object({
      mode: Type.String(),
      waiting: Type.Integer({ minimum: 0, description: 'Events waiting for the next run.' }),
      lastRun: Type.Union([
        Type.Object({
          at: Type.String({ format: 'date-time' }),
          tookMs: Type.Number({ minimum: 0 }),
          events: Type.Array(Type.String()),
          failed: Type.Boolean(),
        }),
        Type.Null(),
      ]),
      runsLastHour: Type.Integer({ minimum: 0 }),
      failedLastHour: Type.Integer({ minimum: 0 }),
    }),
    dispatchJobs: Type.Object({ running: Type.Integer({ minimum: 0 }) }),
    notifications: Type.Object({
      open: Type.Integer({ minimum: 0 }),
      raisedLastHour: Type.Integer({ minimum: 0 }),
    }),
    eventStreams: Type.Object({
      clients: Type.Integer({ minimum: 0 }),
      tokens: Type.Integer({ minimum: 0, description: 'Of them, clients with an API token.' }),
    }),
    uploadSessions: Type.Object({
      open: Type.Integer({ minimum: 0 }),
      receiving: Type.Integer({ minimum: 0 }),
      bytes: Bytes,
    }),
  }),
});

const Category = Type.Unsafe<DebugCategory>({
  type: 'string',
  enum: [...DEBUG_CATEGORIES],
  description: 'A debug log category.',
});

const LogsBody = Type.Object({
  categories: Type.Array(Category, { description: 'The categories that are on.' }),
  available: Type.Array(Category),
  entries: Type.Integer({ minimum: 0, description: 'Entries the log holds now.' }),
  bytes: Type.Integer({ minimum: 0, description: 'Characters of JSON the log holds now.' }),
  limits: Type.Object({
    entries: Type.Integer({ minimum: 1 }),
    bytes: Type.Integer({ minimum: 1 }),
  }),
});

export interface SystemRoutesDeps {
  logBook: LogBook;
  system: Pick<SystemStateRepository, 'setDebugCategories'>;
  readHealth: () => Promise<Health>;
  farm: Pick<FarmRuntime, 'views'>;
  accounts: Pick<AccountRepository, 'listUsers'>;
  settings: Pick<SettingsService, 'farm'>;
  version: string;
  commit: string | null;
  clock: { now(): Date };
}

/** The manager's own health (F31) and its debug log (F74). */
export function systemRoutes(app: FastifyInstance, deps: SystemRoutesDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const book = deps.logBook;
  const logsBody = () => ({
    categories: book.categories(),
    available: [...DEBUG_CATEGORIES],
    entries: book.size(),
    bytes: book.bytes(),
    limits: book.limits(),
  });

  api.get(
    '/api/system/health',
    {
      config: health,
      schema: {
        tags,
        summary: 'The manager’s own health',
        description:
          'Storage, the event stream from each printer, queues and delays, uptime and version, read now. Nothing is stored.',
        response: { 200: HealthBody },
      },
    },
    async () => deps.readHealth(),
  );

  api.get(
    '/api/system/logs',
    {
      config: logs,
      schema: {
        tags,
        summary: 'The debug log categories and how full the log is',
        response: { 200: LogsBody },
      },
    },
    async () => logsBody(),
  );

  api.put(
    '/api/system/logs',
    {
      config: logs,
      schema: {
        tags,
        summary: 'Switch debug log categories on and off',
        description:
          'Takes effect at once and is kept over a restart. The server’s own log at `info` and above is always kept.',
        body: Type.Object({
          categories: Type.Array(Category, { maxItems: DEBUG_CATEGORIES.length * 2 }),
        }),
        response: { 200: LogsBody, 400: ErrorBody },
      },
    },
    async (request) => {
      const categories = DEBUG_CATEGORIES.filter((category) =>
        request.body.categories.includes(category),
      );
      await deps.system.setDebugCategories(categories);
      book.setCategories(categories);
      return logsBody();
    },
  );

  api.get(
    '/api/system/logs/export',
    {
      config: logs,
      schema: {
        tags,
        summary: 'Download the recent log as JSON Lines',
        description:
          'A header line (version, commit, time zones, categories, range, printers and farm settings), then one entry per line, oldest first. Secrets never reach the log. `people=hidden`, the default, replaces printer and user names with ids and every address with `[address]`.',
        querystring: Type.Object({
          people: Type.Optional(Type.Union([Type.Literal('hidden'), Type.Literal('shown')])),
        }),
        response: {
          200: {
            description: 'The log.',
            content: { 'application/x-ndjson': { schema: { type: 'string' } } },
          },
        },
      },
    },
    async (request, reply) => {
      const people = request.query.people ?? 'hidden';
      const printers = deps.farm.views();
      const users = await deps.accounts.listUsers();
      const known: KnownName[] = [
        ...printers.map((printer) => ({
          text: printer.name,
          as: `printer ${printer.id.slice(0, 8)}`,
        })),
        ...users.map((user) => ({ text: user.username, as: `user ${user.id.slice(0, 8)}` })),
      ];
      const settings = effectiveSettings(await deps.settings.farm(), {});
      const now = deps.clock.now();
      const text = book.export({
        people,
        known,
        header: {
          version: deps.version,
          commit: deps.commit,
          node: process.version,
          serverTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          farmTimeZone: settings.timeZone,
          printers: printers.map((printer) =>
            people === 'shown' ? { id: printer.id, name: printer.name } : { id: printer.id },
          ),
          settings,
        },
      });
      const stamp = `${now.toISOString().slice(0, 19).replaceAll(':', '-')}Z`;
      // The text answer is outside the typed response.
      const untyped: FastifyReply = reply;
      return untyped
        .header('Content-Type', 'application/x-ndjson; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="plastic-barrel-log-${stamp}.jsonl"`)
        .header('Cache-Control', 'no-store')
        .send(text);
    },
  );
}
