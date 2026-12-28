import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type FarmRuntime,
  linksToSave,
  type SchedulerMode,
  toolsOfSlots,
} from '@plastic-barrel/core';
import type {
  AccountRepository,
  ChannelRepository,
  ColourRepository,
  PlateRepository,
  PlayerDecisionRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type, { type Static } from 'typebox';
import { fail } from '../errors.ts';
import type { PlayerRuntime } from '../player-runtime.ts';
import {
  DecisionSchema,
  decisionOut,
  QueueRefSchema,
  storedDecisionOut,
} from '../scheduler-decisions.ts';
import type { NextDecision } from '../scheduler-next.ts';
import { DateTime, ErrorBody, IdParams } from '../schemas.ts';
import { headStarts } from '../start-checks.ts';
import type { NamedWaitingPlate } from '../waiting-plates.ts';
import { ActorQuery, ChatParams, linkedChatUser } from './chat-person.ts';
import { ProfileLinks } from './colours.ts';

const ModeSchema = Type.Union([Type.Literal('off'), Type.Literal('on')], {
  description:
    'Whether automatic starts are on (`schedulerMode`): `on`, every queue’s scheduler starts printers in auto; `off`, nothing starts by itself.',
});

const DecisionAnswer = Type.Object({
  decision: Type.Union([DecisionSchema, Type.Null()], {
    description: 'The printer’s decision after the change; null when it has none.',
  }),
});

const ConfirmBody = Type.Object({
  waitId: Type.Optional(
    Type.String({
      description:
        'The `waitId` of the decision the person saw. When the start that waits now has another ' +
        'plate or spool, the answer is 409 `start_changed`. Without it the start that waits now is ' +
        'confirmed.',
    }),
  ),
  saveCompatibility: Type.Optional(
    Type.Boolean({
      description:
        'For a start that waits because a slot’s filament profile is linked to no filament ' +
        '(`filament_unmapped`): also link the profile the print begins with to the filament loaded, ' +
        'on a printer that keeps a spool per tool each tool’s own, so later starts need no ' +
        'confirmation. When the profile’s `suggestion` holds that filament, all of its filaments ' +
        'are linked. A profile named in `links` gets those alone. A profile the print changes to at a pause is not linked. For ' +
        '`filament_not_linked`: links each of `notLinkedSlots` to its `filamentId` too. Needs ' +
        '`filaments.map`. Without it the confirmation holds for this start only.',
    }),
  ),
  links: Type.Optional(
    Type.Array(ProfileLinks, {
      maxItems: 50,
      description:
        'For the same starts: also link these filaments to these profiles, such as the ' +
        '`suggestion` of the decision’s `unmappedSlots` or the `filamentId` of its ' +
        '`notLinkedSlots` that the person saw. Needs ' +
        '`filaments.map`. A profile in neither list ' +
        'answers 400 `invalid_request` and nothing is linked or confirmed.',
    }),
  ),
});

/** Whether a confirmation also links filaments to profiles, which needs `filaments.map`. */
function savesLinks(body: Static<typeof ConfirmBody>): boolean {
  return body.saveCompatibility === true || (body.links ?? []).length > 0;
}

const ConfirmAnswer = Type.Object({
  ...DecisionAnswer.properties,
  linked: Type.Array(
    Type.Object({
      slot: Type.Integer({ minimum: 0 }),
      filamentProfileId: Type.String(),
      filamentId: Type.String(),
      filamentName: Type.String({ description: 'The maker and the name, as Spoolman has them.' }),
    }),
    { description: 'The links `saveCompatibility` and `links` made; empty without them.' },
  ),
});

const CONFIRM_REFUSALS =
  '404 `printer_not_found`; 409 `nothing_to_confirm` when no start waits on the printer; 409 ' +
  '`start_changed` when the spool or the plate changed since, and nothing is linked or started; 403 ' +
  '`missing_permission` for `saveCompatibility` or `links` without `filaments.map`.';

const NextSchema = Type.Object({
  ...DecisionSchema.properties,
  clearedAt: Type.Union([DateTime, Type.Null()], {
    description:
      'For a printer that prints or waits to be cleared: when the forecast’s visit clears it; the ' +
      'decision is then its first planned start in that forecast, or why the forecast starts ' +
      'nothing on it. Null for a free printer, decided as if it alone were ready now.',
  }),
});

const WaitingPlateSchema = Type.Object({
  queue: QueueRefSchema,
  rowId: Type.String(),
  order: Type.Union(
    [
      Type.Object({
        id: Type.String(),
        name: Type.String(),
        deadline: Type.Union([DateTime, Type.Null()], {
          description: 'Its nearest date that is not covered yet; null without one.',
        }),
      }),
      Type.Null(),
    ],
    { description: 'The order the row prints for; null for a row of its own.' },
  ),
  plate: Type.Object({ id: Type.String(), name: Type.String() }),
  profiles: Type.Array(
    Type.Object({
      id: Type.String(),
      name: Type.String(),
      why: Type.Union([Type.Literal('filament_unmapped'), Type.Literal('filament_not_linked')]),
      loaded: Type.Array(Type.Union([Type.String(), Type.Null()]), {
        description:
          'For `filament_not_linked`: the filaments on the printers, each once; null for one the farm does not know.',
      }),
    }),
    { description: 'The filament profiles that keep the plate waiting.' },
  ),
  printers: Type.Array(Type.Object({ id: Type.String(), name: Type.String() }), {
    description: 'The printers in auto it could print on.',
  }),
});

const LogEntrySchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  at: Type.String({ format: 'date-time' }),
  scheduler: Type.String({
    description:
      'The scheduler that decided: `player`, or an outside scheduler’s id (rethink spec 11.6j).',
  }),
  printerId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
  printerName: Type.String({ description: 'The printer’s name at the time.' }),
  kind: Type.Union([Type.Literal('start'), Type.Literal('nothing')]),
  queueId: Type.Union([Type.String(), Type.Null()]),
  rowId: Type.Union([Type.String(), Type.Null()]),
  plateId: Type.Union([Type.String(), Type.Null()]),
  sentence: Type.String(),
  outcome: Type.Union([
    Type.Literal('started'),
    Type.Literal('waiting'),
    Type.Literal('dropped'),
    Type.Literal('none'),
  ]),
  outcomeReason: Type.Union([Type.String(), Type.Null()]),
  decision: Type.Union([DecisionSchema, Type.Null()], {
    description: 'The decision as data, as `decisions` gives it, with what the farm did.',
  }),
  input: Type.Unknown({
    description:
      'What mattered of the snapshot: the printer, and its location’s visits and presence end.',
  }),
});

