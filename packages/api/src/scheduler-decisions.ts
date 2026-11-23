/**
 * The answer shapes of the scheduler's decisions (M3 plan Task 7.5). No scheduler decides now, so
 * nothing fills them; they stay for the bots, the app and the scheduler that comes next (rethink
 * spec 11.5).
 */
import Type, { type Static } from 'typebox';
import { DateTime } from './schemas.ts';

const NullableDateTime = Type.Union([DateTime, Type.Null()]);
const Id = Type.String({ description: 'An id; uuids on a running farm.' });

const AllocationSchema = Type.Array(
  Type.Object({
    orderId: Id,
    parts: Type.Record(Type.String(), Type.Integer({ minimum: 0 }), {
      description: 'How many of each part, by part id, go to the order.',
    }),
  }),
  { description: 'Who gets the plate’s parts, lead order first (scheduler spec 9.5).' },
);

const ConfirmationReasonSchema = Type.Union(
  [
    Type.Literal('block'),
    Type.Literal('filament_unmapped'),
    Type.Literal('pause_change'),
    Type.Literal('spool_first'),
  ],
  {
    description:
      '`block`: a print block that does not start by itself. `filament_unmapped`: a slot’s filament ' +
      'profile is linked to no filament yet. `pause_change`: the plate changes filament at a pause, ' +
      'so someone has to be there. `spool_first`: the spool is to be changed before the start.',
  },
);

/** One plate the engine weighed for a printer, with what it expects from it. */
export const CandidateSchema = Type.Object({
  plateId: Id,
  /** The plate's name; null when the plate left the catalog since the run. */
  plateName: Type.Union([Type.String(), Type.Null()]),
  versionId: Type.Union([Id, Type.Null()]),
  orderId: Type.String({ description: 'The lead order: the one that ranks the plate.' }),
  allocation: AllocationSchema,
  queuePriority: Type.Integer(),
  orderPriority: Type.Integer(),
  deadlineAtRisk: Type.Boolean({
    description: 'The lead order’s forecast misses its deadline, so it ranks above any priority.',
  }),
  hassle: Type.Union([Type.Literal('calm'), Type.Literal('normal'), Type.Literal('hassle')]),
  heatAt: Type.Unsafe<Date>({
    type: 'string',
    format: 'date-time',
    description: 'When pre-heat would begin.',
  }),
  printAt: DateTime,
  endsAt: DateTime,
  clearAt: Type.Union([DateTime, Type.Null()], {
    description: 'When a person would clear it; null after the last known visit window.',
  }),
  idleS: Type.Number({
    description: 'Idle time of this plate: waiting for a clear, plus waiting for a spool swap.',
  }),
  addedVisits: Type.Integer({
    minimum: 0,
    description:
      'Visits the location would not have without this plate and the plates expected after it, while visits have a price (scheduler spec 18.3); 0 while they are free.',
  }),
  runoutAt: Type.Union([DateTime, Type.Null()], {
    description: 'When the spool would run out mid-print, or null.',
  }),
  spoolFirst: Type.Boolean({ description: 'The spool is changed before the start.' }),
  confirmationReasons: Type.Array(ConfirmationReasonSchema, {
    description: 'Why a person must confirm a start of this plate, apart from print blocks.',
  }),
  grams: Type.Number({ minimum: 0, description: 'Filament the plate takes, all slots together.' }),
  thumbnailUrl: Type.Union([Type.String(), Type.Null()], {
    description: 'The plate version’s thumbnail; null when the file has none or the list has none.',
  }),
});
export type CandidateOut = Static<typeof CandidateSchema>;

const StretchSchema = Type.Object(
  {
    from: DateTime,
    to: NullableDateTime,
    blockIds: Type.Array(Id),
    notes: Type.Array(Type.String()),
  },
  { description: 'A stretch of time in which print blocks keep the printer from starting.' },
);

const UnmappedSlotSchema = Type.Object({
  slot: Type.Integer({ minimum: 0 }),
  filamentProfileId: Id,
  filamentProfileName: Type.String(),
});

