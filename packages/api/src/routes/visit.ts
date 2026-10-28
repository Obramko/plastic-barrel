import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type Clock,
  dueReminder,
  effectiveSettings,
  type FarmRuntime,
  LANGUAGES,
  type Language,
  nextVisits,
  type OnMyWay,
  type Settings,
  type Visit,
  type VisitPrinter,
} from '@plastic-barrel/core';
import type { AccountRepository, ChannelRepository } from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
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

/** Who is on the way to the farm (spec 4.8.6a), as the API sends it. */
export const OnMyWaySchema = Type.Object(
  {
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
  },
  { description: 'Someone answered “I’m going” to the visit (spec 4.8.6a).' },
);

export interface OnMyWayOut {
  userId: string | null;
  username: string;
  since: Date;
  until: Date;
}

export function onMyWayOut(way: OnMyWay | null): OnMyWayOut | null {
  return way === null
    ? null
    : { userId: way.userId, username: way.username, since: way.since, until: way.until };
}

const OnMyWayBody = Type.Object({ onMyWay: Type.Union([OnMyWaySchema, Type.Null()]) });

export const VisitPlanSchema = Type.Object({
  next: Type.Union([VisitSchema, Type.Null()]),
  after: Type.Union([VisitSchema, Type.Null()]),
  toleranceMin: Type.Integer(),
  intervalMin: Type.Integer(),
  idleAllowance: Type.Integer(),
  clearMinS: Type.Integer({
    description: 'The shortest clearing time per printer, in seconds, the plan was made with.',
  }),
  coolingMin: Type.Integer({
    description:
      'The farm’s cooling time after a print ends, in minutes; 0 for none. A printer’s own or its ' +
      'model’s value takes precedence, and the plan counts each printer with its own ' +
      '(`coolingS` on the printer).',
  }),
  idleWithinAllowance: Type.Array(VisitPrinterSchema),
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

export interface VisitBody {
  next: VisitOut | null;
  after: VisitOut | null;
  toleranceMin: number;
  intervalMin: number;
  idleAllowance: number;
  clearMinS: number;
  coolingMin: number;
  idleWithinAllowance: VisitPrinterOut[];
  onHold: boolean;
  lastVisitAt: Date | null;
  onMyWay: OnMyWayOut | null;
}

/** The settings a visit plan depends on. */
export type VisitSettings = Pick<
  Settings,
  'visitToleranceMin' | 'visitIntervalMin' | 'visitIdleAllowance' | 'clearMinS' | 'coolingMin'
>;

/** Clients with the same visit settings share one plan. */
export function visitSettingsKey(settings: VisitSettings): string {
  return [
    settings.visitToleranceMin,
    settings.visitIntervalMin,
    settings.visitIdleAllowance,
    settings.clearMinS,
    settings.coolingMin,
  ].join('/');
}

interface VisitPrinterOut {
  id: string;
  name: string;
  readyAt: Date;
}

interface VisitOut {
  canGoAt: Date;
  shouldGoAt: Date | null;
  printers: VisitPrinterOut[];
}

function printersOut(printers: VisitPrinter[]): VisitPrinterOut[] {
  return printers.map(({ printer, readyAt }) => ({ id: printer.id, name: printer.name, readyAt }));
}

function visitOut(visit: Visit): VisitOut {
  return {
    canGoAt: visit.canGoAt,
    shouldGoAt: visit.shouldGoAt,
    printers: printersOut(visit.printers),
  };
}

type PlannedFarm = Pick<FarmRuntime, 'views' | 'lastVisitAt' | 'hold' | 'onMyWay'>;

function planFor(farm: PlannedFarm, now: Date, settings: VisitSettings) {
  return nextVisits(farm.views(), now, {
    toleranceS: settings.visitToleranceMin * 60,
    intervalS: settings.visitIntervalMin * 60,
    lastVisitAt: farm.lastVisitAt(),
    idleAllowance: settings.visitIdleAllowance,
    onHold: farm.hold() !== null,
    clearMinS: settings.clearMinS,
  });
}

/**
 * The farm's next two visits for one person's settings, as the API sends them, for `GET /api/visit`
 * and the event stream.
 */
export function visitPlan(farm: PlannedFarm, clock: Clock, settings: VisitSettings): VisitBody {
  const lastVisitAt = farm.lastVisitAt();
  const plan = planFor(farm, clock.now(), settings);
  return {
    next: plan.next === null ? null : visitOut(plan.next),
    after: plan.after === null ? null : visitOut(plan.after),
    toleranceMin: settings.visitToleranceMin,
    intervalMin: settings.visitIntervalMin,
    idleAllowance: settings.visitIdleAllowance,
    clearMinS: settings.clearMinS,
    coolingMin: settings.coolingMin,
    idleWithinAllowance: printersOut(plan.idleWithinAllowance),
    onHold: farm.hold() !== null,
    lastVisitAt,
    onMyWay: onMyWayOut(farm.onMyWay()),
  };
}

/**
 * What a client would notice in a plan: which printers each visit holds and the minutes they are
 * due. An estimate that moves by seconds keeps the same key, so a ticking ETA does not resend it.
 */
export function visitPlanKey(body: VisitBody): string {
  const minute = (at: Date) => Math.round(at.getTime() / 60_000);
  const printers = (list: VisitPrinterOut[]) => list.map((p) => [p.id, p.name, minute(p.readyAt)]);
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
    body.toleranceMin,
    body.intervalMin,
    body.idleAllowance,
    body.clearMinS,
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
  },
): void {
  app.withTypeProvider<TypeBoxTypeProvider>().get(
    '/api/channel-links/visit-reminders',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'The visit each linked chat of a channel should be reminded of now (spec 4.8.6). A ' +
          'private chat is planned with its user’s effective settings, a group chat with the farm ' +
          'settings, as `GET /api/visit` would plan it. A chat is listed once the `shouldGoAt` of ' +
          'its next visit has come, with the printers that wait, unless that time is the last ' +
          'visit itself and every printer in it already waited then. Chats whose user cannot see ' +
          'printers are left out. The list says what is due; the extension sends each reminder ' +
          'once, keyed by the chat, the should-go minute, the printers and `repeatedAt`. While ' +
          'someone is on the way (`onMyWay`), the other chats are `quiet` (spec 4.8.6a). During a ' +
          'clearing hold nobody is called, so the list is empty.',
        querystring: Type.Object({ channel: Type.String({ pattern: '^[a-z][a-z0-9-]{0,31}$' }) }),
        response: { 200: Type.Array(ReminderSchema) },
      },
    },
    async (request) => {
      const now = deps.clock.now();
      const lastVisitAt = deps.farm.lastVisitAt();
      const way = deps.farm.onMyWay();
      const missedAt = deps.farm.lastMissedAt();
      const farmSettings = effectiveSettings(await deps.settings.farm(), {});
      const due = [];
      for (const link of await deps.channels.listLinks(request.query.channel)) {
        const user = await deps.accounts.getUser(link.userId);
        if (user === null || !user.permissions.includes('printers.view')) continue;
        const settings =
          link.chatKind === 'group' ? farmSettings : await deps.settings.effective(link.userId);
        const visit = dueReminder(planFor(deps.farm, now, settings), now, lastVisitAt);
        if (visit === null) continue;
        due.push({
          channel: link.channel,
          address: link.address,
          chatKind: link.chatKind,
          language: settings.language,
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
      return due;
    },
  );

  app.withTypeProvider<TypeBoxTypeProvider>().get(
    '/api/visit',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags: ['printers'],
        description:
          'When a person can and should next go to the printers and which printers need them ' +
          'then, followed by the visit after that (spec 2.1.8). Printers ready within the ' +
          'tolerance of the first one share a visit; a person can go (`canGoAt`) when the last of ' +
          'them is ready, earlier by `clearMinS` for each printer ready before the last one: the ' +
          'person clears those while the last print ends. The person is called ' +
          '(`shouldGoAt`) no earlier than the minimum interval after the previous visit; the first ' +
          'counts from `lastVisitAt`, the last check confirmed or plate cleared on a printer in ' +
          'service. A call needs more printers than the idle allowance: a smaller group counts ' +
          'the ones after it, and when it never has enough, `shouldGoAt` is `null` and its waiting ' +
          'printers are listed in `idleWithinAllowance`. The interval and the allowance never move ' +
          '`canGoAt`. Tolerance, interval, allowance and clearing time are the caller’s effective ' +
          '`visitToleranceMin`, `visitIntervalMin`, `visitIdleAllowance` and `clearMinS` ' +
          'settings. During a clearing hold (`onHold`) nobody is called: every `shouldGoAt` is ' +
          '`null`. `onMyWay` says who answered “I’m going”. With a cooling time (the printer’s ' +
          '`coolingS`) a printer is ready once its plate has cooled.',
        response: { 200: VisitPlanSchema },
      },
    },
    async (request) => {
      const settings = await deps.settings.effective(request.principal?.userId ?? '');
      return visitPlan(deps.farm, deps.clock, settings);
    },
  );

  /** Puts the user on the way, or answers null when no visit is due or planned for them. */
  const onMyWayFor = async (user: { userId: string; username: string }) => {
    const plan = planFor(deps.farm, deps.clock.now(), await deps.settings.effective(user.userId));
    if (plan.next === null) return null;
    const settings = effectiveSettings(await deps.settings.farm(), {});
    return deps.farm.goOnMyWay({ by: user, forS: settings.onMyWayTimeoutMin * 60 });
  };
  const notOnMyWay = fail('not_on_my_way', 'Not the one on the way');
  const noVisit = fail('no_visit_planned', 'No visit is due or planned');
  const goingDescription =
    'for the farm’s `onMyWayTimeoutMin` (spec 4.8.6a). It ends when anyone confirms a check or ' +
    'clears a plate on a printer in service; if nobody does by `until`, everyone is reminded ' +
    'again. Answering while someone else is on the way replaces them. Every screen hears it on ' +
    'the event stream (`on_my_way`). 409 `no_visit_planned` when no visit is due or planned ' +
    '(`next` of `GET /api/visit` is null), so an old button cannot silence the next reminders.';

  app.withTypeProvider<TypeBoxTypeProvider>().post(
    '/api/visit/on-my-way',
    {
      config: { permission: 'printers.operate' },
      schema: {
        tags: ['printers'],
        description: `Says the caller is on the way to the farm, ${goingDescription}`,
        response: { 200: OnMyWayBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const principal = request.principal;
      const way = await onMyWayFor({
        userId: principal?.userId ?? '',
        username: principal?.username ?? '',
      });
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
          'Takes back the caller’s “I’m going”; it needs no permission, so it works even after the ' +
          'caller lost `printers.operate`. Everyone is reminded again. 404 when the caller is not ' +
          'the one on the way.',
        response: { 204: Type.Null(), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const ended = await deps.farm.cancelOnMyWay(request.principal?.userId ?? '');
      if (ended === null) return reply.code(404).send(notOnMyWay);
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
          `on the way to the farm, ${goingDescription} 404 for a chat that is not a linked ` +
          'private chat (a group is not one person), 403 when its user lacks `printers.operate`.',
        params: ChatParams,
        response: { 200: OnMyWayBody, 403: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const user = await chatUser(request.params, reply, true);
      if (user === null) return reply;
      const way = await onMyWayFor(user);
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
          'A channel extension takes back the “I’m going” of a linked chat’s user, also one who ' +
          'has lost `printers.operate` since. Everyone is reminded again. 404 for a chat that is ' +
          'not a linked private chat or whose user is not the one on the way.',
        params: ChatParams,
        response: { 204: Type.Null(), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const user = await chatUser(request.params, reply, false);
      if (user === null) return reply;
      const ended = await deps.farm.cancelOnMyWay(user.userId);
      if (ended === null) return reply.code(404).send(notOnMyWay);
      return reply.code(204).send(null);
    },
  );
}
