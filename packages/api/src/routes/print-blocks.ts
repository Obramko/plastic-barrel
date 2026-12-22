import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type Announcement,
  announcesNothing,
  type BlockScope,
  type BlockTiming,
  blockedStretches,
  type Clock,
  effectiveSettings,
  type FarmRuntime,
  type Location,
  type NotificationKind,
  type PrintBlock,
  type PrintBlockPolicy,
  recipientsOf,
  zoneOf,
} from '@plastic-barrel/core';
import type {
  AccountRepository,
  LocationRepository,
  PlaceRepository,
  PrintBlockRepository,
  ScheduleRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type, { type Static } from 'typebox';
import { fail } from '../errors.ts';
import { shownBy, showsPrinter } from '../kiosk-shows.ts';
import { BLOCK_HORIZON_MS, type PrintBlocks } from '../print-blocks.ts';
import { adminIds, atLocations, onShiftAt } from '../recipients.ts';
import { DateTime, ErrorBody, IdParams } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import { Stretch } from './schedules.ts';

const BlockNotFound = fail('block_not_found', 'No such print block');
const UnknownTarget = fail(
  'unknown_block_target',
  'The location, place or printer the block is set on does not exist',
);
const NOTE_MAX = 200;
/** The longest overrun and pre-heat a block may allow, in minutes. */
const OVERRUN_MAX_MIN = 7 * 24 * 60;
const PREHEAT_MAX_MIN = 24 * 60;

const Scope = Type.Union(
  [
    Type.Object({ kind: Type.Literal('farm') }),
    Type.Object({
      kind: Type.Union([Type.Literal('location'), Type.Literal('place'), Type.Literal('printer')]),
      id: Type.String({ format: 'uuid' }),
    }),
  ],
  {
    description:
      'Where the block applies: the whole farm, one location, one place or one printer. A ' +
      'printer is covered by every block on its chain.',
  },
);

const Policy = Type.Object({
  overrunMin: Type.Integer({
    minimum: 0,
    maximum: OVERRUN_MAX_MIN,
    description:
      'A print may still run this many minutes after the window begins; the scheduler starts no ' +
      'plate expected to end later. 0: prints must end before the window.',
  }),
  preheatBeforeEndMin: Type.Integer({
    minimum: 0,
    maximum: PREHEAT_MAX_MIN,
    description:
      'Pre-heat may begin this many minutes before the window ends, so the print begins as it ' +
      'ends. 0: no pre-heat inside the window.',
  }),
  autoStartAfter: Type.Boolean({
    description:
      'Whether the scheduler starts reserved prints by itself when the window ends. false: each ' +
      'reserved print waits for a start confirmation.',
  }),
  measurementsAllowed: Type.Boolean({
    description:
      'Whether an automatic bed measurement may run inside the window. false: none inside it.',
  }),
});

const PolicyChanges = Type.Partial(Policy, {
  description: 'Fields left out mean 0 or false on a new block, and stay as they are on a change.',
});

export const Recipients = Type.Union([
  Type.Literal('nobody'),
  Type.Literal('on_shift'),
  Type.Literal('location'),
  Type.Literal('admins'),
  Type.Object({ userIds: Type.Array(Type.String({ format: 'uuid' }), { maxItems: 100 }) }),
]);

const AnnounceSchema = Type.Object(
  {
    recipients: Recipients,
    groupChats: Type.Boolean({ description: 'Whether the farm’s group chats get it too.' }),
  },
  {
    description:
      'Whom the author tells (scheduler spec 5.8): nobody, the people on shift during the window, ' +
      'everyone who works at the block’s location (every location for a farm-wide block), the ' +
      'admins, or `{ userIds }` picked by hand. Left out it means nobody and no group chat. The ' +
      'notification names the block’s note as `reason`, and in `hold` who set, changed or lifted ' +
      'it with the note.',
  },
);

const OnceBody = Type.Object({
  kind: Type.Literal('once'),
  from: Type.Optional(
    Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
      description: 'When the window begins; left out or `null` means now.',
    }),
  ),
  until: Type.Optional(
    Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
      description:
        'When the window ends, in the future and after `from`; left out or `null` means until ' +
        'someone lifts the block.',
    }),
  ),
});
const Weekly = Type.Object({
  kind: Type.Literal('weekly'),
  stretches: Type.Array(Stretch, {
    minItems: 1,
    maxItems: 56,
    description:
      'Stretches of local time in the scope’s time zone (the location’s; the farm’s for a ' +
      'farm-wide block, in force on every location at the same instants). A stretch whose end is ' +
      'at or before its start runs past midnight.',
  }),
});
const TimingBody = Type.Union([OnceBody, Weekly]);

const BlockSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  scope: Scope,
  note: Type.String({
    description: 'Why, in the author’s words; people see it, the scheduler never reads it.',
  }),
  timing: Type.Union([
    Type.Object({
      kind: Type.Literal('once'),
      from: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
      until: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
    }),
    Weekly,
  ]),
  policy: Policy,
  announce: AnnounceSchema,
  setById: Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
    description: 'Who set or changed the block last; `null` once that account is deleted.',
  }),
  setBy: Type.String({ description: 'Their username at the time.' }),
  createdAt: DateTime,
});

const WarningSchema = Type.Object({
  printerId: Type.String({ format: 'uuid' }),
  printerName: Type.String(),
  blockId: Type.String({ format: 'uuid' }),
  note: Type.String(),
  endsAt: DateTime,
  limit: DateTime,
});

const StretchSchema = Type.Object({
  from: DateTime,
  to: Type.Union([DateTime, Type.Null()], { description: '`null`: until someone lifts a block.' }),
  blockIds: Type.Array(Type.String({ format: 'uuid' })),
  notes: Type.Array(Type.String(), {
    description: 'The notes of those blocks, in the same order.',
  }),
  policy: Policy,
});

const WarningsDescription =
  'The running prints, whatever the printer’s mode, that will not end before a window’s start ' +
  'plus its overrun, with the print’s expected end and that limit; the same list the event ' +
  '`block_warnings` carries.';

const WithWarnings = Type.Object({
  block: BlockSchema,
  warnings: Type.Array(WarningSchema, { description: WarningsDescription }),
});

type BlockBody = {
  note?: string;
  scope?: Static<typeof Scope>;
  timing?: Static<typeof TimingBody>;
  policy?: Static<typeof PolicyChanges>;
  announce?: Static<typeof AnnounceSchema>;
};

function blockOut(block: PrintBlock) {
  const { timing } = block;
  return {
    id: block.id,
    scope: block.scope,
    note: block.note,
    timing:
      timing.kind === 'once'
        ? {
            kind: 'once' as const,
            from: timing.from?.toISOString() ?? null,
            until: timing.until?.toISOString() ?? null,
          }
        : timing,
    policy: block.policy,
    announce: block.announce,
    setById: block.setById,
    setBy: block.setBy,
    createdAt: block.createdAt,
  };
}

/**
 * The window a body asks for, or why it cannot be: a one-off window begins now when no start is
 * given, ends in the future and after its start.
 */
function timingOf(
  body: Static<typeof TimingBody>,
  now: Date,
): { timing: BlockTiming } | { error: string } {
  if (body.kind === 'weekly') return { timing: { kind: 'weekly', stretches: body.stretches } };
  const from = body.from == null ? now : new Date(body.from);
  const until = body.until == null ? null : new Date(body.until);
  if (until !== null && until.getTime() <= now.getTime()) {
    return { error: 'The window ends in the past' };
  }
  if (until !== null && until.getTime() <= from.getTime()) {
    return { error: 'The window ends before it begins' };
  }
  return { timing: { kind: 'once', from, until } };
}

/**
 * Print blocks (scheduler spec 5): anyone who sees printers reads them, `blocks.manage` sets,
 * changes and lifts them, weekly ones included. Every write can be announced to people the author
 * chooses, and answers with the running prints that will not end in time.
 */
