import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type Clock,
  effectiveSettings,
  type FarmRuntime,
  readyEntriesOf,
  type ShiftResolver,
} from '@plastic-barrel/core';
import type { AccountRepository, ChannelRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type, { type Static } from 'typebox';
import type { PrintBlocks } from '../print-blocks.ts';
import { DateTime } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import type { ForecastOut } from './visits-forecast.ts';

const NamedPrinter = Type.Object({ id: Type.String(), name: Type.String() });

const VisitNoticeSchema = Type.Object({
  channel: Type.String(),
  address: Type.String(),
  chatKind: Type.Union([Type.Literal('private'), Type.Literal('group')]),
  language: Type.String({ description: 'The chat’s language, as for visit reminders.' }),
  location: NamedPrinter,
  severalLocations: Type.Boolean({
    description: 'Whether the farm has several locations, so the message names this one.',
  }),
  workAt: Type.Unsafe<Date>({
    type: 'string',
    format: 'date-time',
    description:
      'The last work at the location’s printers that the message follows: its last visit or its ' +
      'last print start. A chat gets one message per location and `workAt`.',
  }),
  computedAt: Type.Unsafe<Date>({
    type: 'string',
    format: 'date-time',
    description: 'When the list was worked out; a visit at or before it is due now.',
  }),
  visit: Type.Union(
    [
      Type.Object({
        at: DateTime,
        printers: Type.Array(
          Type.Object({
            id: Type.String(),
            name: Type.String(),
            action: Type.Union([
              Type.Literal('clear'),
              Type.Literal('spool_change'),
              Type.Literal('look'),
            ]),
          }),
          { description: 'What each printer needs, in the order a person walks them.' },
        ),
      }),
      Type.Null(),
    ],
    {
      description:
        'The next planned visit at the location (`GET /api/visits/forecast`); null when none is ' +
        'planned, as when nobody is on shift before the prints end.',
    },
  ),
  waiting: Type.Array(NamedPrinter, {
    description:
      'The printers that print or wait for a person at the location; the message names them when ' +
      'no visit is planned.',
  }),
});

/** A next-visit message due to one chat for one location. */
export type VisitNoticeOut = Static<typeof VisitNoticeSchema>;

/**
 * Says which chats should hear of the next visit now (spec 4.8.10): a channel extension asks and
 * sends each message once.
 */
export function visitNoticeRoutes(
  app: FastifyInstance,
  deps: {
    farm: FarmRuntime;
    clock: Clock;
    settings: SettingsService;
    channels: ChannelRepository;
    accounts: AccountRepository;
    blocks: Pick<PrintBlocks, 'inForce'>;
    forecast: () => Promise<ForecastOut>;
    onShiftAt: ShiftResolver;
  },
): void {
  app.withTypeProvider<TypeBoxTypeProvider>().get(
    '/api/channel-links/visit-notices',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'The chats of a channel that should hear of the next visit at a location now (spec ' +
          '4.8.10). A chat is listed once `visitNoticeDelayMin` minutes have passed since the ' +
          'last work at the location’s printers (`workAt`: its last visit or print start); a ' +
          'private chat uses its user’s value, a group chat the farm’s, and 0 lists nothing. ' +
          'Every group chat is listed; a private chat only when its user was on shift at the ' +
          'location when the message fell due, by the rule of the visit reminders. The visit is ' +
          'the next planned one; without one, the message names the printers that print or wait, ' +
          'and with none of those nothing is listed. During a clearing hold the list is empty. ' +
          'Chats whose user cannot see printers are left out. The list says what is due; the ' +
          'extension sends each message once, keyed by the chat, the location and `workAt`.',
        querystring: Type.Object({ channel: Type.String({ pattern: '^[a-z][a-z0-9-]{0,31}$' }) }),
        response: { 200: Type.Array(VisitNoticeSchema) },
      },
    },
    async (request) => {
      if (deps.farm.hold() !== null) return [];
      const now = deps.clock.now();
      const locations = deps.farm.locations();
      const farmSettings = effectiveSettings(await deps.settings.farm(), {});
      const blocks = deps.blocks.inForce();
      const shifts = new Map<string, Promise<string[]>>();
      const onShift = (locationId: string, at: Date) => {
        const key = `${locationId}|${at.getTime()}`;
        let people = shifts.get(key);
        if (people === undefined) {
          people = deps.onShiftAt(locationId, at);
          shifts.set(key, people);
        }
        return people;
      };
      let forecast: Promise<ForecastOut> | null = null;
      // What a message says depends only on the location, so it is worked out once per request.
      const contents = new Map<string, Promise<Pick<VisitNoticeOut, 'visit' | 'waiting'> | null>>();
      const contentOf = (locationId: string) => {
        let content = contents.get(locationId);
        if (content === undefined) {
          forecast ??= deps.forecast();
          content = contentAt(locationId, forecast);
          contents.set(locationId, content);
        }
        return content;
      };
      const contentAt = async (locationId: string, plans: Promise<ForecastOut>) => {
        const { computedAt, locations: planned } = await plans;
        const views = deps.farm.views().filter((view) => view.location.id === locationId);
        const names = new Map(views.map((view) => [view.id, view.name]));
        const next = planned
          .find((entry) => entry.locationId === locationId)
          ?.visits.find((visit) => visit.at >= computedAt && visit.printers.length > 0);
        const { ready } = readyEntriesOf(views, now, {
          blocks,
          blockedPrintsCall: farmSettings.blockedPrintsCall === 'on',
        });
        if (next === undefined && ready.length === 0) return null;
        return {
          visit:
            next === undefined
              ? null
              : {
                  at: next.at,
                  printers: next.printers.map((printer) => ({
                    id: printer.printerId,
                    name: names.get(printer.printerId) ?? '',
                    action: printer.action,
                  })),
                },
          waiting: ready.map((entry) => ({ id: entry.id, name: names.get(entry.id) ?? '' })),
        };
      };
      const due: VisitNoticeOut[] = [];
      for (const link of await deps.channels.listLinks(request.query.channel)) {
        const user = await deps.accounts.getUser(link.userId);
        if (user === null || !user.permissions.includes('printers.view')) continue;
        const settings =
          link.chatKind === 'group' ? farmSettings : await deps.settings.effective(link.userId);
        const delayMs = settings.visitNoticeDelayMin * 60_000;
        if (delayMs === 0) continue;
        for (const location of locations) {
          const workAt = deps.farm.lastWorkAt(location.id);
          if (workAt === null) continue;
          const dueAt = new Date(workAt.getTime() + delayMs);
          if (dueAt > now) continue;
          if (
            link.chatKind === 'private' &&
            !(await onShift(location.id, dueAt)).includes(link.userId)
          ) {
            continue;
          }
          const content = await contentOf(location.id);
          if (content === null) continue;
          due.push({
            channel: link.channel,
            address: link.address,
            chatKind: link.chatKind,
            language: settings.language,
            location: { id: location.id, name: location.name },
            severalLocations: locations.length > 1,
            workAt,
            computedAt: now,
            ...content,
          });
        }
      }
      return due;
    },
  );
}
