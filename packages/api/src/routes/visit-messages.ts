import { type Static, Type, type TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type Clock,
  DEFAULT_SETTINGS,
  effectiveSettings,
  type FarmRuntime,
  filamentWords,
  LANGUAGES,
  type Language,
  type Location,
  likelyRunoutOf,
  mayPostpone,
  nextNear,
  type Presence,
  type PrinterView,
  type ReadyAction,
  readyEntriesOf,
  runoutAhead,
  type Settings,
  type ShiftResolver,
  type Spool,
  type SpoolLabelSettings,
  type VisitMessageState,
  type VisitPlan,
  zoneOf,
} from '@plastic-barrel/core';
import type {
  AccountRepository,
  ChannelLink,
  ChannelMessage,
  ChannelMessageRepository,
  ChannelRepository,
  ColourRepository,
  EffectRepository,
  NotificationRecord,
  NotificationRepository,
  PrintRunRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { colourNamesOf, spoolColourName } from '../colour-names.ts';
import { fail } from '../errors.ts';
import {
  afterBreak,
  EMPTY_LOOKBACK_MS,
  emptySince,
  type Greeting,
  greetingHead,
  greetingSentAt,
  raisedWhileEmpty,
  stillGreeting,
  stretchAt,
  whileNobodyOf,
} from '../greetings.ts';
import {
  aboutTime,
  mayTell,
  type NamedRunout,
  type PlannedMessage,
  type PlannedMessages,
  plannedFor,
} from '../planned-visits.ts';
import type { PresenceInputs } from '../presence-inputs.ts';
import type { PrintBlocks } from '../print-blocks.ts';
import { REPEAT_OBSTACLES, type RepeatObstacle, type RepeatOutlook } from '../repeat.ts';
import { runoutSettings } from '../runout-settings.ts';
import { DateTime, ErrorBody } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import type { VisitCall, VisitCalls } from '../visit-calls.ts';
import { ActorQuery, ChatParams, linkedChatUser } from './chat-person.ts';
import { groupChatSettings } from './chat-settings.ts';
import { OnMyWaySchema, onMyWayOut, planFor } from './visit.ts';

/** How far back the record is read for a stretch's first message: no stretch is longer. */
const GREETING_LOOKBACK_MS = 24 * 3_600_000;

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
  about: Type.Boolean({
    description:
      'The planned visit counts the change of a spool that will likely run out (`spool_change` ' +
      'of a printer that still prints), so `at` is an estimate, rounded to five minutes.',
  }),
  ring: Type.Boolean({
    description:
      'The chat is called now: a new message with a sound. False: the chat shows the visit ' +
      'without a sound, by editing what it holds.',
  }),
  alreadyRang: Type.Boolean({
    description:
      'The visit is only about paused prints, and the message of a pause already rang this chat ' +
      'or its person: a channel that can send without a sound sends the call so.',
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
  repeatObstacles: Type.Array(
    Type.Object({
      printer: Type.Object({ id: Type.String(), name: Type.String() }),
      reasons: Type.Array(
        Type.Unsafe<RepeatObstacle>({ type: 'string', enum: [...REPEAT_OBSTACLES] }),
      ),
      tools: Type.Optional(
        Type.Array(
          Type.Object({
            tool: Type.Integer({ minimum: 0 }),
            reasons: Type.Array(
              Type.Unsafe<RepeatObstacle>({ type: 'string', enum: [...REPEAT_OBSTACLES] }),
            ),
          }),
          {
            description:
              'The heads the reasons are about, on a printer that keeps a spool per tool; absent ' +
              'when they are about none. `reasons` holds each of them once.',
          },
        ),
      ),
    }),
    {
      description:
        'Printers whose plate waits and where “Cleared, repeat” would not start, for reasons a ' +
        'person can act on before going (notifications design 5.6): `spool_unknown` (no spool ' +
        'known on the printer), `not_on_list` (the plate’s filament profile is not on the list ' +
        'of a printer without tracking), `colour_refused` (the order refuses the colour), `no_version` ' +
        '(the print has no plate version) and `several_tools` (a plate for several tools on a ' +
        'printer that keeps one spool, so a person picks the spools). ' +
        'Passing reasons such as heating, a print block or power are left out.',
    },
  ),
  runouts: Type.Array(
    Type.Object({
      printer: Type.Object({ id: Type.String(), name: Type.String() }),
      at: Type.Union([DateTime, Type.Null()], {
        description:
          'About when, rounded to five minutes; null once that time has passed and the print ' +
          'goes on, so the spool may run out any moment.',
      }),
    }),
    {
      description:
        'Spools of running prints that will likely run out before the planned visit and are not ' +
        'part of it (spool runout warning design), soonest first. Their filament is in `take`. ' +
        'With no visit planned (`at` null) the message is about them alone.',
    },
  ),
  runoutAdvice: Type.Array(
    Type.Object({
      printer: Type.Object({ id: Type.String(), name: Type.String() }),
      advice: Type.Union([Type.Literal('change_now'), Type.Literal('leave_it')]),
      from: DateTime,
      to: DateTime,
      waitsUntil: Type.Union([DateTime, Type.Null()], {
        description:
          'When the visit that would change the spool is done; null when no visit comes within ' +
          'the forecast.',
      }),
    }),
    {
      description:
        'Printers whose plate waits and whose spool may run short in a repeat, with the runout ' +
        'advice (main design 4.5.14, notifications design 5.6): `change_now` says to change the ' +
        'spool before the repeat, or the print stops in the period from `from` to `to` and waits ' +
        'until `waitsUntil`; `leave_it` says the repeat uses the spool up and it runs out in that ' +
        'period. The spool’s filament is in `take` either way.',
    },
  ),
  doneAt: Type.Union([DateTime, Type.Null()]),
  greeting: Type.Union(
    [
      Type.Object({
        head: Type.Union([
          Type.Literal('morning'),
          Type.Literal('afternoon'),
          Type.Literal('evening'),
        ]),
        whileNobody: Type.Array(
          Type.Object({
            kind: Type.String({ description: 'The notification kind, as the centre names it.' }),
            reason: Type.Union([Type.String(), Type.Null()]),
            detail: Type.Union([Type.String(), Type.Null()], {
              description: 'Klipper’s own words for a stop; null for most.',
            }),
            printers: Type.Array(Type.String(), {
              description: 'The printers it struck, by name.',
            }),
            at: DateTime,
          }),
          {
            description:
              'What went to nobody while nobody was on site and is still open, joined by cause, ' +
              'oldest first; empty when someone was on site before the stretch.',
          },
        ),
        nothingHappened: Type.Boolean({
          description: 'The location was empty before the stretch and nothing went to nobody.',
        }),
      }),
      Type.Null(),
    ],
    {
      description:
        'The greeting of the first visit message of the person’s stretch of presence at the ' +
        'location (notifications design 5.8): the part of the day by local time when the ' +
        'stretch began, and what happened while nobody was there. Null otherwise, in a group ' +
        'chat, and in a stretch after a break.',
    },
  ),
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
  presenceInputs: Pick<PresenceInputs, 'presenceFor' | 'recentPresence' | 'recentBreaks'>;
  notifications: Pick<NotificationRepository, 'heldOpen' | 'heldBetween'>;
  channelRecord: Pick<ChannelMessageRepository, 'sentSince'>;
  onSite: ShiftResolver;
  visitCalls: VisitCalls;
  colours: Pick<ColourRepository, 'listNamed' | 'namedFilaments'>;
  effects: Pick<EffectRepository, 'list'>;
  /** The temperature the farm heats a printer's nozzle to for a visit; null when it heats none. */
  heating?: (printerId: string) => number | null;
  /** What a repeat of the printer's last print would meet now; null while repeats cannot tell. */
  repeatOutlook?: (printerId: string) => Promise<RepeatOutlook | null>;
}

/**
 * A location's plan with the values in force there (plan R9), as the call and the feed use it. With
 * `runouts` it counts the spools that will likely run out, which only the message of the planned
 * visit does: nobody is called for them.
 */
export async function planInForce(
  deps: Pick<VisitMessagesDeps, 'farm' | 'settings' | 'blocks'> & {
    presenceInputs: Pick<PresenceInputs, 'presenceFor'>;
  },
  locationId: string,
  now: Date,
  runouts = false,
): Promise<{ plan: VisitPlan; settings: Settings }> {
  const settings = effectiveSettings(await deps.settings.farm(), {});
  const { inForce } = await deps.presenceInputs.presenceFor(locationId, now);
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
    runouts,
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
  repeat: RepeatLines;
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
  const bring = await bringOf(deps, views, printers, [], settings);
  return { call, plan, settings, printers, next, postponable, ...bring };
}

/** The spool a person changes at a printer: that of the head that runs out while it prints. */
function spoolToChange(view: PrinterView | undefined): Spool | null {
  if (view === undefined) return null;
  const tool = likelyRunoutOf(view) === null ? null : (view.spoolRunout?.likely?.tool ?? null);
  const head = tool === null ? undefined : view.tools?.find((one) => one.tool === tool);
  return head?.spool ?? view.spool;
}

/** What a message says of its printers and `runouts`: the repeat lines and what to bring. */
async function bringOf(
  deps: VisitMessagesDeps,
  views: readonly PrinterView[],
  printers: ReadonlyArray<{ id: string; name: string; action: ReadyAction }>,
  runouts: readonly NamedRunout[],
  settings: Settings,
): Promise<Pick<LocationContent, 'take' | 'repeat'>> {
  const repeatOutlook = deps.repeatOutlook;
  const outlooks = new Map<string, RepeatOutlook | null>(
    repeatOutlook === undefined
      ? []
      : await Promise.all(
          printers
            .filter((printer) => printer.action === 'clear')
            .map(async (printer) => [printer.id, await repeatOutlook(printer.id)] as const),
        ),
  );
  const repeat = repeatLinesOf(printers, outlooks);
  // A spool that may run short is brought either way (5.6), beside the spools to change.
  const short = new Set(repeat.runoutAdvice.map((line) => line.printer.id));
  const changes = new Set([
    ...printers
      .filter((printer) => printer.action === 'spool_change' || short.has(printer.id))
      .map((printer) => printer.id),
    ...runouts.map((runout) => runout.printer.id),
  ]);
  const spools = [...changes].flatMap(
    (id) => spoolToChange(views.find((view) => view.id === id)) ?? [],
  );
  const take =
    spools.length === 0
      ? []
      : takeOf(
          spools,
          await colourNamesOf(deps.colours, deps.effects, settings.language),
          settings,
        );
  return { take, repeat };
}

/** A planned message with what to bring for it. */
type PlannedContent = PlannedMessage & Pick<LocationContent, 'take' | 'repeat'>;

/**
 * What a location's chats may be told of its planned visit (spool runout warning design): the visit
 * to the plates, with the spools that likely run out before it, and the visit that takes those
 * spools too. A spool that outlived its likely time is in neither visit, or it would hold the plates
 * back; both name it.
 */
async function plannedOf(
  deps: VisitMessagesDeps,
  locationId: string,
  content: LocationContent,
  now: Date,
): Promise<PlannedMessages<PlannedContent>> {
  const { settings } = content;
  const views = deps.farm.views().filter((view) => view.location.id === locationId);
  const runouts = views
    .flatMap((view): NamedRunout[] => {
      const at = likelyRunoutOf(view);
      return at === null ? [] : [{ printer: { id: view.id, name: view.name }, at }];
    })
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  const due = runouts.filter((runout) => runout.at <= now);
  const messageOf = async (plan: VisitPlan, inVisit: boolean): Promise<PlannedContent | null> => {
    const visit = plan.next;
    const at = visit?.shouldGoAt ?? null;
    if (visit === null || at === null) return null;
    const printers = visit.printers.map(({ printer, action }) => ({
      id: printer.id,
      name: printer.name,
      action,
    }));
    const taken = inVisit
      ? visit.printers.flatMap(({ printer }) => runoutAhead(printer, now) ?? [])
      : [];
    const named = inVisit ? due : runouts.filter((runout) => runout.at < at);
    const times = [...taken, ...named.map((runout) => runout.at)];
    return {
      at,
      about: taken.length > 0,
      printers,
      runouts: named,
      soonest: times.length === 0 ? null : new Date(Math.min(...times.map(Number))),
      onSiteThen: await deps.onSite(locationId, at),
      ...(await bringOf(deps, views, printers, named, settings)),
    };
  };
  const withRunouts =
    runouts.length === due.length
      ? null
      : await messageOf((await planInForce(deps, locationId, now, true)).plan, true);
  return {
    plates: await messageOf(content.plan, false),
    withRunouts,
    runoutsOnly:
      due.length === 0
        ? null
        : {
            at: null,
            about: false,
            printers: [],
            runouts: due,
            soonest: due[0]?.at ?? null,
            onSiteThen: [],
            ...(await bringOf(deps, views, [], due, settings)),
          },
  };
}

/** What a visit message says about "Cleared, repeat" (notifications design 5.6, plan R20). */
export interface RepeatLines {
  repeatObstacles: Array<{
    printer: { id: string; name: string };
    reasons: RepeatObstacle[];
    tools?: NonNullable<RepeatOutlook['tools']>;
  }>;
  runoutAdvice: Array<{
    printer: { id: string; name: string };
    advice: 'change_now' | 'leave_it';
    from: Date;
    to: Date;
    waitsUntil: Date | null;
  }>;
}

/**
 * The repeat lines of a visit's printers, from what a repeat of each would meet. Only a printer
 * whose plate waits to be cleared can repeat. A printer stops at its earliest runout, and it is to
 * change the spool first when any of its runouts says so.
 */
export function repeatLinesOf(
  printers: ReadonlyArray<{ id: string; name: string; action: ReadyAction }>,
  outlooks: ReadonlyMap<string, RepeatOutlook | null>,
): RepeatLines {
  const lines: RepeatLines = { repeatObstacles: [], runoutAdvice: [] };
  for (const { id, name, action } of printers) {
    const outlook = outlooks.get(id) ?? null;
    if (action !== 'clear' || outlook === null) continue;
    if (outlook.obstacles.length > 0) {
      lines.repeatObstacles.push({
        printer: { id, name },
        reasons: outlook.obstacles,
        ...(outlook.tools === undefined ? {} : { tools: outlook.tools }),
      });
    }
    const advised = outlook.runouts.filter((runout) => runout.advice !== 'none');
    const first = advised.toSorted((a, b) => a.from.getTime() - b.from.getTime())[0];
    if (first === undefined) continue;
    lines.runoutAdvice.push({
      printer: { id, name },
      advice: advised.some((runout) => runout.advice === 'change_now') ? 'change_now' : 'leave_it',
      from: first.from,
      to: first.to,
      waitsUntil: first.swapAt,
    });
  }
  return lines;
}

/**
 * What to bring for the spools that run out: each filament in words, as the first line of its spool
 * label with its maker (spool label design), with how many spools.
 */
export function takeOf(
  spools: readonly Spool[],
  names: ReadonlyMap<string, string>,
  settings: SpoolLabelSettings = DEFAULT_SETTINGS,
): Array<{ filament: string; spools: number }> {
  const filaments = new Map<string, number>();
  for (const spool of spools) {
    const filament = filamentWords(
      { ...spool, colourName: spoolColourName(spool, names) },
      settings,
    );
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
  /** What to tell of the planned visit where no call is live and clearing is not on hold. */
  const plannedMessages = new Map<string, PlannedMessages<PlannedContent>>();
  for (const location of locations) {
    onSite.set(location.id, await deps.onSite(location.id, now));
    const content = contents.get(location.id) as LocationContent;
    if (deps.farm.hold() !== null || (content.call !== null && content.call.doneAt === null)) {
      continue;
    }
    plannedMessages.set(location.id, await plannedOf(deps, location.id, content, now));
  }
  const runoutChoice = await runoutSettings(
    deps.settings,
    locations.map((location) => location.id),
  );
  const greetings = new GreetingReader(deps, channel, now, farmSettings.timeZone);
  const out: VisitMessageOut[] = [];
  for (const link of await deps.channels.listLinks(channel)) {
    if (!link.notify) continue;
    const group = link.chatKind === 'group';
    // A group goes by the roles of whoever linked it, also once that person is blocked.
    const permissions = group
      ? await deps.accounts.rolePermissions(link.userId)
      : ((await deps.accounts.getUser(link.userId))?.permissions ?? []);
    if (!permissions.includes('printers.view') || !permissions.includes('notifications.view')) {
      continue;
    }
    // A group that follows a location hears of its visits only (group chat location spec 4).
    const followed = group ? groupChatSettings(link.settings).locationId : null;
    const settings = group ? farmSettings : await deps.settings.effective(link.userId);
    const canAnswer = group || permissions.includes('printers.operate');
    for (const location of locations) {
      if (followed !== null && followed !== location.id) continue;
      const content = contents.get(location.id) as LocationContent;
      const { call } = content;
      const way = deps.farm.onMyWay(location.id);
      const you = !group && way !== null && way.userId === link.userId;
      const onSiteNow = (onSite.get(location.id) ?? []).includes(link.userId);
      const present = group || onSiteNow || deps.visitCalls.called(call, link.userId) || you;
      if (!present) continue;
      const greeting =
        group || !onSiteNow
          ? null
          : await greetings.of(link, location, settings.visitToleranceMin, call?.doneAt ?? null);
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
        ...content.repeat,
        about: false,
        runouts: [] as VisitMessageOut['runouts'],
        printers: [] as VisitMessageOut['printers'],
        next: null as VisitMessageOut['next'],
        doneAt: null as Date | null,
        greeting: null as Greeting | null,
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
            alreadyRang: false,
            noNeedToGo: false,
            buttons: [],
            doneAt: call.doneAt,
            ...call.outcome,
          });
        }
        // A planned visit is for the people who will be there for it: on shift now and still on
        // shift at its time. Being called for the visit before it does not count (F204).
        const messages = plannedMessages.get(location.id);
        const userId = group ? null : link.userId;
        const suited =
          messages === undefined
            ? null
            : plannedFor(messages, {
                notice:
                  messages.withRunouts === null
                    ? 'visit'
                    : (await runoutChoice(location.id, userId)).notice,
                userId,
                onSite: onSiteNow,
                answers: you,
              });
        // The greeting shows the next visit at once, without waiting for the notice's delay, when
        // the person will be there for it.
        const workAt = deps.farm.lastWorkAt(location.id);
        const planned =
          suited !== null &&
          (greeting !== null || mayTell(suited, workAt, settings.visitNoticeDelayMin, now))
            ? suited
            : null;
        // A greeting with nothing after it is not sent: with no visit and nothing that went to
        // nobody, the person hears nothing, and the greeting waits for a message that carries
        // something (no-empty-greeting spec).
        if (planned !== null || (greeting !== null && greeting.whileNobody.length > 0)) {
          out.push({
            ...base,
            callId: null,
            state: 'planned',
            at: null,
            ring: false,
            alreadyRang: false,
            noNeedToGo: false,
            buttons: [],
            greeting,
            ...(planned === null ? {} : await plannedOut(deps, planned, now)),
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
        alreadyRang: group
          ? deps.visitCalls.heardInGroup(call, link.channel, link.address)
          : deps.visitCalls.heard(call, link.userId),
        noNeedToGo:
          !group &&
          state === 'on_the_way' &&
          !you &&
          !declined &&
          deps.visitCalls.called(call, link.userId),
        buttons,
        printers: await printersOut(deps, content.printers, buttons.includes('clear')),
        next: content.next,
        greeting,
      });
    }
  }
  return out;
}

/**
 * Works out the greeting of each private chat (notifications design 5.8), reading the presence,
 * the record of sent messages and the held notifications once per feed, when a chat first needs
 * them.
 */
class GreetingReader {
  readonly #deps: VisitMessagesDeps;
  readonly #channel: string;
  readonly #now: Date;
  readonly #farmZone: string;
  #read: Promise<{
    presence: Presence[];
    breaks: Presence[];
    messages: ChannelMessage[];
    held: NotificationRecord[];
    raised: NotificationRecord[];
  }> | null = null;

  constructor(deps: VisitMessagesDeps, channel: string, now: Date, farmZone: string) {
    this.#deps = deps;
    this.#channel = channel;
    this.#now = now;
    this.#farmZone = farmZone;
  }

  /** `callDoneAt`: when the location's call finished; null while it is live or without one. */
  async of(
    link: ChannelLink,
    location: Location,
    toleranceMin: number,
    callDoneAt: Date | null,
  ): Promise<Greeting | null> {
    const deps = this.#deps;
    this.#read ??= (async () => ({
      presence: await deps.presenceInputs.recentPresence(),
      breaks: await deps.presenceInputs.recentBreaks(),
      messages: await deps.channelRecord.sentSince(
        this.#channel,
        new Date(this.#now.getTime() - GREETING_LOOKBACK_MS),
      ),
      held: await deps.notifications.heldOpen(this.#now),
      raised: await deps.notifications.heldBetween(
        new Date(this.#now.getTime() - EMPTY_LOOKBACK_MS),
        this.#now,
      ),
    }))();
    const { presence, breaks, messages, held, raised } = await this.#read;
    const stretch = stretchAt(presence, link.userId, location.id, this.#now, toleranceMin * 60);
    if (stretch === null || afterBreak(stretch, breaks)) return null;
    const since = messages.filter(
      (message) => message.address === link.address && message.sentAt >= stretch.from,
    );
    // A call that finished in the stretch had the greeting while it was live; the record may not
    // say it is done yet.
    const greeted = callDoneAt !== null && callDoneAt >= stretch.from;
    if (greeted || !stillGreeting(since, location.id)) return null;
    const before = new Date(stretch.from.getTime() - 1000);
    const others = (await deps.onSite(location.id, before)).filter((id) => id !== link.userId);
    const printers = new Map(
      deps.farm.views().map((view) => [view.id, { name: view.name, locationId: view.location.id }]),
    );
    const whileNobody =
      others.length > 0
        ? []
        : whileNobodyOf(
            held.filter((notification) => notification.createdAt < stretch.from),
            printers,
            location.id,
          );
    const happened = raisedWhileEmpty(
      raised,
      printers,
      location.id,
      emptySince(presence, stretch),
      stretch.from,
    );
    return {
      head: greetingHead(
        greetingSentAt(since, location.id) ?? this.#now,
        zoneOf(location, this.#farmZone),
      ),
      whileNobody,
      nothingHappened: others.length === 0 && whileNobody.length === 0 && !happened,
    };
  }
}

/** What the feed says of a planned message, its likely times rounded. */
async function plannedOut(deps: VisitMessagesDeps, planned: PlannedContent, now: Date) {
  const { at, about } = planned;
  return {
    at: at !== null && about ? aboutTime(at) : at,
    about,
    printers: await printersOut(deps, planned.printers, false),
    runouts: planned.runouts.map((runout) => ({
      printer: runout.printer,
      at: runout.at <= now ? null : aboutTime(runout.at, at ?? undefined),
    })),
    take: planned.take,
    ...planned.repeat,
  };
}

async function printersOut(
  deps: VisitMessagesDeps,
  printers: PlannedMessage['printers'],
  withRuns: boolean,
): Promise<VisitMessageOut['printers']> {
  const out: VisitMessageOut['printers'] = [];
  for (const printer of printers) {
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
          'and will still be on site at the visit’s time. Whether a spool that will likely run out ' +
          'counts as a reason for that visit or is named beside it follows `spoolRunoutNotice`; ' +
          'such a runout never calls anyone. `ring` says the chat is called now; a channel sends a new message with a ' +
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
