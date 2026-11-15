import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type ActionVia,
  type Clock,
  dueReminder,
  effectiveSettings,
  type FarmRuntime,
  LANGUAGES,
  type Language,
  nearMisses,
  nextVisits,
  type OnMyWay,
  onShift,
  type ReadyAction,
  readyEntriesOf,
  type Settings,
  type Span,
  type Visit,
  type VisitPrinter,
  type VisitValues,
} from '@plastic-barrel/core';
import type { AccountRepository, ChannelRepository } from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { narrowFarm, shownBy } from '../kiosk-shows.ts';
import type { PrintBlocks } from '../print-blocks.ts';
import type { SchedulerInputs } from '../scheduler-input.ts';
import { DateTime, ErrorBody } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';

const VisitPrinterSchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  readyAt: Type.Unsafe<Date>({
    type: 'string',
    format: 'date-time',
    description:
      'When the printer needs a person: since when it waits, or when its print ends. With a ' +
      'cooling time (`coolingS` on the printer) a finished plate is ready when cooling ends ' +
      '(`coolingUntil`), and a running print at its end plus the cooling time.',
  }),
  action: Type.Union(
    [
      Type.Literal('clear'),
      Type.Literal('spool_change'),
      Type.Literal('check'),
      Type.Literal('look'),
    ],
    {
      description:
        'What the printer needs from the person. `spool_change` is for a print paused for a ' +
        'runout or a filament change, or with an empty spool; `look` for a print paused for any ' +
        'other reason, or one the farm does not know.',
    },
  ),
});

const VisitSchema = Type.Object({
  canGoAt: Type.Unsafe<Date>({
    type: 'string',
    format: 'date-time',
    description:
      'When a person can go: the last ready time in the visit, or now when every printer in it ' +
      'already waits; earlier by `clearMinS` for each printer ready before the last one, so the ' +
      'last print ends while the person clears the others. Never before now or the first ready ' +
      'time.',
  }),
  shouldGoAt: Type.Union([DateTime, Type.Null()], {
    description:
      'When the person is called, never before `canGoAt` was due nor earlier than `intervalMin` ' +
      'after the previous visit; it stays put once passed. `null` when the visit, with the ones ' +
      'after it, holds no more printers than `idleAllowance`: nobody is called.',
  }),
  printers: Type.Array(VisitPrinterSchema),
});

/** Who is on the way to a location (spec 4.8.6a), as the API sends it. */
export const OnMyWaySchema = Type.Object(
  {
    locationId: Type.String({ description: 'The location they are on the way to.' }),
    userId: Type.Union([Type.String(), Type.Null()], {
      description: 'The person on the way; `null` once their account is deleted.',
    }),
    username: Type.String(),
    since: DateTime,
    until: Type.Unsafe<Date>({
      type: 'string',
      format: 'date-time',
      description:
        'When everyone is reminded again if nobody has confirmed a check or cleared a plate on a ' +
        'printer in service by then.',
    }),
    setBy: Type.Union(
      [
        Type.Object({
          userId: Type.Union([Type.String(), Type.Null()]),
          username: Type.String(),
        }),
        Type.Null(),
      ],
      {
        description:
          'Who answered for the person on the way (`presence.report`); null when they answered ' +
          'themselves.',
      },
    ),
  },
  { description: 'Someone answered “I’m going” to the visit (spec 4.8.6a).' },
);

export interface OnMyWayOut {
  locationId: string;
  userId: string | null;
  username: string;
  since: Date;
  until: Date;
  setBy: { userId: string | null; username: string } | null;
}

export function onMyWayOut(way: OnMyWay | null): OnMyWayOut | null {
  return way === null
    ? null
    : {
        locationId: way.locationId,
        userId: way.userId,
        username: way.username,
        since: way.since,
        until: way.until,
        setBy: way.setBy ?? null,
      };
}

const OnMyWayBody = Type.Object({ onMyWay: Type.Union([OnMyWaySchema, Type.Null()]) });

const NearMissSchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  readyAt: DateTime,
  leavesAt: Type.Unsafe<Date>({
    type: 'string',
    format: 'date-time',
    description: 'When the stretch of presence the printer misses ends: the farm empties.',
  }),
  clearedAt: Type.Union([DateTime, Type.Null()], {
    description:
      'When the next stretch of presence starts, so someone can clear it; `null` when none is ' +
      'known within the next 48 hours.',
  }),
});

export const VisitPlanSchema = Type.Object({
  next: Type.Union([VisitSchema, Type.Null()]),
  after: Type.Union([VisitSchema, Type.Null()]),
  toleranceMin: Type.Integer({ description: 'The caller’s own tolerance, in minutes.' }),
  intervalMin: Type.Integer({ description: 'The caller’s own minimum interval, in minutes.' }),
  idleAllowance: Type.Integer({ description: 'The caller’s own idle allowance.' }),
  clearMinS: Type.Integer({
    description: 'The caller’s own shortest clearing time per printer, in seconds.',
  }),
  inForce: Type.Object(
    {
      toleranceMin: Type.Integer(),
      intervalMin: Type.Integer(),
      idleAllowance: Type.Integer(),
      clearMinS: Type.Integer(),
    },
    {
      description:
        'The values `next` and `after` are planned with: those of the people on shift at the ' +
        'location now, or the farm’s when nobody is.',
    },
  ),
  yours: Type.Union(
    [
      Type.Object({
        canGoAt: DateTime,
        shouldGoAt: Type.Union([DateTime, Type.Null()]),
      }),
      Type.Null(),
    ],
    {
      description:
        'The times of `next` with the caller’s own values, when those values give other times; ' +
        '`null` when they give the same ones. A note for the caller: it changes nothing in the ' +
        'plan.',
    },
  ),
  nearMisses: Type.Array(NearMissSchema, {
    description:
      'The printers that become ready after a stretch of presence ends, by no more than the ' +
      'tolerance in force, with no one there. The visit neither drops them nor moves for them; ' +
      'a client says what staying would save. Empty at a location without presence data.',
  }),
  coolingMin: Type.Integer({
    description:
      'The farm’s cooling time after a print ends, in minutes; 0 for none. A printer’s own or its ' +
      'model’s value takes precedence, and the plan counts each printer with its own ' +
      '(`coolingS` on the printer).',
  }),
  idleWithinAllowance: Type.Array(VisitPrinterSchema),
  blocked: Type.Array(VisitPrinterSchema, {
    description:
      'The printers that wait for a person but are left out of the visits because a print block ' +
      'is in force and the farm setting `blockedPrintsCall` is off; each `readyAt` says since ' +
      'when it waits. Empty without blocks. Once a block ends these printers are ordinary ready ' +
      'printers.',
  }),
  onHold: Type.Boolean({
    description:
      'A clearing hold is in force (`GET /api/hold`): nobody is called, so every `shouldGoAt` is ' +
      '`null`, while `canGoAt` still says when the printers are ready.',
  }),
  lastVisitAt: Type.Union([DateTime, Type.Null()]),
  onMyWay: Type.Union([OnMyWaySchema, Type.Null()], {
    description:
      'Who said they are on their way (`POST /api/visit/on-my-way`), or `null`. It changes no ' +
      'time in the plan; a client says who is coming.',
  }),
});

const LocationRef = Type.Object({ id: Type.String(), name: Type.String() });

/** One plan per location (H4): each location's printers, last visit and person on the way. */
export const VisitPlansSchema = Type.Object({
  locations: Type.Array(Type.Object({ location: LocationRef, plan: VisitPlanSchema })),
});

export interface VisitPlans {
  locations: Array<{ location: { id: string; name: string }; plan: VisitBody }>;
}

export interface VisitBody {
  next: VisitOut | null;
  after: VisitOut | null;
  toleranceMin: number;
  intervalMin: number;
  idleAllowance: number;
  clearMinS: number;
  /** Whose values the plan uses: the people on shift, or the farm's when nobody is. */
  inForce: { toleranceMin: number; intervalMin: number; idleAllowance: number; clearMinS: number };
  /** The viewer's own can-go and should-go times when their values give other ones; null when the same. */
  yours: { canGoAt: Date; shouldGoAt: Date | null } | null;
  nearMisses: NearMissOut[];
  coolingMin: number;
  idleWithinAllowance: VisitPrinterOut[];
  blocked: VisitPrinterOut[];
  onHold: boolean;
  lastVisitAt: Date | null;
  onMyWay: OnMyWayOut | null;
}