export interface SchedulerRouteDeps {
  farm: Pick<FarmRuntime, 'view' | 'views'>;
  /** The farm setting `schedulerMode` in force. */
  mode: () => Promise<SchedulerMode>;
  channels: ChannelRepository;
  accounts: AccountRepository;
  plates: Pick<PlateRepository, 'version'>;
  colours: Pick<ColourRepository, 'getProfile' | 'linkProfile'>;
  /** Spoolman filaments by name, in the farm's language. */
  filamentNames(): Promise<(filamentId: string) => string>;
  decisionLog: Pick<PlayerDecisionRepository, 'list'>;
  /** The scheduler at work; set once the server built it. */
  player: () => Pick<PlayerRuntime, 'last' | 'confirm' | 'changedSince' | 'waiting' | 'run'>;
  /** What each of these printers takes next (spec 14.4). */
  next(printerIds: readonly string[]): Promise<NextDecision[]>;
  /** The plates that wait for a person to settle their filament (spec 6.5b). */
  waitingPlates(): Promise<NamedWaitingPlate[]>;
}

/**
 * The scheduler's decisions over the API (rethink spec 11.5, 12): the last run's decision for every
 * ready printer, the decision log, and the confirmation of a start that waits for a person.
 */
export function schedulerRoutes(app: FastifyInstance, deps: SchedulerRouteDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['scheduler'];

  /**
   * Confirms the start that waits on the printer (spec 10.4). With `save`, the filament profile of
   * the slot each head begins with is linked to the filament on that head, when it is linked to none
   * (untracked filament per head design 10.7), or when the start waits because it is not linked to
   * the one loaded (rethink spec 6.5a); `links` are linked as given.
   */
  async function confirm(
    printerId: string,
    reply: FastifyReply,
    by: string | null,
    body: Static<typeof ConfirmBody>,
  ) {
    const save = body.saveCompatibility === true;
    const links = body.links ?? [];
    const view = deps.farm.view(printerId);
    if (view === null) {
      return reply.code(404).send(fail('printer_not_found', 'No such printer'));
    }
    const player = deps.player();
    const waiting = player
      .last()
      ?.decisions.find((one) => one.printerId === printerId && one.outcome === 'waiting');
    if (player.waiting(printerId) === null || waiting?.kind !== 'start') {
      return reply
        .code(409)
        .send(fail('nothing_to_confirm', 'Nothing on this printer awaits a start confirmation'));
    }
    const changed = () =>
      reply
        .code(409)
        .send(fail('start_changed', 'The spool or the plate changed since; look again'));
    if (await player.changedSince(printerId, body.waitId)) {
      // The person looks again at once, so the decision they get has to be the new one.
      await player.run();
      return changed();
    }
    const linked: Static<typeof ConfirmAnswer>['linked'] = [];
    if (save || links.length > 0) {
      const notLinked = waiting.details?.notLinkedSlots ?? [];
      const version = waiting.awaitsConfirmation.includes('filament_unmapped')
        ? await deps.plates.version(waiting.versionId)
        : null;
      const unmapped: Array<{ slot: number; filamentProfileId: string }> = [];
      const begins = headStarts(view, version?.slots ?? []);
      for (const { slot } of toolsOfSlots(version?.slots ?? [])) {
        const profile = await deps.colours.getProfile(slot.filamentProfileId);
        if (profile?.filamentIds.length === 0) unmapped.push(slot);
      }
      // Two heads may ask for one profile, each with its own filament.
      const asked = new Map<string, string[]>();
      for (const { filamentProfileId: id, filamentIds } of links) {
        asked.set(id, [...new Set([...(asked.get(id) ?? []), ...filamentIds])]);
      }
      const known = new Set([...unmapped, ...notLinked].map((slot) => slot.filamentProfileId));
      if (![...asked.keys()].every((id) => known.has(id))) {
        return reply
          .code(400)
          .send(fail('invalid_request', 'A profile in `links` waits for no links on this start'));
      }
      /** What `links` names for a profile, once: its first slot links it all. */
      const takeAsked = (filamentProfileId: string) => {
        const filamentIds = asked.get(filamentProfileId);
        if (filamentIds !== undefined) asked.set(filamentProfileId, []);
        return filamentIds;
      };
      const nameOf = await deps.filamentNames();
      const link = async (slot: number, filamentProfileId: string, filamentIds: string[]) => {
        await deps.colours.linkProfile(filamentProfileId, filamentIds);
        for (const id of filamentIds) {
          linked.push({ slot, filamentProfileId, filamentId: id, filamentName: nameOf(id) });
        }
      };
      for (const { slot, filamentProfileId } of unmapped) {
        const head = save ? begins.find((one) => one.slot.slot === slot) : undefined;
        const filamentId = head?.holds.spool?.filamentId ?? null;
        // The proposal the person saw: it was worked out when the start began to wait.
        const proposed = waiting.details?.unmappedSlots.find((one) => one.slot === slot);
        const filamentIds =
          takeAsked(filamentProfileId) ?? linksToSave(filamentId, proposed?.suggestion ?? null);
        if (filamentIds.length > 0) await link(slot, filamentProfileId, filamentIds);
      }
      // The filament the person saw, even when another is on the printer by now.
      for (const { slot, filamentProfileId, filamentId } of notLinked) {
        const loaded = save && filamentId !== null ? [filamentId] : [];
        const filamentIds = takeAsked(filamentProfileId) ?? loaded;
        if (filamentIds.length > 0) await link(slot, filamentProfileId, filamentIds);
      }
    }
    if ((await player.confirm(printerId, by, body.waitId)) === 'changed') return changed();
    const last = player.last();
    const after = last?.decisions.find((one) => one.printerId === printerId);
    return {
      decision: after === undefined || last?.input == null ? null : decisionOut(after, last.input),
      linked,
    };
  }

  api.get(
    '/api/scheduler/decisions',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags,
        description:
          'What the scheduler decided at its last run, one entry per printer it decided for: a plate ' +
          'to start, with its queue, row, the rule that chose it, the queues passed over and the ' +
          'candidates that lost, or why the printer starts nothing; with the sentence and what the ' +
          'farm did. Empty while the switch is off. The event stream sends `scheduler` when a ' +
          'printer’s decision changes (docs/api/events.md).',
        response: {
          200: Type.Object({
            mode: ModeSchema,
            at: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
              description: 'When the last run decided; null before the first.',
            }),
            decisions: Type.Array(DecisionSchema),
          }),
        },
      },
    },
    async () => {
      const last = deps.player().last();
      const input = last?.input ?? null;
      return {
        mode: await deps.mode(),
        at: last?.at.toISOString() ?? null,
        decisions:
          input === null ? [] : (last?.decisions ?? []).map((one) => decisionOut(one, input)),
      };
    },
  );

  api.get(
    '/api/scheduler/next',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags,
        description:
          'What the schedulers would start next on each printer in auto (rethink spec 14.4, the ' +
          'tiles’ “Next”); none while auto starts are off. A free printer is decided as if it alone ' +
          'were ready now. A printer that prints or waits to be cleared gets its first planned ' +
          'start in its location’s forecast, the one the time bars draw, from when a visit clears ' +
          'it (`clearedAt`); when the forecast starts nothing on it, why. A start that will wait ' +
          'for a person carries what they have to know, as in `decisions`, by the filament on the ' +
          'printer now. Nothing starts; ' +
          '`outcome` is `suggested`. The answer changes as the queues and the farm change.',
        response: { 200: Type.Object({ decisions: Type.Array(NextSchema) }) },
      },
    },
    async () => {
      // While auto starts are off no scheduler runs, so none suggests (spec 11.6c).
      if ((await deps.mode()) === 'off') return { decisions: [] };
      const ids = deps.farm
        .views()
        .filter((view) => view.mode === 'auto')
        .map((view) => view.id);
      if (ids.length === 0) return { decisions: [] };
      const answers = await deps.next(ids);
      return {
        decisions: answers.map(({ decision, clearedAt, input, details }) => ({
          ...decisionOut(decision, input, details),
          clearedAt,
        })),
      };
    },
  );

  api.get(
    '/api/scheduler/waiting-plates',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags,
        description:
          'The plates in the queues that no printer starts until a person settles their filament ' +
          '(rethink spec 6.5b), the most urgent first: links filaments to the profile, or loads one ' +
          'that is linked. The printers go on with the other plates meanwhile. A row that some ' +
          'printer in auto can print without a person is not here. None while auto starts are off.',
        response: { 200: Type.Object({ plates: Type.Array(WaitingPlateSchema) }) },
      },
    },
    async () => {
      if ((await deps.mode()) === 'off') return { plates: [] };
      const plates = await deps.waitingPlates();
      return {
        plates: plates.map(({ queue, row, ...plate }) => ({
          ...plate,
          queue: { id: queue.id, name: queue.name, preset: queue.preset },
          rowId: row.id,
        })),
      };
    },
  );

  api.get(
    '/api/scheduler/decision-log',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags,
        description:
          'The scheduler’s decision log, newest first (rethink spec 12.2): every start, every start ' +
          'that waits or that the server’s check dropped, and every change of why an idle printer ' +
          'starts nothing. Kept 30 days. `before` pages back.',
        querystring: Type.Object({
          printerId: Type.Optional(Type.String({ format: 'uuid' })),
          before: Type.Optional(Type.String({ format: 'date-time' })),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500, default: 100 })),
        }),
        response: { 200: Type.Object({ entries: Type.Array(LogEntrySchema) }) },
      },
    },
    async (request) => {
      const { printerId, before, limit = 100 } = request.query;
      const entries = await deps.decisionLog.list({
        ...(printerId === undefined ? {} : { printerId }),
        ...(before === undefined ? {} : { before: new Date(before) }),
        limit,
      });
      return {
        entries: entries.map(({ versionId: _, acted: __, at, reasons, ...entry }) => ({
          ...entry,
          at: at.toISOString(),
          decision: storedDecisionOut(reasons),
        })),
      };
    },
  );

  api.post(
    '/api/printers/:id/start-confirmation',
    {
      config: { permission: 'printers.operate', kiosk: true },
      schema: {
        tags,
        description:
          'Confirms the start that waits for a person on the printer (rethink spec 10.4): after a ' +
          'print block that does not start by itself, for a plate with a filament change at a ' +
          'pause, or a slot whose filament profile is linked to no filament. The scheduler starts ' +
          'it at once if it still picks the same plate. ' +
          CONFIRM_REFUSALS,
        params: IdParams,
        body: ConfirmBody,
        response: {
          200: ConfirmAnswer,
          400: ErrorBody,
          403: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { principal } = request;
      if (savesLinks(request.body) && principal?.permissions.has('filaments.map') !== true) {
        return reply
          .code(403)
          .send(fail('missing_permission', 'Saving the compatibility needs filaments.map'));
      }
      return confirm(request.params.id, reply, principal?.userId ?? null, request.body);
    },
  );

  api.post(
    '/api/channel-links/:channel/:address/printers/:printerId/start-confirmation',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'A channel extension confirms a reserved start for a linked private chat: the chat’s ' +
          'user does what `POST /api/printers/{id}/start-confirmation` does, with their own ' +
          'permissions (`printers.operate`, and `filaments.map` for `saveCompatibility` or `links`). 404 ' +
          '`link_not_found` for a chat that is not a linked private chat (a group is not one ' +
          `person). ${CONFIRM_REFUSALS}`,
        params: Type.Object({
          ...ChatParams.properties,
          printerId: Type.String({ format: 'uuid' }),
        }),
        querystring: ActorQuery,
        body: ConfirmBody,
        response: {
          200: ConfirmAnswer,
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
      if (savesLinks(request.body) && !user.permissions.includes('filaments.map')) {
        return reply
          .code(403)
          .send(fail('missing_permission', 'The chat’s user lacks filaments.map'));
      }
      return confirm(request.params.printerId, reply, user.userId, request.body);
    },
  );
}
