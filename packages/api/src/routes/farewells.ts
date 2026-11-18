import { type Static, Type, type TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type Clock,
  effectiveSettings,
  type FarmRuntime,
  LANGUAGES,
  type Language,
  readyEntriesOf,
  type ShiftResolver,
} from '@plastic-barrel/core';
import type { AccountRepository, ChannelRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import { farewellDue, nextArrival, overnightOf } from '../farewells.ts';
import { stretchAt } from '../greetings.ts';
import type { PrintBlocks } from '../print-blocks.ts';
import type { SchedulerInputs } from '../scheduler-input.ts';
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
    { description: 'Who comes next and when; null when nobody is expected.' },
  ),
});
export type FarewellOut = Static<typeof FarewellSchema>;

export interface FarewellsDeps {
  farm: FarmRuntime;
  clock: Clock;
  settings: SettingsService;
  channels: ChannelRepository;
  accounts: AccountRepository;
  blocks: Pick<PrintBlocks, 'inForce'>;
  schedulerInputs: Pick<SchedulerInputs, 'presenceFor' | 'recentPresence'>;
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
}

/**
 * The farewell each linked private chat should show now (notifications design 5.8, plan R35): to a
 * person on shift once the farm needs nothing more from them that day.
 */
export async function farewells(deps: FarewellsDeps, channel: string): Promise<FarewellOut[]> {
  const now = deps.clock.now();
  const locations = deps.farm.locations();
  const farmSettings = effectiveSettings(await deps.settings.farm(), {});
  const presence = await deps.schedulerInputs.recentPresence();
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
    states.set(location.id, {
      onSite: await deps.onSite(location.id, now),
      visitAt,
      onShiftAtVisit: visitAt === null ? [] : await deps.onSite(location.id, visitAt),
      callLive: (call !== null && call.doneAt === null) || deps.farm.onMyWay(location.id) !== null,
      workAt: deps.farm.lastWorkAt(location.id),
      ready: ready.map((entry) => ({ id: entry.id, readyAt: entry.readyAt })),
      names: new Map(views.map((view) => [view.id, view.name])),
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
      if (stretch === null) continue;
      const due = farewellDue({
        stretch,
        workAt: state.workAt,
        delayS: settings.visitNoticeDelayMin * 60,
        now,
        visitAt: state.visitAt,
        onShiftAtVisit: state.onShiftAtVisit.includes(link.userId),
        callLive: state.callLive,
      });
      if (!due) continue;
      const next = nextArrival(presence, location.id, stretch);
      // Someone who stays on is there: nothing waits for nobody.
      const overnight =
        next !== null && next.at <= stretch.to
          ? { waits: [], printing: [] }
          : overnightOf(state.ready, state.names, next?.at ?? null);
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
          readyAt: wait.readyAt.toISOString(),
          until: wait.until,
        })),
        printing: overnight.printing,
        next:
          next === null || nextUser === null
            ? null
            : { name: nextUser.username, at: next.at.toISOString() },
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
          'own tolerance counted) or none is planned. It says what waits for a person until the ' +
          'next one comes, what prints on, and who comes next. One per person, location and ' +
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
