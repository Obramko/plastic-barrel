import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type Clock,
  dueReminder,
  effectiveSettings,
  type FarmRuntime,
  LANGUAGES,
  type Language,
  nextVisits,
  type Settings,
  type Visit,
  type VisitPrinter,
} from '@plastic-barrel/core';
import type { AccountRepository, ChannelRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { DateTime } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';

const VisitPrinterSchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  readyAt: DateTime,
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

export const VisitPlanSchema = Type.Object({
  next: Type.Union([VisitSchema, Type.Null()]),
  after: Type.Union([VisitSchema, Type.Null()]),
  toleranceMin: Type.Integer(),
  intervalMin: Type.Integer(),
  idleAllowance: Type.Integer(),
  clearMinS: Type.Integer({
    description: 'The shortest clearing time per printer, in seconds, the plan was made with.',
  }),
  idleWithinAllowance: Type.Array(VisitPrinterSchema),
  onHold: Type.Boolean({
    description:
      'A clearing hold is in force (`GET /api/hold`): nobody is called, so every `shouldGoAt` is ' +
      '`null`, while `canGoAt` still says when the printers are ready.',
  }),
  lastVisitAt: Type.Union([DateTime, Type.Null()]),
});

export interface VisitBody {
  next: VisitOut | null;
  after: VisitOut | null;
  toleranceMin: number;
  intervalMin: number;
  idleAllowance: number;
  clearMinS: number;
  idleWithinAllowance: VisitPrinterOut[];
  onHold: boolean;
  lastVisitAt: Date | null;
}

/** The settings a visit plan depends on. */
export type VisitSettings = Pick<
  Settings,
  'visitToleranceMin' | 'visitIntervalMin' | 'visitIdleAllowance' | 'clearMinS'
>;

/** Clients with the same visit settings share one plan. */
export function visitSettingsKey(settings: VisitSettings): string {
  return [
    settings.visitToleranceMin,
    settings.visitIntervalMin,
    settings.visitIdleAllowance,
    settings.clearMinS,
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

type PlannedFarm = Pick<FarmRuntime, 'views' | 'lastVisitAt' | 'hold'>;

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
    idleWithinAllowance: printersOut(plan.idleWithinAllowance),
    onHold: farm.hold() !== null,
    lastVisitAt,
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
    body.onHold,
    body.lastVisitAt?.getTime() ?? null,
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
});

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
          'once, keyed by the chat, the should-go minute and the printers. During a clearing hold ' +
          'nobody is called, so the list is empty.',
        querystring: Type.Object({ channel: Type.String({ pattern: '^[a-z][a-z0-9-]{0,31}$' }) }),
        response: { 200: Type.Array(ReminderSchema) },
      },
    },
    async (request) => {
      const now = deps.clock.now();
      const lastVisitAt = deps.farm.lastVisitAt();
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
          'settings. During a ' +
          'clearing hold (`onHold`) nobody is called: every `shouldGoAt` is `null`.',
        response: { 200: VisitPlanSchema },
      },
    },
    async (request) => {
      const settings = await deps.settings.effective(request.principal?.userId ?? '');
      return visitPlan(deps.farm, deps.clock, settings);
    },
  );
}