const StartSchema = Type.Object({
  plate: CandidateSchema,
  rule: Type.Union(
    [
      Type.Literal('only_option'),
      Type.Literal('priority'),
      Type.Literal('idle_swap'),
      Type.Literal('free_swap'),
      Type.Literal('deadline'),
      Type.Literal('free_time'),
      Type.Literal('kept_reservation'),
      Type.Literal('measurement_first'),
      Type.Literal('frozen'),
      Type.Literal('farm_plan'),
    ],
    { description: 'Why the plate won (scheduler spec 11.1, 18.4).' },
  ),
  farmPlan: Type.Union(
    [
      Type.Object({
        plateId: Id,
        plateName: Type.Union([Type.String(), Type.Null()]),
        visits: Type.Integer({
          description: 'Visits the farm’s plates add until `until` under the plan.',
        }),
        visitsBefore: Type.Integer({
          description: 'The same count with every printer on its own pick.',
        }),
        savedS: Type.Number({
          description:
            'What the plan saves against the printers’ own picks: idle time plus the price of visits, in seconds.',
        }),
        until: DateTime,
      }),
      Type.Null(),
    ],
    {
      description:
        'Set when the farm plan step chose this plate over `plateId`, the printer’s own pick (scheduler spec 18.4); else null.',
    },
  ),
  awaitsConfirmation: Type.Boolean({
    description:
      'The engine wants a person to confirm the start. It waits for one while `confirmation` is null.',
  }),
  confirmationReasons: Type.Array(ConfirmationReasonSchema),
  confirmation: Type.Union(
    [
      Type.Object({
        confirmedAt: DateTime,
        confirmedBy: Type.Union([Type.String(), Type.Null()], {
          description: 'The username; null for a confirmation given at the printer.',
        }),
      }),
      Type.Null(),
    ],
    { description: 'The confirmation the reserved start got, or null.' },
  ),
  frozen: Type.Boolean({
    description:
      'A confirmation froze the plate: a better one shows as `passedOver` but does not replace it.',
  }),
  replaces: Type.Union([Type.Object({ plateId: Id, orderId: Id }), Type.Null()], {
    description: 'The reserved plate this decision replaced, or null.',
  }),
  powerWaitS: Type.Number({ description: 'Seconds the start waits for a power slot.' }),
  thresholdS: Type.Number({
    description: 'How much idle time a lower-priority plate must save to go first.',
  }),
  followUp: Type.Union(
    [
      Type.Object({
        plateId: Id,
        plateName: Type.Union([Type.String(), Type.Null()]),
        orderId: Id,
        heatAt: DateTime,
        endsAt: DateTime,
        clearAt: NullableDateTime,
        idleS: Type.Number(),
      }),
      Type.Null(),
    ],
    { description: 'The plate likely to follow on the printer; not a commitment.' },
  ),
  passedOver: Type.Array(
    Type.Object({
      plate: CandidateSchema,
      reason: Type.Union([
        Type.Literal('swapped_out'),
        Type.Literal('same_priority'),
        Type.Literal('lower_priority'),
        Type.Literal('runout_unattended'),
        Type.Literal('kept_reservation'),
        Type.Literal('hassle_busy'),
      ]),
      savedS: Type.Number({ description: 'Idle time the chosen plate saves against this one.' }),
    }),
    { description: 'The plates the chosen one won against, and why (scheduler spec 11.1).' },
  ),
  stretch: Type.Union([StretchSchema, Type.Null()], {
    description: 'The next blocked stretch that limited the choice, or null.',
  }),
  skipped: Type.Array(
    Type.Object({
      plateId: Id,
      plateName: Type.Union([Type.String(), Type.Null()]),
      endsAt: DateTime,
    }),
    { description: 'Plates left out because they would print too far into `stretch`.' },
  ),
  measurementFirst: Type.Union([Type.Object({ at: DateTime, endsAt: DateTime }), Type.Null()]),
  unmappedSlots: Type.Array(UnmappedSlotSchema, {
    description:
      'For `filament_unmapped`: the plate’s slots whose filament profile is linked to no filament.',
  }),
  loadedSpool: Type.Union(
    [
      Type.Object({
        spoolId: Type.Union([Type.String(), Type.Null()]),
        filamentId: Type.Union([Type.String(), Type.Null()]),
        material: Type.String(),
        colour: Type.String({
          description:
            'For a Spoolman spool, hex digits without `#`; for a hand-entered filament, the words ' +
            'a person typed; empty when unknown.',
        }),
        colourName: Type.Union([Type.String(), Type.Null()], {
          description:
            'The farm’s name for the colour, to show people instead of a code: the named colour of ' +
            'a Spoolman spool’s filament, or a hand-entered filament’s own words; null when the ' +
            'farm has no name for it.',
        }),
      }),
      Type.Null(),
    ],
    { description: 'The spool on the printer when the engine decided; null when none is known.' },
  ),
});