/** The settings a visit plan depends on. */
export type VisitSettings = Pick<
  Settings,
  | 'visitToleranceMin'
  | 'visitIntervalMin'
  | 'visitIdleAllowance'
  | 'clearMinS'
  | 'coolingMin'
  | 'blockedPrintsCall'
>;

/** Clients with the same visit settings share one plan. */
export function visitSettingsKey(settings: VisitSettings): string {
  return [
    settings.visitToleranceMin,
    settings.visitIntervalMin,
    settings.visitIdleAllowance,
    settings.clearMinS,
    settings.coolingMin,
    settings.blockedPrintsCall,
  ].join('/');
}

interface VisitPrinterOut {
  id: string;
  name: string;
  readyAt: Date;
  action: ReadyAction;
}

interface NearMissOut {
  id: string;
  name: string;
  readyAt: Date;
  leavesAt: Date;
  clearedAt: Date | null;
}

interface VisitOut {
  canGoAt: Date;
  shouldGoAt: Date | null;
  printers: VisitPrinterOut[];
}

function printersOut(printers: VisitPrinter[]): VisitPrinterOut[] {
  return printers.map(({ printer, readyAt, action }) => ({
    id: printer.id,
    name: printer.name,
    readyAt,
    action,
  }));
}

function visitOut(visit: Visit): VisitOut {
  return {
    canGoAt: visit.canGoAt,
    shouldGoAt: visit.shouldGoAt,
    printers: printersOut(visit.printers),
  };
}

/** The printers under a print block now, with when it ends (`PrintBlocks.inForce`). */
export type VisitBlocks = Record<string, { until: Date | null }>;

type PlannedFarm = Pick<FarmRuntime, 'views' | 'lastVisitAt' | 'hold' | 'onMyWay' | 'locations'>;

/** The next visits of one location: its own printers, counted from its own last visit (H4). */
function planFor(
  farm: PlannedFarm,
  now: Date,
  settings: VisitSettings,
  locationId: string,
  blocks: VisitBlocks,
) {
  const views = farm.views().filter((printer) => printer.location.id === locationId);
  return nextVisits(views, now, {
    toleranceS: settings.visitToleranceMin * 60,
    intervalS: settings.visitIntervalMin * 60,
    lastVisitAt: farm.lastVisitAt(locationId),
    idleAllowance: settings.visitIdleAllowance,
    onHold: farm.hold() !== null,
    clearMinS: settings.clearMinS,
    blocks,
    blockedPrintsCall: settings.blockedPrintsCall === 'on',
  });
}

/** What the next visit of a location knows of presence (`SchedulerInputs.presenceFor`). */
export interface VisitPresence {
  windows: Span[] | null;
  inForce: VisitValues;
}

/** The printers that miss the end of a window by no more than the tolerance in force. */
function nearMissesOut(
  farm: PlannedFarm,
  now: Date,
  settings: VisitSettings,
  locationId: string,
  blocks: VisitBlocks,
  { windows, inForce }: VisitPresence,
): NearMissOut[] {
  if (windows === null) return [];
  const views = farm.views().filter((printer) => printer.location.id === locationId);
  const { ready } = readyEntriesOf(views, now, {
    blocks,
    blockedPrintsCall: settings.blockedPrintsCall === 'on',
  });
  return nearMisses(ready, windows, inForce.toleranceS).map((miss) => ({
    ...miss,
    name: views.find((printer) => printer.id === miss.id)?.name ?? '',
  }));
}

/**
 * A location's next two visits as the API sends them, for `GET /api/visit` and the event stream:
 * planned with the values of the people on shift and blind to the windows (ADR 0017), with what
 * one person's own settings would change as a note.
 */
