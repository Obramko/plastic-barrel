import { type Static, Type, type TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type Clock,
  effectiveSettings,
  type FarmRuntime,
  LANGUAGES,
  type Language,
  likelyRunoutOf,
  readyEntriesOf,
  runoutAhead,
  type ShiftResolver,
} from '@plastic-barrel/core';
import type { AccountRepository, ChannelRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import { comesBackToday, farewellDue, nextArrival, overnightOf, stayingOn } from '../farewells.ts';
import { stretchAt } from '../greetings.ts';
import { aboutTime } from '../planned-visits.ts';
import type { PresenceInputs } from '../presence-inputs.ts';
import type { PrintBlocks } from '../print-blocks.ts';
import { DateTime } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import type { VisitCalls } from '../visit-calls.ts';
import { planInForce } from './visit-messages.ts';

const FarewellSchema = Type.Object({
  channel: Type.String(),
  address: Type.String(),
  language: Type.Unsafe<Language>({ type: 'string', enum: [...LANGUAGES] }),
  timeZone: Type.String(),
  location: Type.Object({ id: Type.String(), name: Type.String() }),
  severalLocations: Type.Boolean(),
  stretchFrom: Type.String({
    format: 'date-time',
    description:
      'When the person’s stretch of presence began: one farewell per person, location and ' +
      'stretch, which a channel edits as it changes.',
  }),
  until: Type.String({
    format: 'date-time',
    description:
      'When the person’s shift ends, their own tolerance counted: until then the farm may need ' +
      'them again, and the first message that does says sorry (notifications design 5.8).',
  }),
  waits: Type.Array(
    Type.Object({
      printerId: Type.String(),
      name: Type.String(),
      readyAt: Type.String({
        format: 'date-time',
        description: 'When it needs a person; in the past for a printer that already waits.',
      }),
      runout: Type.Boolean({
        description:
          'It needs a person because its spool will likely run out then, before its print ends ' +
          '(spool runout warning design): `readyAt` is about when, rounded to five minutes. ' +
          '`anyMoment` says that time has passed and the print goes on.',
      }),
      anyMoment: Type.Boolean(),
      until: Type.Union([DateTime, Type.Null()], {
        description: 'When the next person comes; null when nobody is expected.',
      }),
    }),
    { description: 'The printers that wait for a person while nobody is there, soonest first.' },
  ),
  printing: Type.Array(
    Type.Object({ printerId: Type.String(), name: Type.String(), endsAt: DateTime }),
    { description: 'The prints that go on past the next person’s arrival.' },
  ),
  next: Type.Union(
    [
      Type.Object({
        name: Type.String(),
        at: Type.String({ format: 'date-time', description: 'When they are there.' }),
      }),
      Type.Null(),
    ],
    {
      description:
        'Who comes after the person leaves and when; null when nobody is expected. Someone ' +
        'already there who stays on is in `staying`, not here.',
    },
  ),
  staying: Type.Array(Type.String(), {
    description:
      'The people already at the location who stay on after the person leaves, by name, ' +
      'earliest arrival first. While anyone does, nothing waits for nobody.',
  }),
});
export type FarewellOut = Static<typeof FarewellSchema>;

export interface FarewellsDeps {
  farm: FarmRuntime;
  clock: Clock;
  settings: SettingsService;
  channels: ChannelRepository;
  accounts: AccountRepository;
  blocks: Pick<PrintBlocks, 'inForce'>;
  presenceInputs: Pick<PresenceInputs, 'presenceFor' | 'recentPresence'>;
  onSite: ShiftResolver;
  visitCalls: Pick<VisitCalls, 'current' | 'refresh'>;
}

/** What a location tells every farewell there now. */
interface LocationState {
  onSite: string[];
  visitAt: Date | null;
  onShiftAtVisit: string[];
  callLive: boolean;
  workAt: Date | null;
  ready: Array<{ id: string; readyAt: Date }>;
  names: Map<string, string>;
  /** The likely runouts of running prints, by printer id. */
  runouts: Map<string, Date>;
  /** Who is on site at any of those still ahead. */
  onShiftAtRunout: Set<string>;
}

/**
 * The farewell each linked private chat should show now (notifications design 5.8, plan R35): to a
 * person on shift once the farm needs nothing more from them that day.
 */
export async function farewells(deps: FarewellsDeps, channel: string): Promise<FarewellOut[]> {
  const now = deps.clock.now();
  const locations = deps.farm.locations();
  const farmSettings = effectiveSettings(await deps.settings.farm(), {});
  const presence = await deps.presenceInputs.recentPresence();
  const states = new Map<string, LocationState>();
  for (const location of locations) {
    const { plan } = await planInForce(deps, location.id, now);
    const visitAt = plan.next?.shouldGoAt ?? null;
    const call = deps.visitCalls.current(location.id);
    const views = deps.farm.views().filter((view) => view.location.id === location.id);
    const { ready } = readyEntriesOf(views, now, {
      blocks: deps.blocks.inForce(),
      blockedPrintsCall: farmSettings.blockedPrintsCall === 'on',
    });
    const onShiftAtRunout = new Set<string>();
    for (const view of views) {
      const at = runoutAhead(view, now);
      if (at === null) continue;
      for (const userId of await deps.onSite(location.id, at)) onShiftAtRunout.add(userId);
    }
    states.set(location.id, {
      onSite: await deps.onSite(location.id, now),
      visitAt,
      onShiftAtVisit: visitAt === null ? [] : await deps.onSite(location.id, visitAt),
      callLive: (call !== null && call.doneAt === null) || deps.farm.onMyWay(location.id) !== null,
      workAt: deps.farm.lastWorkAt(location.id),
      ready: ready.map((entry) => ({ id: entry.id, readyAt: entry.readyAt })),
      names: new Map(views.map((view) => [view.id, view.name])),
      runouts: new Map(
        views.flatMap((view) => {
          const at = likelyRunoutOf(view);
          return at === null ? [] : [[view.id, at] as const];
        }),
      ),
      onShiftAtRunout,
    });
  }
  const out: FarewellOut[] = [];
  for (const link of await deps.channels.listLinks(channel)) {
    if (!link.notify || link.chatKind !== 'private') continue;
    const user = await deps.accounts.getUser(link.userId);
    if (
      user === null ||
      !user.permissions.includes('printers.view') ||
      !user.permissions.includes('notifications.view')
    ) {
      continue;
    }
    const settings = await deps.settings.effective(link.userId);
    for (const location of locations) {
      const state = states.get(location.id) as LocationState;
      if (!state.onSite.includes(link.userId)) continue;
      const stretch = stretchAt(
        presence,
        link.userId,
        location.id,
        now,
        settings.visitToleranceMin * 60,
      );
      // A break or another gap: the farewell belongs to the last stretch of the day.
      if (stretch === null || comesBackToday(presence, stretch, settings.timeZone)) continue;
      const due = farewellDue({
        stretch,
        workAt: state.workAt,
        delayS: settings.visitNoticeDelayMin * 60,
        now,
        visitAt: state.visitAt,
        onShiftAtVisit: state.onShiftAtVisit.includes(link.userId),
        onShiftAtRunout: state.onShiftAtRunout.has(link.userId),
        callLive: state.callLive,
      });
      if (!due) continue;
      const next = nextArrival(presence, location.id, stretch);
      const staying: string[] = [];
      for (const userId of stayingOn(presence, location.id, stretch)) {
        const stays = await deps.accounts.getUser(userId);
        if (stays !== null) staying.push(stays.username);
      }
      // Someone who stays on is there: nothing waits for nobody.
      const overnight =
        staying.length > 0
          ? { waits: [], printing: [] }
          : overnightOf(state.ready, state.names, next?.at ?? null, state.runouts);
      const nextUser = next === null ? null : await deps.accounts.getUser(next.userId);
      out.push({
        channel: link.channel,
        address: link.address,
        language: settings.language,
        timeZone: settings.timeZone,
        location: { id: location.id, name: location.name },
        severalLocations: locations.length > 1,
        stretchFrom: stretch.from.toISOString(),
        until: new Date(stretch.to.getTime() + settings.visitToleranceMin * 60_000).toISOString(),
        waits: overnight.waits.map((wait) => ({
          ...wait,
          readyAt: (wait.runout ? aboutTime(wait.readyAt) : wait.readyAt).toISOString(),
          anyMoment: wait.runout && wait.readyAt <= now,
          until: wait.until,
        })),
        printing: overnight.printing,
        next:
          next === null || nextUser === null
            ? null
            : { name: nextUser.username, at: next.at.toISOString() },
        staying,
      });
    }
  }
  return out;
}

export function farewellRoutes(app: FastifyInstance, deps: FarewellsDeps): void {
  app.withTypeProvider<TypeBoxTypeProvider>().get(
    '/api/channel-links/farewells',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'The farewell each linked private chat should show now (notifications design 5.8): ' +
          'once the farm needs nothing more from the chat’s person that day. It is due ' +
          '`visitNoticeDelayMin` after the last work at the location during their stretch of ' +
          'presence, with no call live there, when the next visit falls after they leave (their ' +
          'own tolerance counted) or none is planned, and only for the person’s last stretch of the ' +
          'local day: none before a break. It waits while a spool will likely run out during ' +
          'their shift. It says what waits for a person until the next one ' +
          'comes, what prints on, who comes next and who stays on. One per person, location and ' +
          'stretch (`stretchFrom`); a channel sends it once and edits it while it is listed. ' +
          'Group chats get none.',
        querystring: Type.Object({ channel: Type.String() }),
        response: { 200: Type.Array(FarewellSchema) },
      },
    },
    async (request) => {
      await deps.visitCalls.refresh();
      return farewells(deps, request.query.channel);
    },
  );
}