export const DecisionSchema = Type.Object({
  printerId: Id,
  likely: Type.Boolean({
    description:
      'For a printer that prints: the decision the scheduler expects once its plate is cleared, ' +
      'a forecast that nothing reserves or starts. False for a ready printer’s decision.',
  }),
  mode: Type.Union([Type.Literal('shadow'), Type.Literal('on')], {
    description: 'The mode the decision was made in; in `shadow` the farm does not act on it.',
  }),
  kind: Type.Union([Type.Literal('start'), Type.Literal('wait'), Type.Literal('measure')]),
  start: Type.Union([StartSchema, Type.Null()], { description: 'For `start`; null otherwise.' }),
  wait: Type.Union(
    [
      Type.Object({
        reason: Type.String({
          description:
            'Why the printer gets no plate, one reason: such as `no_demand`, `print_block`, ' +
            '`cancelled_by_person` or `over_power_capacity`.',
        }),
        text: Type.Union([Type.String(), Type.Null()], {
          description: 'Free text, such as a guard’s veto.',
        }),
        stretch: Type.Union([StretchSchema, Type.Null()]),
      }),
      Type.Null(),
    ],
    { description: 'For `wait`; null otherwise.' },
  ),
  measure: Type.Union(
    [
      Type.Object({
        reason: Type.Union([Type.Literal('nothing_to_print'), Type.Literal('forced')]),
        at: DateTime,
        endsAt: DateTime,
      }),
      Type.Null(),
    ],
    { description: 'For `measure`; null otherwise.' },
  ),
  explanation: Type.Array(Type.String(), {
    description:
      'The engine’s explanation, one line each, in English (scheduler spec 11.2). Clients build ' +
      'their own text from the fields.',
  }),
});
export type DecisionOut = Static<typeof DecisionSchema>;

/** A start the scheduler holds for a printer (scheduler spec 3.5), as the API shows it. */
export const ReservedStartSchema = Type.Object(
  {
    printerId: Id,
    plateId: Id,
    /** The plate's name; null when the plate left the catalog. */
    plateName: Type.Union([Type.String(), Type.Null()]),
    heatAt: Type.Unsafe<Date>({
      type: 'string',
      format: 'date-time',
      description:
        'When pre-heat begins; for a start that waits for power, when the slot frees up.',
    }),
    printAt: DateTime,
    endsAt: DateTime,
    waitsForPower: Type.Boolean({
      description: 'The pre-heat waits for a power slot, so `heatAt` is later than it could be.',
    }),
    awaitsConfirmation: Type.Boolean({
      description: 'The start waits for a person to confirm it while `confirmation` is null.',
    }),
    confirmation: Type.Union(
      [
        Type.Object({
          confirmedAt: DateTime,
          confirmedBy: Type.Union([Type.String(), Type.Null()], {
            description: 'The username; null for a confirmation given at the printer.',
          }),
        }),
        Type.Null(),
      ],
      { description: 'The confirmation the start got, or null.' },
    ),
    preheatSentAt: Type.Union([DateTime, Type.Null()], {
      description: 'When the printer took the pre-heat command; null before.',
    }),
  },
  {
    description:
      'A start the scheduler holds for a printer from the run that chose it until the printer’s ' +
      'run opens or a later run drops it, whatever later runs decide meanwhile.',
  },
);
export type ReservedStartOut = Static<typeof ReservedStartSchema>;