export function visitPlan(
  farm: PlannedFarm,
  clock: Clock,
  settings: VisitSettings,
  locationId: string,
  blocks: VisitBlocks,
  presence: VisitPresence,
): VisitBody {
  const now = clock.now();
  const lastVisitAt = farm.lastVisitAt(locationId);
  const { inForce } = presence;
  const shift: VisitSettings = {
    ...settings,
    visitToleranceMin: inForce.toleranceS / 60,
    visitIntervalMin: inForce.intervalS / 60,
    visitIdleAllowance: inForce.idleAllowance,
    clearMinS: inForce.clearMinS,
  };
  const plan = planFor(farm, now, shift, locationId, blocks);
  const own =
    visitSettingsKey(shift) === visitSettingsKey(settings)
      ? null
      : planFor(farm, now, settings, locationId, blocks).next;
  const differs =
    own !== null &&
    plan.next !== null &&
    (own.canGoAt.getTime() !== plan.next.canGoAt.getTime() ||
      own.shouldGoAt?.getTime() !== plan.next.shouldGoAt?.getTime());
  return {
    next: plan.next === null ? null : visitOut(plan.next),
    after: plan.after === null ? null : visitOut(plan.after),
    toleranceMin: settings.visitToleranceMin,
    intervalMin: settings.visitIntervalMin,
    idleAllowance: settings.visitIdleAllowance,
    clearMinS: settings.clearMinS,
    inForce: {
      toleranceMin: shift.visitToleranceMin,
      intervalMin: shift.visitIntervalMin,
      idleAllowance: shift.visitIdleAllowance,
      clearMinS: shift.clearMinS,
    },
    yours: differs ? { canGoAt: own.canGoAt, shouldGoAt: own.shouldGoAt } : null,
    nearMisses: nearMissesOut(farm, now, settings, locationId, blocks, presence),
    coolingMin: settings.coolingMin,
    idleWithinAllowance: printersOut(plan.idleWithinAllowance),
    blocked: printersOut(plan.blocked),
    onHold: farm.hold() !== null,
    lastVisitAt,
    onMyWay: onMyWayOut(farm.onMyWay(locationId)),
  };
}

/** Every location's plan for one person's settings, in the order of the locations. */
export async function visitPlans(
  farm: PlannedFarm,
  clock: Clock,
  settings: VisitSettings,
  blocks: VisitBlocks,
  inputs: Pick<SchedulerInputs, 'presenceFor'>,
): Promise<VisitPlans> {
  const locations = [];
  for (const location of farm.locations()) {
    const presence = await inputs.presenceFor(location.id, clock.now());
    locations.push({
      location: { id: location.id, name: location.name },
      plan: visitPlan(farm, clock, settings, location.id, blocks, presence),
    });
  }
  return { locations };
}

/**
 * What a client would notice in a plan: which printers each visit holds and the minutes they are
 * due. An estimate that moves by seconds keeps the same key, so a ticking ETA does not resend it.
 */
export function visitPlanKey(body: VisitBody): string {
  const minute = (at: Date) => Math.round(at.getTime() / 60_000);
  const printers = (list: VisitPrinterOut[]) =>
    list.map((p) => [p.id, p.name, minute(p.readyAt), p.action]);
  const visit = (v: VisitOut | null) =>
    v === null
      ? null
      : [
          minute(v.canGoAt),
          v.shouldGoAt === null ? null : minute(v.shouldGoAt),
          printers(v.printers),
        ];
  return JSON.stringify([
    visit(body.next),
    visit(body.after),
    printers(body.idleWithinAllowance),
    printers(body.blocked),
    body.toleranceMin,
    body.intervalMin,
    body.idleAllowance,
    body.clearMinS,
    body.inForce,
    body.yours === null
      ? null
      : [
          minute(body.yours.canGoAt),
          body.yours.shouldGoAt === null ? null : minute(body.yours.shouldGoAt),
        ],
    body.nearMisses.map((miss) => [
      miss.id,
      miss.name,
      minute(miss.readyAt),
      minute(miss.leavesAt),
      miss.clearedAt === null ? null : minute(miss.clearedAt),
    ]),
    body.coolingMin,
    body.onHold,
    body.lastVisitAt?.getTime() ?? null,
    body.onMyWay === null
      ? null
      : [body.onMyWay.userId, body.onMyWay.username, body.onMyWay.since.getTime()],
  ]);
}

