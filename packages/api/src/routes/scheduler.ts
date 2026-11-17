import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type FarmRuntime,
  type HoldActor,
  loadedSlots,
  type Reservation,
  type ReservationStore,
  SchedulerConflictError,
  type SchedulerLoop,
} from '@plastic-barrel/core';
import type {
  AccountRepository,
  ChannelRepository,
  ColourRepository,
  OrderRepository,
  PlateFileRepository,
  PlateRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import { colourNamesOf } from '../colour-names.ts';
import { fail } from '../errors.ts';
import { shownBy, showsPrinter } from '../kiosk-shows.ts';
import {
  CandidateSchema,
  candidateOut,
  type DecisionOut,
  DecisionSchema,
  decisionOut,
  decisionsOut,
  OrderWhySchema,
  orderWhy,
  ReservedStartSchema,
  reservedStartsOut,
  type SlotProfiles,
  thumbnailsOf,
} from '../scheduler-decisions.ts';
import { ErrorBody, IdParams } from '../schemas.ts';
import { ActorQuery, ChatParams, linkedChatUser } from './chat-person.ts';

const ModeSchema = Type.Union([Type.Literal('off'), Type.Literal('shadow'), Type.Literal('on')], {
  description:
    'The scheduler mode in force (`schedulerMode`): `off` decides nothing, `shadow` decides without acting, `on` acts.',
});

const DecisionAnswer = Type.Object({
  decision: Type.Union([DecisionSchema, Type.Null()], {
    description: 'The printer’s decision after the change; null when it has none.',
  }),
});

const ConfirmBody = Type.Object({
  saveCompatibility: Type.Optional(
    Type.Boolean({
      description:
        'For a start that waits because a slot’s filament profile is linked to no filament ' +
        '(`filament_unmapped`): also link each such profile to the filament loaded for its slot, ' +
        'so later starts need no confirmation. Needs `filaments.map`. Without it the confirmation ' +
        'holds for this start only.',
    }),
  ),
});

const ConfirmAnswer = Type.Object({
  ...DecisionAnswer.properties,
  linked: Type.Array(
    Type.Object({
      slot: Type.Integer({ minimum: 0 }),
      filamentProfileId: Type.String(),
      filamentId: Type.String(),
    }),
    { description: 'The links `saveCompatibility` made; empty without it.' },
  ),
});

const CONFIRM_REFUSALS =
  '404 `printer_not_found`; 409 `nothing_to_confirm` when the printer has no reserved start that ' +
  'waits for a confirmation (also while the scheduler is off, when nothing is reserved); 403 ' +
  '`missing_permission` for `saveCompatibility` without `filaments.map`.';

export interface SchedulerRouteDeps {
  loop: SchedulerLoop;
  farm: Pick<FarmRuntime, 'view'>;
  reservations: ReservationStore;
  plates: Pick<PlateRepository, 'version'>;
  plateFiles: Pick<PlateFileRepository, 'files'>;
  colours: Pick<ColourRepository, 'getProfile' | 'linkProfile' | 'listNamed' | 'namedFilaments'>;
  orders: Pick<OrderRepository, 'get'>;
  channels: ChannelRepository;
  accounts: AccountRepository;
}

/** The filament profiles of a plate version's slots and the colours' names, read from the catalog. */
export function slotProfiles(
  deps: Pick<SchedulerRouteDeps, 'plates' | 'plateFiles' | 'colours'>,
): SlotProfiles {
  // Read once for all the decisions of one answer.
  let colourNames: Promise<Map<string, string>> | undefined;
  return {
    colourNames: () => {
      colourNames ??= colourNamesOf(deps.colours);
      return colourNames;
    },
    thumbnailUrl: async (versionId) =>
      (await deps.plateFiles.files(versionId)).thumbnail === null
        ? null
        : `/api/plate-versions/${versionId}/files/thumbnail`,
    slots: async (versionId) => {
      const version = await deps.plates.version(versionId);
      if (version === null) return [];
      const out: Array<{ slot: number; id: string; name: string }> = [];
      for (const slot of version.slots) {
        const profile = await deps.colours.getProfile(slot.filamentProfileId);
        out.push({ slot: slot.slot, id: slot.filamentProfileId, name: profile?.name ?? '' });
      }
      return out;
    },
  };
}

async function reservationOf(
  reservations: ReservationStore,
  printerId: string,
): Promise<Reservation | undefined> {
  return (await reservations.list()).find((reservation) => reservation.printerId === printerId);
}

/** A printer's decision of the last run, as the API shows it. */
export async function printerDecision(
  deps: Pick<SchedulerRouteDeps, 'loop' | 'reservations' | 'plates' | 'plateFiles' | 'colours'>,
  printerId: string,
) {
  return decisionOut(
    deps.loop,
    printerId,
    await reservationOf(deps.reservations, printerId),
    slotProfiles(deps),
  );
}

/**
 * The decisions of printers someone just cleared (H22), so whoever cleared sees at once what comes
 * next. When a plate waited on any of them, it answers once the decision run that saw the clear is
 * done. None while off.
 */
export async function decisionsAfterClear(
  loop: SchedulerLoop,
  deps: Pick<SchedulerRouteDeps, 'reservations' | 'plates' | 'plateFiles' | 'colours'>,
  cleared: ReadonlyArray<{ printerId: string; waited: boolean }>,
): Promise<DecisionOut[]> {
  if (loop.mode() === 'off') return [];
  await Promise.all(
    cleared
      .filter((printer) => printer.waited)
      .map(({ printerId }) => loop.poke({ kind: 'plate_cleared', printerId })),
  );
  const out: DecisionOut[] = [];
  for (const { printerId } of cleared) {
    const decision = await printerDecision({ ...deps, loop }, printerId);
    if (decision !== null) out.push(decision);
  }
  return out;
}

/**
 * The scheduler's decisions over the API (M3 plan Task 7.5): what the engine decided for every
 * printer, the plates it weighed, why an order's plates go or wait, and what people do about a
 * printer's next plate: confirm its start, skip it, or give the printer another. Confirming,
 * skipping and switching work in every mode the scheduler decides in; in `shadow` they change the
 * reservation and the recorded decision and nothing reaches a printer.
 */
export function schedulerRoutes(app: FastifyInstance, deps: SchedulerRouteDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['scheduler'];
  const { loop } = deps;
  const decisionOf = (printerId: string) => printerDecision(deps, printerId);

  /**
   * Confirms the start that waits on a printer, for a person or (with `by` null) at the printer,
   * and with `save` links the plate's unlinked filament profiles to the loaded filament first.
   */
  async function confirm(
    printerId: string,
    by: HoldActor | null,
    save: boolean,
    reply: FastifyReply,
  ) {
    const view = deps.farm.view(printerId);
    if (view === null) {
      return reply.code(404).send(fail('printer_not_found', 'No such printer'));
    }
    const reservation = await reservationOf(deps.reservations, printerId);
    if (
      reservation === undefined ||
      !reservation.awaitsConfirmation ||
      reservation.confirmedAt !== null
    ) {
      return reply
        .code(409)
        .send(fail('nothing_to_confirm', 'Nothing on this printer awaits a start confirmation'));
    }
    const linked: Array<{ slot: number; filamentProfileId: string; filamentId: string }> = [];
    if (save) {
      const version = await deps.plates.version(reservation.versionId);
      const loaded = loadedSlots(view.spool, version?.slots.length ?? 1);
      for (const slot of version?.slots ?? []) {
        const filamentId = loaded.find((entry) => entry.slot === slot.slot)?.filamentId ?? null;
        const profile = await deps.colours.getProfile(slot.filamentProfileId);
        if (filamentId === null || profile === null || profile.filamentIds.length > 0) continue;
        await deps.colours.linkProfile(slot.filamentProfileId, [filamentId]);
        linked.push({ slot: slot.slot, filamentProfileId: slot.filamentProfileId, filamentId });
      }
    }
    try {
      await loop.confirmStart(printerId, by);
    } catch (error) {
      if (!(error instanceof SchedulerConflictError)) throw error;
      return reply
        .code(409)
        .send(fail('nothing_to_confirm', 'Nothing on this printer awaits a start confirmation'));
    }
    return { decision: await decisionOf(printerId), linked };
  }

  api.get(
    '/api/scheduler/decisions',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags,
        description:
          'What the scheduler decided at its last run, one entry per ready printer: a plate to ' +
          'start (with the plates it passed over and why), a wait with its reason, or a bed ' +
          'measurement. Empty while `mode` is `off`. In `shadow` nothing is acted on. The event ' +
          'stream sends `scheduler` when a printer’s decision changes (docs/api/events.md). ' +
          '`reservations` holds the starts the scheduler reserved: one stays from the run that ' +
          'chose it until its run opens, while the printer’s decision may already be a likely one.',
        response: {
          200: Type.Object({
            mode: ModeSchema,
            decisions: Type.Array(DecisionSchema),
            reservations: Type.Array(ReservedStartSchema),
          }),
        },
      },
    },
    async (request) => {
      const shows = shownBy(request.principal);
      const shown = ({ printerId }: { printerId: string }) => {
        const view = deps.farm.view(printerId);
        return shows === null || (view !== null && showsPrinter(shows, view));
      };
      const reservations = await deps.reservations.list();
      const decisions = await decisionsOut(loop, reservations, slotProfiles(deps));
      return {
        mode: loop.mode(),
        decisions: decisions.filter(shown),
        reservations: reservedStartsOut(loop, reservations).filter(shown),
      };
    },
  );

  api.get(
    '/api/printers/:id/candidates',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags,
        description:
          'The plates the scheduler weighed for the printer at its last start decision, the chosen ' +
          'one first. After a person skipped the printer’s next plate or gave it another, the list ' +
          'from before stays until the plate is cleared, so another can still be picked. Empty for ' +
          'a printer that waits, measures or is not ready, and while the scheduler is off.',
        params: IdParams,
        response: {
          200: Type.Object({ candidates: Type.Array(CandidateSchema) }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      if (deps.farm.view(request.params.id) === null) {
        return reply.code(404).send(fail('printer_not_found', 'No such printer'));
      }
      const input = loop.input();
      const options = loop.candidates(request.params.id);
      const thumbnails = await thumbnailsOf(options, input, slotProfiles(deps));
      return { candidates: options.map((option) => candidateOut(option, input, thumbnails)) };
    },
  );

  api.post(
    '/api/printers/:id/start-confirmation',
    {
      config: { permission: 'printers.operate', kiosk: true },
      schema: {
        tags,
        description:
          'Confirms the start the scheduler reserved on the printer and waits for a person: after ' +
          'a print block that does not start by itself, for a plate with a filament change at a ' +
          'pause, a spool to change first, or a slot whose filament profile is linked to no ' +
          'filament. Whatever the reasons, one confirmation covers them, and it freezes the plate: ' +
          'a better one later only shows as passed over. It answers once the decision run that ' +
          `saw it is done. ${CONFIRM_REFUSALS}`,
        params: IdParams,
        body: ConfirmBody,
        response: { 200: ConfirmAnswer, 403: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const { principal } = request;
      const save = request.body.saveCompatibility === true;
      if (save && principal?.permissions.has('filaments.map') !== true) {
        return reply
          .code(403)
          .send(fail('missing_permission', 'Saving the compatibility needs filaments.map'));
      }
      const by =
        principal === null ? null : { userId: principal.userId, username: principal.username };
      return confirm(request.params.id, by, save, reply);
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
          'permissions (`printers.operate`, and `filaments.map` for `saveCompatibility`). 404 ' +
          '`link_not_found` for a chat that is not a linked private chat (a group is not one ' +
          `person). ${CONFIRM_REFUSALS}`,
        params: Type.Object({
          ...ChatParams.properties,
          printerId: Type.String({ format: 'uuid' }),
        }),
        querystring: ActorQuery,
        body: ConfirmBody,
        response: { 200: ConfirmAnswer, 403: ErrorBody, 404: ErrorBody, 409: ErrorBody },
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
      const save = request.body.saveCompatibility === true;
      if (save && !user.permissions.includes('filaments.map')) {
        return reply
          .code(403)
          .send(fail('missing_permission', 'The chat’s user lacks filaments.map'));
      }
      return confirm(
        request.params.printerId,
        { userId: user.userId, username: user.username },
        save,
        reply,
      );
    },
  );

  /** The printer of a request to change its next plate, or the refusal sent. */
  async function nextPlateTarget(printerId: string, reply: FastifyReply): Promise<boolean> {
    if (deps.farm.view(printerId) === null) {
      await reply.code(404).send(fail('printer_not_found', 'No such printer'));
      return false;
    }
    if (loop.mode() === 'off') {
      await reply
        .code(409)
        .send(fail('scheduler_off', 'The scheduler is off, so it plans no next plate'));
      return false;
    }
    return true;
  }

  api.post(
    '/api/printers/:id/next-plate/cancel',
    {
      config: { permission: 'printers.operate' },
      schema: {
        tags,
        description:
          'Skips the printer’s next plate: the scheduler drops its reservation and the printer ' +
          'waits with `cancelled_by_person` until its plate is next cleared or the scheduler’s ' +
          'mode changes. It answers once the decision run that saw it is done. 404 ' +
          '`printer_not_found`; 409 `scheduler_off` while the scheduler is off.',
        params: IdParams,
        response: { 200: DecisionAnswer, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const printerId = request.params.id;
      if (!(await nextPlateTarget(printerId, reply))) return reply;
      const { principal } = request;
      await loop.cancelNext(printerId, {
        userId: principal?.userId ?? '',
        username: principal?.username ?? '',
      });
      return { decision: await decisionOf(printerId) };
    },
  );

  api.put(
    '/api/printers/:id/next-plate',
    {
      config: { permission: 'printers.operate' },
      schema: {
        tags,
        description:
          'Gives the printer `plateId` as its next plate, one of its candidates ' +
          '(`GET /api/printers/{id}/candidates`, or the plates of a printing printer’s likely ' +
          'decision), until its plate is next cleared or the scheduler’s mode changes. A ready ' +
          'printer gets it reserved at once; a printing printer keeps it through the clear that ends ' +
          'its print and gets it reserved then. The pick is logged with who made it. Answers with ' +
          'the new decision. 404 `printer_not_found`; 409 `scheduler_off` while the scheduler is ' +
          'off, and `plate_not_possible` when the printer cannot take that plate (nothing changes).',
        params: IdParams,
        body: Type.Object({ plateId: Type.String({ format: 'uuid' }) }),
        response: { 200: DecisionAnswer, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const printerId = request.params.id;
      if (!(await nextPlateTarget(printerId, reply))) return reply;
      const { principal } = request;
      try {
        await loop.switchNext(printerId, request.body.plateId, {
          userId: principal?.userId ?? '',
          username: principal?.username ?? '',
        });
      } catch (error) {
        if (!(error instanceof SchedulerConflictError)) throw error;
        return reply
          .code(409)
          .send(fail('plate_not_possible', 'The printer cannot take this plate now'));
      }
      return { decision: await decisionOf(printerId) };
    },
  );

  api.get(
    '/api/orders/:id/why',
    {
      config: { permission: 'orders.view' },
      schema: {
        tags,
        description:
          'Why the order’s plates go or wait at the scheduler’s last run (scheduler spec 11.3): ' +
          'the printers whose next plate serves it, and the printers that weighed a plate for it ' +
          'and chose another, with why and by how much idle time. `atRisk` says whether the ' +
          'deadline forecast misses its deadline. Empty while the scheduler is off. 404 ' +
          '`order_not_found`.',
        params: IdParams,
        response: { 200: OrderWhySchema, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if ((await deps.orders.get(request.params.id)) === null) {
        return reply.code(404).send(fail('order_not_found', 'No such order'));
      }
      return orderWhy(loop, request.params.id);
    },
  );
}
