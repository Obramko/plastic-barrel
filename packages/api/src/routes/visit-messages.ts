import { type Static, Type, type TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type Clock,
  effectiveSettings,
  type FarmRuntime,
  LANGUAGES,
  type Language,
  mayPostpone,
  nextNear,
  type ReadyAction,
  readyEntriesOf,
  type Settings,
  type ShiftResolver,
  type Spool,
  type VisitMessageState,
  type VisitPlan,
} from '@plastic-barrel/core';
import type {
  AccountRepository,
  ChannelRepository,
  ColourRepository,
  PrintRunRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { colourNamesOf, spoolWords } from '../colour-names.ts';
import { fail } from '../errors.ts';
import type { PrintBlocks } from '../print-blocks.ts';
import type { SchedulerInputs } from '../scheduler-input.ts';
import { DateTime, ErrorBody } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import type { VisitCall, VisitCalls } from '../visit-calls.ts';
import { ActorQuery, ChatParams, linkedChatUser } from './chat-person.ts';
import { OnMyWaySchema, onMyWayOut, planFor } from './visit.ts';

/** The buttons a visit message can carry (notifications design 5.1, 5.3, plan R11). */
export const VISIT_BUTTONS = [
  'going',
  'not_going',
  'postpone',
  'going_now',
  'decline',
  'clear',
] as const;
export type VisitButton = (typeof VISIT_BUTTONS)[number];

const PrinterOut = Type.Object({
  id: Type.String(),
  name: Type.String(),
  action: Type.Union([
    Type.Literal('clear'),
    Type.Literal('spool_change'),
    Type.Literal('check'),
    Type.Literal('look'),
  ]),
  runId: Type.Union([Type.String(), Type.Null()], {
    description:
      'The run whose plate waits to be cleared, for the clearing buttons of the person on the way; ' +
      'null otherwise.',
  }),
  nozzleC: Type.Union([Type.Integer(), Type.Null()], {
    description:
      'The temperature the farm heats this paused printer’s nozzle to for the person on the way ' +
      '(`visitNozzleHeat`), in °C; null when it heats none.',
  }),
});

const VisitMessageSchema = Type.Object({
  channel: Type.String(),
  address: Type.String(),
  chatKind: Type.Union([Type.Literal('private'), Type.Literal('group')]),
  language: Type.Unsafe<Language>({ type: 'string', enum: [...LANGUAGES] }),
  timeZone: Type.String(),
  location: Type.Object({ id: Type.String(), name: Type.String() }),
  severalLocations: Type.Boolean(),
  callId: Type.Union([Type.String(), Type.Null()], {
    description:
      'The call this message is about, stable while it lasts; null for a planned visit, whose ' +
      'message becomes the call’s once it calls.',
  }),
  state: Type.Union([
    Type.Literal('planned'),
    Type.Literal('time_to_go'),
    Type.Literal('on_the_way'),
    Type.Literal('postponed'),
    Type.Literal('done'),
    Type.Literal('nobody_going'),
  ]),
  at: Type.Union([DateTime, Type.Null()], {
    description:
      'The planned visit’s time, or for a postponed visit when its person is called again; null ' +
      'otherwise.',
  }),
  ring: Type.Boolean({
    description:
      'The chat is called now: a new message with a sound. False: the chat shows the visit ' +
      'without a sound, by editing what it holds.',
  }),
  noNeedToGo: Type.Boolean({
    description:
      'The chat’s person was called, did not decline, and someone else answered: one new ' +
      'message with a sound says so (notifications design 5.5).',
  }),
  you: Type.Boolean({ description: 'The chat’s person is the one who answered.' }),
  printers: Type.Array(PrinterOut, { description: 'The visit’s printers, in walk order.' }),
  next: Type.Union(
    [
      Type.Object({
        at: DateTime,
        printers: Type.Array(Type.Object({ id: Type.String(), name: Type.String() })),
      }),
      Type.Null(),
    ],
    { description: 'A printer that becomes ready soon after the call (5.3).' },
  ),
  onMyWay: Type.Union([OnMyWaySchema, Type.Null()]),
  buttons: Type.Array(
    Type.Union([
      Type.Literal('going'),
      Type.Literal('not_going'),
      Type.Literal('postpone'),
      Type.Literal('going_now'),
      Type.Literal('decline'),
      Type.Literal('clear'),
    ]),
  ),
  take: Type.Array(
    Type.Object({
      filament: Type.String({
        description:
          'The filament in words that need no translation: the material and the farm’s name for ' +
          'the colour (`PETG, black`), or the material alone when the colour has no name; never ' +
          'a colour code.',
      }),
      spools: Type.Integer(),
    }),
    {
      description: 'What to bring: the filament of each printer waiting for a spool, with a count.',
    },
  ),
  doneAt: Type.Union([DateTime, Type.Null()]),
  cleared: Type.Integer({
    description: 'For a done visit, how many printers had their plate cleared during it.',
  }),
  spoolsReplaced: Type.Integer({
    description: 'For a done visit, how many printers had their spool replaced during it.',
  }),
  checked: Type.Integer({
    description: 'For a done visit, how many printers had their check confirmed during it.',
  }),
  resumed: Type.Integer({
    description:
      'For a done visit, how many printers with no action recorded printed again when it ' +
      'ended, such as a print that went on after a runout. A printer that stopped waiting any ' +
      'other way counts in none of these four.',
  }),
});
export type VisitMessageOut = Static<typeof VisitMessageSchema>;

export interface VisitMessagesDeps {
  farm: FarmRuntime;
  clock: Clock;
  settings: SettingsService;
  channels: ChannelRepository;
  accounts: AccountRepository;
  runs: Pick<PrintRunRepository, 'waitingRun'>;
  blocks: Pick<PrintBlocks, 'inForce'>;
  schedulerInputs: Pick<SchedulerInputs, 'presenceFor'>;
  onSite: ShiftResolver;
  visitCalls: VisitCalls;
  colours: Pick<ColourRepository, 'listNamed' | 'namedFilaments'>;
  /** The temperature the farm heats a printer's nozzle to for a visit; null when it heats none. */
  heating?: (printerId: string) => number | null;
}

/** A location's plan with the values in force there (plan R9), as the call and the feed use it. */
export async function planInForce(
  deps: Pick<VisitMessagesDeps, 'farm' | 'settings' | 'blocks' | 'schedulerInputs'>,
  locationId: string,
  now: Date,
): Promise<{ plan: VisitPlan; settings: Settings }> {
  const settings = effectiveSettings(await deps.settings.farm(), {});
  const { inForce } = await deps.schedulerInputs.presenceFor(locationId, now);
  const plan = planFor(
    deps.farm,
    now,
    {
      ...settings,
      visitToleranceMin: inForce.toleranceS / 60,
      visitIntervalMin: inForce.intervalS / 60,
      visitIdleAllowance: inForce.idleAllowance,
      clearMinS: inForce.clearMinS,
    },
    locationId,
    deps.blocks.inForce(),
  );
  return { plan, settings: { ...settings, visitIntervalMin: inForce.intervalS / 60 } };
}

/** What a location's visit message says, the same for every chat (notifications design 5.6). */
interface LocationContent {
  call: VisitCall | null;
  plan: VisitPlan;
  settings: Settings;
  printers: Array<{ id: string; name: string; action: ReadyAction; readyAt: Date }>;
  next: { at: Date; printers: Array<{ id: string; name: string }> } | null;
  postponable: boolean;
  take: Array<{ filament: string; spools: number }>;
}

async function contentOf(
  deps: VisitMessagesDeps,
  locationId: string,
  now: Date,
): Promise<LocationContent> {
  const { plan, settings } = await planInForce(deps, locationId, now);
  const call = deps.visitCalls.current(locationId);
  const views = deps.farm.views().filter((view) => view.location.id === locationId);
  const { ready } = readyEntriesOf(views, now, {
    blocks: deps.blocks.inForce(),
    blockedPrintsCall: settings.blockedPrintsCall === 'on',
  });
  const name = (id: string) => views.find((view) => view.id === id)?.name ?? '';
  const planned = [...(plan.next?.printers ?? [])];
  const ids =
    call !== null && call.doneAt === null
      ? call.printerIds
      : planned.map((entry) => entry.printer.id);
  const printers = ids.map((id) => {
    const entry =
      ready.find((candidate) => candidate.id === id) ??
      planned.find((candidate) => candidate.printer.id === id);
    const readyAt = entry === undefined ? now : entry.readyAt;
    const action: ReadyAction = entry === undefined ? 'clear' : entry.action;
    return { id, name: name(id), action, readyAt };
  });
  let next: LocationContent['next'] = null;
  let postponable = false;
  if (call !== null && call.doneAt === null) {
    const near = nextNear(plan, call.calledAt, settings.visitNextNearMin * 60, call.printerIds);
    if (near !== null && settings.visitNextNearMin > 0) {
      next = { at: near.at, printers: near.printerIds.map((id) => ({ id, name: name(id) })) };
      const oldest = printers.reduce<Date>(
        (min, printer) => (printer.readyAt < min ? printer.readyAt : min),
        now,
      );
      postponable = mayPostpone(oldest, now, settings.visitIntervalMin * 60);
    }
  }
  const spools = printers.flatMap((printer) => {
    if (printer.action !== 'spool_change') return [];
    const spool = views.find((view) => view.id === printer.id)?.spool ?? null;
    return spool === null ? [] : [spool];
  });
  const take = spools.length === 0 ? [] : takeOf(spools, await colourNamesOf(deps.colours));
  return {
    call,
    plan,
    settings,
    printers,
    next,
    postponable,
    take,
  };
}

/** What to bring for the spools that run out: each filament in words, with how many spools. */
export function takeOf(
  spools: readonly Spool[],
  names: ReadonlyMap<string, string>,
): Array<{ filament: string; spools: number }> {
  const filaments = new Map<string, number>();
  for (const spool of spools) {
    const filament = spoolWords(spool, names);
    filaments.set(filament, (filaments.get(filament) ?? 0) + 1);
  }
  return [...filaments].map(([filament, count]) => ({ filament, spools: count }));
}

/** The state of a chat's message about a call, from the call and the answer. */
function stateOf(call: VisitCall, way: ReturnType<FarmRuntime['onMyWay']>): VisitMessageState {
  if (call.doneAt !== null) return 'done';
  if (way?.kind === 'postponed') return 'postponed';
  if (way !== null) return 'on_the_way';
  return call.nobodyGoing ? 'nobody_going' : 'time_to_go';
}

/** Every visit message each linked chat of a channel should show now (notifications plan R1). */
export async function visitMessages(
  deps: VisitMessagesDeps,
  channel: string,
): Promise<VisitMessageOut[]> {
  const now = deps.clock.now();
  const locations = deps.farm.locations();
  const farmSettings = effectiveSettings(await deps.settings.farm(), {});
  const contents = new Map<string, LocationContent>();
  for (const location of locations) {
    contents.set(location.id, await contentOf(deps, location.id, now));
  }
  const onSite = new Map<string, string[]>();
  /** Who is still on shift when the location's planned visit is due (F204). */
  const onSiteAtVisit = new Map<string, string[]>();
  for (const location of locations) {
    onSite.set(location.id, await deps.onSite(location.id, now));
    const visitAt = (contents.get(location.id) as LocationContent).plan.next?.shouldGoAt ?? null;
    onSiteAtVisit.set(location.id, visitAt === null ? [] : await deps.onSite(location.id, visitAt));
  }
  const out: VisitMessageOut[] = [];
  for (const link of await deps.channels.listLinks(channel)) {
    if (!link.notify) continue;
    const user = await deps.accounts.getUser(link.userId);
    if (
      user === null ||
      !user.permissions.includes('printers.view') ||
      !user.permissions.includes('notifications.view')
    ) {
      continue;
    }
    const group = link.chatKind === 'group';
    const settings = group ? farmSettings : await deps.settings.effective(link.userId);
    const canAnswer = group || user.permissions.includes('printers.operate');
    for (const location of locations) {
      const content = contents.get(location.id) as LocationContent;
      const { call } = content;
      const way = deps.farm.onMyWay(location.id);
      const you = !group && way !== null && way.userId === link.userId;
      const onSiteNow = (onSite.get(location.id) ?? []).includes(link.userId);
      const present = group || onSiteNow || deps.visitCalls.called(call, link.userId) || you;
      // A planned visit is for the people who will be there for it: on shift now and still on shift
      // at its time. Being called for the visit before it does not count (F204).
      const hearsOfPlanned =
        group || you || (onSiteNow && (onSiteAtVisit.get(location.id) ?? []).includes(link.userId));
      if (!present) continue;
      const base = {
        channel: link.channel,
        address: link.address,
        chatKind: link.chatKind,
        language: settings.language,
        timeZone: settings.timeZone,
        location: { id: location.id, name: location.name },
        severalLocations: locations.length > 1,
        onMyWay: onMyWayOut(way),
        you,
        take: content.take,
        printers: [] as VisitMessageOut['printers'],
        next: null as VisitMessageOut['next'],
        doneAt: null as Date | null,
        cleared: 0,
        spoolsReplaced: 0,
        checked: 0,
        resumed: 0,
      };
      if (call === null || call.doneAt !== null) {
        if (call !== null) {
          out.push({
            ...base,
            callId: call.id,
            state: 'done',
            at: null,
            ring: false,
            noNeedToGo: false,
            buttons: [],
            doneAt: call.doneAt,
            ...call.outcome,
          });
        }
        const planned = plannedVisit(deps, content, location.id, settings, now);
        if (planned !== null && hearsOfPlanned) {
          out.push({
            ...base,
            callId: null,
            state: 'planned',
            at: planned,
            ring: false,
            noNeedToGo: false,
            buttons: [],
            printers: await printersOut(deps, content, false),
          });
        }
        continue;
      }
      const state = stateOf(call, way);
      const declined = !group && call.declined.includes(link.userId);
      const buttons: VisitButton[] = [];
      if (canAnswer) {
        if (state === 'time_to_go') {
          buttons.push('going');
          if (content.postponable) buttons.push('postpone');
          if (!group && !declined) buttons.push('decline');
        } else if (state === 'nobody_going') {
          buttons.push('going');
        } else if (state === 'on_the_way' && you) {
          buttons.push('clear', 'not_going');
        } else if (state === 'postponed') {
          buttons.push(you ? 'going_now' : 'going');
        }
      }
      out.push({
        ...base,
        callId: call.id,
        state,
        at: state === 'postponed' ? (way?.callAt ?? null) : null,
        ring: state === 'time_to_go' && (group ? true : deps.visitCalls.rings(call, link.userId)),
        noNeedToGo:
          !group &&
          state === 'on_the_way' &&
          !you &&
          !declined &&
          deps.visitCalls.called(call, link.userId),
        buttons,
        printers: await printersOut(deps, content, buttons.includes('clear')),
        next: content.next,
      });
    }
  }
  return out;
}

/**
 * When the planned visit is, once the chat may hear of it: `visitNoticeDelayMin` after the last
 * work at the location (spec 4.8.10); null otherwise, and while clearing is on hold.
 */
function plannedVisit(
  deps: VisitMessagesDeps,
  content: LocationContent,
  locationId: string,
  settings: Settings,
  now: Date,
): Date | null {
  const visit = content.plan.next;
  if (visit === null || visit.shouldGoAt === null || deps.farm.hold() !== null) return null;
  if (settings.visitNoticeDelayMin === 0) return null;
  const workAt = deps.farm.lastWorkAt(locationId);
  if (workAt !== null && workAt.getTime() + settings.visitNoticeDelayMin * 60_000 > now.getTime()) {
    return null;
  }
  return visit.shouldGoAt;
}

async function printersOut(
  deps: VisitMessagesDeps,
  content: LocationContent,
  withRuns: boolean,
): Promise<VisitMessageOut['printers']> {
  const out: VisitMessageOut['printers'] = [];
  for (const printer of content.printers) {
    const run =
      withRuns && printer.action === 'clear' ? await deps.runs.waitingRun(printer.id) : null;
    out.push({
      id: printer.id,
      name: printer.name,
      action: printer.action,
      runId: run?.id ?? null,
      nozzleC: deps.heating?.(printer.id) ?? null,
    });
  }
  return out;
}

const AnswerParams = Type.Object({
  ...ChatParams.properties,
  answer: Type.Union([
    Type.Literal('postpone'),
    Type.Literal('going-now'),
    Type.Literal('decline'),
  ]),
});
const AnswerQuery = Type.Object({
  locationId: Type.Optional(Type.String()),
  ...ActorQuery.properties,
});

export function visitMessageRoutes(app: FastifyInstance, deps: VisitMessagesDeps): void {
  app.withTypeProvider<TypeBoxTypeProvider>().get(
    '/api/channel-links/visit-messages',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'The one message about a visit each linked chat of a channel should show now ' +
          '(notifications design 5): per location, the planned visit once ' +
          '`visitNoticeDelayMin` after the last work there, then the call and its states. A ' +
          'private chat is listed while its person is on site, was called, or answered; a group ' +
          'chat always. A private chat gets the planned visit only while its person is on site ' +
          'and will still be on site at the visit’s time. `ring` says the chat is called now; a channel sends a new message with a ' +
          'sound then and removes the planned one, and edits without a sound otherwise. A finished ' +
          'call stays listed as `done` for two hours. Chats whose user cannot see printers or ' +
          'notifications, and chats with notifications off, are left out.',
        querystring: Type.Object({ channel: Type.String() }),
        response: { 200: Type.Array(VisitMessageSchema) },
      },
    },
    async (request) => {
      await deps.visitCalls.refresh();
      return visitMessages(deps, request.query.channel);
    },
  );

  app.withTypeProvider<TypeBoxTypeProvider>().post(
    '/api/channel-links/:channel/:address/visit/:answer',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'A channel extension answers a visit’s call for a linked chat’s person (needs ' +
          '`printers.operate`): `postpone` is “I’ll go on the next one”, which calls the person ' +
          'again at the next visit’s time and nobody else meanwhile; `going-now` turns it into ' +
          '“I’m going”; `decline` is “Not going”: the person is not called again for this visit, ' +
          'and the next people are called at once when everyone called declined. 409 ' +
          '`no_call` without a call at the location, `cannot_postpone` when no printer follows ' +
          'soon or the oldest plate has waited longer than the minimum interval.',
        params: AnswerParams,
        querystring: AnswerQuery,
        response: {
          204: Type.Null(),
          400: ErrorBody,
          403: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const user = await linkedChatUser(
        deps,
        request.params,
        reply,
        'printers.operate',
        request.query.actor,
      );
      if (user === null) return reply;
      const locationId = await locationOf(deps, request.query.locationId, reply);
      if (locationId === null) return reply;
      const now = deps.clock.now();
      const call = deps.visitCalls.current(locationId);
      if (call === null || call.doneAt !== null) {
        return reply.code(409).send(fail('no_call', 'No visit calls at the location now'));
      }
      const farmSettings = effectiveSettings(await deps.settings.farm(), {});
      const by = { userId: user.userId, username: user.username };
      if (request.params.answer === 'decline') {
        await deps.visitCalls.decline(locationId, user.userId);
      } else if (request.params.answer === 'going-now') {
        await deps.farm.goOnMyWay({
          by,
          forS: farmSettings.onMyWayTimeoutMin * 60,
          locationId,
          via: 'bot',
        });
      } else {
        const content = await contentOf(deps, locationId, now);
        if (content.next === null || !content.postponable) {
          return reply
            .code(409)
            .send(fail('cannot_postpone', 'No visit follows soon enough to put this one off'));
        }
        await deps.farm.goOnMyWay({
          by,
          forS: farmSettings.onMyWayTimeoutMin * 60,
          locationId,
          via: 'bot',
          kind: 'postponed',
          callAt: content.next.at,
        });
      }
      await deps.visitCalls.refresh();
      return reply.code(204).send(null);
    },
  );
}

async function locationOf(
  deps: Pick<VisitMessagesDeps, 'farm'>,
  requested: string | undefined,
  reply: FastifyReply,
): Promise<string | null> {
  const locations = deps.farm.locations();
  if (requested === undefined) {
    const [only] = locations;
    if (locations.length === 1 && only !== undefined) return only.id;
    await reply
      .code(400)
      .send(fail('location_required', 'The farm has several locations; name one'));
    return null;
  }
  if (!locations.some((location) => location.id === requested)) {
    await reply.code(404).send(fail('location_not_found', 'No such location'));
    return null;
  }
  return requested;
}