const ReminderSchema = Type.Object({
  channel: Type.String(),
  address: Type.String(),
  chatKind: Type.Union([Type.Literal('private'), Type.Literal('group')]),
  language: Type.Unsafe<Language>({
    type: 'string',
    enum: [...LANGUAGES],
    description: 'The language to write the reminder in, as `GET /api/channel-links` gives it.',
  }),
  location: Type.Object(
    { id: Type.String(), name: Type.String() },
    { description: 'The location the visit is at (H4).' },
  ),
  severalLocations: Type.Boolean({
    description:
      'The farm has more than one location, so the reminder names this one; with one location it ' +
      'needs no name.',
  }),
  visit: VisitSchema,
  onMyWay: Type.Union([OnMyWaySchema, Type.Null()]),
  quiet: Type.Boolean({
    description:
      'Someone else is on the way: the chat was told and gets no new message for this visit. ' +
      'Edit what was sent instead. False for the private chats of the person on the way.',
  }),
  repeatedAt: Type.Union([DateTime, Type.Null()], {
    description:
      'When the last person on the way took it back or ran out of time, if that was at or after ' +
      'the should-go time: everyone is reminded again, so a new `repeatedAt` makes a new reminder. ' +
      'Taking it back within two minutes of answering does not move it, and it moves at most once ' +
      'in five minutes. `null` otherwise.',
  }),
});

/** Whether the chat stays quiet because someone else is on the way (spec 4.8.6a). */
function quietFor(link: { userId: string; chatKind: string }, way: OnMyWay | null): boolean {
  return way !== null && !(link.chatKind === 'private' && link.userId === way.userId);
}