export function printBlockRoutes(
  app: FastifyInstance,
  deps: {
    farm: FarmRuntime;
    blocks: PrintBlocks;
    printBlocks: PrintBlockRepository;
    places: PlaceRepository;
    locations: LocationRepository;
    accounts: AccountRepository;
    schedules: ScheduleRepository;
    settings: SettingsService;
    clock: Clock;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['print-blocks'];

  async function targetExists(scope: BlockScope): Promise<boolean> {
    switch (scope.kind) {
      case 'farm':
        return true;
      case 'location':
        return (await deps.locations.get(scope.id)) !== null;
      case 'place':
        return (await deps.places.get(scope.id)) !== null;
      case 'printer':
        return deps.farm.view(scope.id) !== null;
    }
  }

  /** The locations a block covers: all of them for a farm-wide block. */
  async function locationsOf(scope: BlockScope): Promise<Location[]> {
    const all = deps.farm.locations();
    switch (scope.kind) {
      case 'farm':
        return all;
      case 'location':
        return all.filter((location) => location.id === scope.id);
      case 'place': {
        const place = await deps.places.get(scope.id);
        return all.filter((location) => location.id === place?.locationId);
      }
      case 'printer': {
        const view = deps.farm.view(scope.id);
        return all.filter((location) => location.id === view?.location.id);
      }
    }
  }

  /**
   * The people with presence at a covered location while the block is in force, in the next eight
   * days.
   */
  async function onShift(block: PrintBlock, now: Date): Promise<string[]> {
    const farmZone = effectiveSettings(await deps.settings.farm(), {}).timeZone;
    const end = new Date(now.getTime() + BLOCK_HORIZON_MS);
    const { scope } = block;
    const people = new Set<string>();
    for (const location of await locationsOf(scope)) {
      const chain = {
        printerId: scope.kind === 'printer' ? scope.id : '',
        placeId: scope.kind === 'place' ? scope.id : null,
        locationId: location.id,
      };
      // A lifted block has no stretches, so the window is read as if it were still open.
      const windows = blockedStretches(
        chain,
        [{ ...block, liftedAt: null }],
        { location: zoneOf(location, farmZone), farm: farmZone },
        now,
        end,
      );
      for (const id of await onShiftAt(deps, location, windows, end)) people.add(id);
    }
    return [...people];
  }

  /**
   * Tells the people the author chose, and the group chats if asked; nothing for "nobody". The
   * notification names who set, changed or lifted the block, and its note.
   */
  async function tell(kind: NotificationKind, block: PrintBlock, announcement: Announcement) {
    if (announcesNothing(announcement)) return;
    const now = deps.clock.now();
    const { recipients } = announcement;
    const recipientIds = recipientsOf(announcement, {
      onShift: recipients === 'on_shift' ? await onShift(block, now) : [],
      atLocation:
        recipients === 'location' ? await atLocations(deps, await locationsOf(block.scope)) : [],
      admins: recipients === 'admins' ? await adminIds(deps) : [],
    });
    await deps.farm.announce(
      kind,
      block.note,
      { recipientIds, toGroupChats: announcement.groupChats, toPrivateChats: true },
      {
        hold: { by: block.liftedBy ?? block.setBy, note: block.note, endsAt: null },
        blockId: block.id,
        locationIds:
          block.scope.kind === 'farm'
            ? null
            : (await locationsOf(block.scope)).map((location) => location.id),
      },
    );
  }

  const nobody: Announcement = { recipients: 'nobody', groupChats: false };

  api.get(
    '/api/print-blocks',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags,
        description:
          'The print blocks in force or scheduled: not lifted, and for a one-off block not ' +
          'over. `printers` lists each printer a block covers with its stretches over the next ' +
          'eight days, the windows of all blocks on its chain that overlap or touch merged into ' +
          'one with the strictest policy per field (spec 5.6); a stretch in force is cut at now. ' +
          'Printers no block covers are left out.',
        response: {
          200: Type.Object({
            blocks: Type.Array(BlockSchema),
            printers: Type.Array(
              Type.Object({
                id: Type.String({ format: 'uuid' }),
                name: Type.String(),
                stretches: Type.Array(StretchSchema),
              }),
            ),
          }),
        },
      },
    },
    async (request) => {
      await deps.blocks.load();
      const stretches = deps.blocks.stretches();
      return {
        blocks: deps.blocks.open().map(blockOut),
        printers: deps.farm.views().flatMap((view) => {
          if (!showsPrinter(shownBy(request.principal), view)) return [];
          const own = stretches.get(view.id);
          return own === undefined ? [] : [{ id: view.id, name: view.name, stretches: own }];
        }),
      };
    },
  );

  api.post(
    '/api/print-blocks',
    {
      config: { permission: 'blocks.manage' },
      schema: {
        tags,
        description:
          'Sets a print block: a window in which no new print starts, whatever else is set. ' +
          'Overrun, pre-heat, start by itself and measurements default to 0 or `false` (spec ' +
          '5.3). A one-off window without `from` begins now. 400 `unknown_block_target` when ' +
          'the location, place or printer does not exist, `invalid_request` for an empty note or a ' +
          'malformed window. Announced as `print_block_set` as `announce` says, and answered with ' +
          'the `warnings`: ' +
          WarningsDescription,
        body: Type.Object({
          scope: Scope,
          note: Type.String({ maxLength: NOTE_MAX }),
          timing: TimingBody,
          policy: Type.Optional(PolicyChanges),
          announce: Type.Optional(AnnounceSchema),
        }),
        response: { 201: WithWarnings, 400: ErrorBody },
      },
    },
    async (request, reply) => {
      const principal = request.principal;
      if (principal === null) return reply.code(400).send(fail('invalid_request', 'No caller'));
      const body = request.body;
      const now = deps.clock.now();
      const note = body.note.trim();
      if (note === '') return reply.code(400).send(fail('invalid_request', 'The note is empty'));
      const timing = timingOf(body.timing, now);
      if ('error' in timing) {
        return reply.code(400).send(fail('invalid_request', timing.error));
      }
      if (!(await targetExists(body.scope))) return reply.code(400).send(UnknownTarget);
      const announce = body.announce ?? nobody;
      const block = await deps.printBlocks.create(
        {
          scope: body.scope,
          note,
          timing: timing.timing,
          policy: {
            overrunMin: body.policy?.overrunMin ?? 0,
            preheatBeforeEndMin: body.policy?.preheatBeforeEndMin ?? 0,
            autoStartAfter: body.policy?.autoStartAfter ?? false,
            measurementsAllowed: body.policy?.measurementsAllowed ?? false,
          },
          announce,
          setById: principal.userId,
          setBy: principal.username,
        },
        now,
      );
      await deps.blocks.changed(block.id);
      await tell('print_block_set', block, announce);
      return reply.code(201).send({ block: blockOut(block), warnings: deps.blocks.warnings() });
    },
  );

  api.put(
    '/api/print-blocks/:id',
    {
      config: { permission: 'blocks.manage' },
      schema: {
        tags,
        description:
          'Changes a block in force or scheduled: the fields given are replaced (a `policy` ' +
          'changes only the fields it names) and the caller becomes `setBy`. A block that is ' +
          'lifted, over or unknown answers 404 `block_not_found`. Announced as ' +
          '`print_block_changed` as `announce` says (nobody when left out), and answered with ' +
          'the `warnings`: ' +
          WarningsDescription,
        params: IdParams,
        body: Type.Object({
          scope: Type.Optional(Scope),
          note: Type.Optional(Type.String({ maxLength: NOTE_MAX })),
          timing: Type.Optional(TimingBody),
          policy: Type.Optional(PolicyChanges),
          announce: Type.Optional(AnnounceSchema),
        }),
        response: { 200: WithWarnings, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const principal = request.principal;
      if (principal === null) return reply.code(400).send(fail('invalid_request', 'No caller'));
      const body: BlockBody = request.body;
      const now = deps.clock.now();
      const before = await deps.printBlocks.get(request.params.id);
      if (before === null || before.liftedAt !== null) return reply.code(404).send(BlockNotFound);
      const note = body.note?.trim();
      if (note === '') return reply.code(400).send(fail('invalid_request', 'The note is empty'));
      let timing: BlockTiming | undefined;
      if (body.timing !== undefined) {
        const resolved = timingOf(body.timing, now);
        if ('error' in resolved) {
          return reply.code(400).send(fail('invalid_request', resolved.error));
        }
        timing = resolved.timing;
      }
      if (body.scope !== undefined && !(await targetExists(body.scope))) {
        return reply.code(400).send(UnknownTarget);
      }
      const policy: PrintBlockPolicy | undefined =
        body.policy === undefined ? undefined : { ...before.policy, ...body.policy };
      const block = await deps.printBlocks.update(
        before.id,
        {
          ...(body.scope === undefined ? {} : { scope: body.scope }),
          ...(note === undefined ? {} : { note }),
          ...(timing === undefined ? {} : { timing }),
          ...(policy === undefined ? {} : { policy }),
          ...(body.announce === undefined ? {} : { announce: body.announce }),
          setById: principal.userId,
          setBy: principal.username,
        },
        now,
      );
      if (block === null) return reply.code(404).send(BlockNotFound);
      await deps.blocks.changed(block.id);
      await tell('print_block_changed', block, body.announce ?? nobody);
      return { block: blockOut(block), warnings: deps.blocks.warnings() };
    },
  );

  api.delete(
    '/api/print-blocks/:id',
    {
      config: { permission: 'blocks.manage' },
      schema: {
        tags,
        description:
          'Lifts a block: prints may start again at once. The row stays for the history. 404 ' +
          '`block_not_found` when it is unknown or already lifted. Announced as ' +
          '`print_block_lifted` as `announce` in the body says (nobody when the body or the field is ' +
          'left out).',
        params: IdParams,
        body: Type.Object({ announce: Type.Optional(AnnounceSchema) }),
        response: { 204: Type.Null(), 404: ErrorBody },
      },
      // A DELETE usually has no body; that means "announce to nobody", not a malformed request.
      preValidation: async (request) => {
        request.body ??= {};
      },
    },
    async (request, reply) => {
      const principal = request.principal;
      if (principal === null) return reply.code(404).send(BlockNotFound);
      const block = await deps.printBlocks.lift(
        request.params.id,
        principal.username,
        deps.clock.now(),
      );
      if (block === null) return reply.code(404).send(BlockNotFound);
      await deps.blocks.changed(block.id);
      await tell('print_block_lifted', block, request.body.announce ?? nobody);
      return reply.code(204).send(null);
    },
  );
}