export function visitRoutes(
  app: FastifyInstance,
  deps: {
    farm: FarmRuntime;
    clock: Clock;
    settings: SettingsService;
    channels: ChannelRepository;
    accounts: AccountRepository;
    blocks: Pick<PrintBlocks, 'inForce'>;
    schedulerInputs: SchedulerInputs;
  },
): void {
  app.withTypeProvider<TypeBoxTypeProvider>().get(
    '/api/channel-links/visit-reminders',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'The visits each linked chat of a channel should be reminded of now (spec 4.8.6), one ' +
          'per location with a visit due (H4): each location is planned with its own printers, ' +
          'last visit and person on the way. A ' +
          'private chat is planned with its user’s effective settings, a group chat with the farm ' +
          'settings, as `GET /api/visit` would plan it. Every group chat is listed for a visit; a ' +
          'private chat only when its user is on shift at the visit’s `shouldGoAt`, or their shift ' +
          'ended no more than their `visitToleranceMin` before (spec 4.9). A visit that belongs to ' +
          'the staffed hours alone, and every visit at a location without presence data (H5), ' +
          'reach the group chats only. A chat is listed once the `shouldGoAt` of ' +
          'its next visit has come, with the printers that wait, unless that time is the last ' +
          'visit itself and every printer in it already waited then. Chats whose user cannot see ' +
          'printers are left out. The list says what is due; the extension sends each reminder ' +
          'once, keyed by the chat, the location, the should-go minute, the printers and ' +
          '`repeatedAt`. While someone is on the way to the location (`onMyWay`), the other chats ' +
          'are `quiet` for it (spec 4.8.6a). During a ' +
          'clearing hold nobody is called, so the list is empty.',
        querystring: Type.Object({ channel: Type.String({ pattern: '^[a-z][a-z0-9-]{0,31}$' }) }),
        response: { 200: Type.Array(ReminderSchema) },
      },
    },
    async (request) => {
      const now = deps.clock.now();
      const locations = deps.farm.locations();
      const farmSettings = effectiveSettings(await deps.settings.farm(), {});
      const blocks = deps.blocks.inForce();
      const presence = await deps.schedulerInputs.recentPresence();
      const due = [];
      for (const link of await deps.channels.listLinks(request.query.channel)) {
        const user = await deps.accounts.getUser(link.userId);
        if (user === null || !user.permissions.includes('printers.view')) continue;
        const settings =
          link.chatKind === 'group' ? farmSettings : await deps.settings.effective(link.userId);
        for (const location of locations) {
          const lastVisitAt = deps.farm.lastVisitAt(location.id);
          const plan = planFor(deps.farm, now, settings, location.id, blocks);
          const visit = dueReminder(plan, now, lastVisitAt);
          if (visit === null) continue;
          // A location without presence data has no stretches: nobody is on shift there (H5), and
          // the staffed hours are nobody's shift (H33), so those reach the group chats only. The
          // shift counts when the reminder goes out: a repeat hours later skips who has left.
          if (
            link.chatKind === 'private' &&
            !onShift(
              presence.filter((p) => p.locationId === location.id),
              link.userId,
              now,
              settings.visitToleranceMin * 60,
            )
          ) {
            continue;
          }
          const way = deps.farm.onMyWay(location.id);
          const missedAt = deps.farm.lastMissedAt(location.id);
          due.push({
            channel: link.channel,
            address: link.address,
            chatKind: link.chatKind,
            language: settings.language,
            location: { id: location.id, name: location.name },
            severalLocations: locations.length > 1,
            visit: visitOut(visit),
            onMyWay: onMyWayOut(way),
            quiet: quietFor(link, way),
            repeatedAt:
              missedAt !== null &&
              visit.shouldGoAt !== null &&
              missedAt.getTime() >= visit.shouldGoAt.getTime()
                ? missedAt
                : null,
          });
        }
      }
      return due;
    },
  );

  app.withTypeProvider<TypeBoxTypeProvider>().get(
    '/api/visit',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags: ['printers'],
        description:
          'For each location (H4), when a person can and should next go to its printers and which ' +
          'printers need them then, followed by the visit after that (spec 2.1.8). Each location ' +
          'is planned from its own printers, its own `lastVisitAt` and its own `onMyWay`, with the ' +
          'values of the people on shift there now (`inForce`), the farm’s when nobody is; `yours` ' +
          'says what the caller’s own values would change. The plan does not follow presence: it ' +
          'neither drops a printer nor moves a time for a window, and `nearMisses` warns of a ' +
          'printer ready just after the farm empties. With one location the list has one entry. ' +
          'Printers ready within the ' +
          'tolerance of the first one share a visit; a person can go (`canGoAt`) when the last of ' +
          'them is ready, earlier by `clearMinS` for each printer ready before the last one: the ' +
          'person clears those while the last print ends. The person is called ' +
          '(`shouldGoAt`) no earlier than the minimum interval after the previous visit; the first ' +
          'counts from `lastVisitAt`, the last check confirmed or plate cleared on a printer in ' +
          'service. A call needs more printers than the idle allowance: a smaller group counts ' +
          'the ones after it, and when it never has enough, `shouldGoAt` is `null` and its waiting ' +
          'printers are listed in `idleWithinAllowance`. The interval and the allowance never move ' +
          '`canGoAt`. During a clearing hold (`onHold`) nobody is called: every `shouldGoAt` is ' +
          '`null`. `onMyWay` says who answered “I’m going”. With a cooling time (the printer’s ' +
          '`coolingS`) a printer is ready once its plate has cooled.',
        response: { 200: VisitPlansSchema },
      },
    },
    async (request) => {
      const settings = await deps.settings.effective(request.principal?.userId ?? '');
      return visitPlans(
        narrowFarm(deps.farm, shownBy(request.principal)),
        deps.clock,
        settings,
        deps.blocks.inForce(),
        deps.schedulerInputs,
      );
    },
  );

  /**
   * The location an "I'm going" is for: the one named, or the only one. Sends the refusal and
   * answers null when it is unknown, or left out while the farm has several.
   */
  async function goingTo(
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

  /** Puts the user on the way to a location, or answers null when no visit is due or planned there. */
  const onMyWayFor = async (
    user: { userId: string; username: string },
    locationId: string,
    via: ActionVia,
    setBy?: { userId: string; username: string },
  ) => {
    const settings = await deps.settings.effective(user.userId);
    const plan = planFor(deps.farm, deps.clock.now(), settings, locationId, deps.blocks.inForce());
    if (plan.next === null) return null;
    const farm = effectiveSettings(await deps.settings.farm(), {});
    return deps.farm.goOnMyWay({
      by: user,
      ...(setBy === undefined ? {} : { setBy }),
      forS: farm.onMyWayTimeoutMin * 60,
      locationId,
      via,
    });
  };
  const notOnMyWay = fail('not_on_my_way', 'Not the one on the way');
  const noVisit = fail('no_visit_planned', 'No visit is due or planned');
  const goingDescription =
    'for the farm’s `onMyWayTimeoutMin` (spec 4.8.6a). `locationId` names the location; it may ' +
    'be left out while the farm has one (400 `location_required` otherwise, 404 ' +
    '`location_not_found` for an unknown one). It ends when anyone confirms a check or clears a ' +
    'plate on a printer in service at that location; if nobody does by `until`, everyone is ' +
    'reminded again. Answering while someone else is on the way there replaces them; an answer ' +
    'for another location stays. Every screen hears it on the event stream (`on_my_way`). 409 ' +
    '`no_visit_planned` when no visit is due or planned at the location (its `next` in ' +
    '`GET /api/visit` is null), so an old button cannot silence the next reminders.';
  const GoingQuery = Type.Object({
    locationId: Type.Optional(
      Type.String({ description: 'The location; may be left out while the farm has one.' }),
    ),
  });
  const ForUser = Type.Optional(
    Type.String({
      format: 'uuid',
      description: 'Another person, who must be able to operate printers; needs `presence.report`.',
    }),
  );
  const WebGoingQuery = Type.Object({ ...GoingQuery.properties, userId: ForUser });
  const CancelQuery = Type.Object({
    locationId: Type.Optional(
      Type.String({ description: 'Only the answer for this location; every one when left out.' }),
    ),
  });
  const WebCancelQuery = Type.Object({ ...CancelQuery.properties, userId: ForUser });

  /**
   * The person a web "I'm going" is about: the caller, or the one `userId` names when the caller
   * holds `presence.report`. Sends the refusal and answers null otherwise.
   */
  async function subjectOf(
    principal: { userId: string; username: string; permissions: ReadonlySet<string> } | null,
    userId: string | undefined,
    reply: FastifyReply,
    operate: boolean,
  ): Promise<{ userId: string; username: string } | null> {
    if (principal === null) {
      await reply.code(403).send(fail('missing_permission', 'Missing permission'));
      return null;
    }
    if (userId === undefined || userId === principal.userId) {
      if (operate && !principal.permissions.has('printers.operate')) {
        await reply
          .code(403)
          .send(fail('missing_permission', 'Missing permission printers.operate'));
        return null;
      }
      return { userId: principal.userId, username: principal.username };
    }
    if (!principal.permissions.has('presence.report')) {
      await reply.code(403).send(fail('missing_permission', 'Missing permission presence.report'));
      return null;
    }
    const user = await deps.accounts.getUser(userId);
    if (user === null) {
      await reply.code(404).send(fail('user_not_found', 'No such user'));
      return null;
    }
    if (operate && !user.permissions.includes('printers.operate')) {
      await reply.code(400).send(fail('invalid_request', 'That person cannot operate printers'));
      return null;
    }
    return { userId: user.id, username: user.username };
  }

  app.withTypeProvider<TypeBoxTypeProvider>().post(
    '/api/visit/on-my-way',
    {
      config: { permission: ['printers.operate', 'presence.report'] },
      schema: {
        tags: ['printers'],
        description:
          'Says the caller, or with `userId` another person (`presence.report`; it records who ' +
          `said it in \`setBy\`), is on the way to a location, ${goingDescription}`,
        querystring: WebGoingQuery,
        response: {
          200: OnMyWayBody,
          400: ErrorBody,
          403: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const principal = request.principal;
      const subject = await subjectOf(principal, request.query.userId, reply, true);
      if (subject === null) return reply;
      const locationId = await goingTo(request.query.locationId, reply);
      if (locationId === null) return reply;
      const way = await onMyWayFor(
        subject,
        locationId,
        'web',
        principal === null ? undefined : { userId: principal.userId, username: principal.username },
      );
      if (way === null) return reply.code(409).send(noVisit);
      return { onMyWay: onMyWayOut(way) };
    },
  );

  app.withTypeProvider<TypeBoxTypeProvider>().delete(
    '/api/visit/on-my-way',
    {
      // Anyone signed in: the person on the way may take it back even after losing printers.operate.
      config: { permission: 'authenticated' },
      schema: {
        tags: ['printers'],
        description:
          'Takes back the caller’s “I’m going” for `locationId`, or for every location when it is ' +
          'left out; it needs no permission, so it works even after the caller lost ' +
          '`printers.operate`. With `userId`, another person’s, which needs `presence.report`. ' +
          'Everyone is reminded again. 404 when that person is not the one on the way there.',
        querystring: WebCancelQuery,
        response: { 204: Type.Null(), 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const subject = await subjectOf(request.principal, request.query.userId, reply, false);
      if (subject === null) return reply;
      const ended = await deps.farm.cancelOnMyWay(subject.userId, request.query.locationId);
      if (ended.length === 0) return reply.code(404).send(notOnMyWay);
      return reply.code(204).send(null);
    },
  );

  const ChatParams = Type.Object({
    channel: Type.String({ pattern: '^[a-z][a-z0-9-]{0,31}$' }),
    address: Type.String({ minLength: 1, maxLength: 200 }),
  });

  /**
   * The user of a linked private chat, who must be allowed to operate printers when `operate`;
   * otherwise the refusal is sent. A group is refused: it is not one person, and acting as whoever
   * linked it would answer for someone who did not.
   */
  async function chatUser(
    params: { channel: string; address: string },
    reply: FastifyReply,
    operate: boolean,
  ): Promise<{ userId: string; username: string } | null> {
    const link = (await deps.channels.listLinks(params.channel)).find(
      (candidate) => candidate.address === params.address && candidate.chatKind === 'private',
    );
    const user = link === undefined ? null : await deps.accounts.getUser(link.userId);
    if (user === null) {
      await reply
        .code(404)
        .send(fail('link_not_found', 'No private chat is linked at that address'));
      return null;
    }
    if (operate && !user.permissions.includes('printers.operate')) {
      await reply
        .code(403)
        .send(fail('missing_permission', 'The chat’s user lacks printers.operate'));
      return null;
    }
    return { userId: user.id, username: user.username };
  }

  app.withTypeProvider<TypeBoxTypeProvider>().post(
    '/api/channel-links/:channel/:address/on-my-way',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'A channel extension answers “I’m going” for a linked private chat: the chat’s user is ' +
          `on the way to a location, ${goingDescription} 404 for a chat that is not a linked ` +
          'private chat (a group is not one person), 403 when its user lacks `printers.operate`.',
        params: ChatParams,
        querystring: GoingQuery,
        response: {
          200: OnMyWayBody,
          400: ErrorBody,
          403: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const user = await chatUser(request.params, reply, true);
      if (user === null) return reply;
      const locationId = await goingTo(request.query.locationId, reply);
      if (locationId === null) return reply;
      const way = await onMyWayFor(user, locationId, 'bot');
      if (way === null) return reply.code(409).send(noVisit);
      return { onMyWay: onMyWayOut(way) };
    },
  );

  app.withTypeProvider<TypeBoxTypeProvider>().delete(
    '/api/channel-links/:channel/:address/on-my-way',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'A channel extension takes back the “I’m going” of a linked chat’s user for ' +
          '`locationId`, or for every location when it is left out, also for one who has lost ' +
          '`printers.operate` since. Everyone is reminded again. 404 for a chat that is not a ' +
          'linked private chat or whose user is not the one on the way there.',
        params: ChatParams,
        querystring: CancelQuery,
        response: { 204: Type.Null(), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const user = await chatUser(request.params, reply, false);
      if (user === null) return reply;
      const ended = await deps.farm.cancelOnMyWay(user.userId, request.query.locationId);
      if (ended.length === 0) return reply.code(404).send(notOnMyWay);
      return reply.code(204).send(null);
    },
  );
}
