import {
  type Decision,
  explain,
  type Option,
  type Reservation,
  type SchedulerInput,
  type SchedulerMode,
} from '@plastic-barrel/core';
import Type, { type Static } from 'typebox';
import { spoolColourName } from './colour-names.ts';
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

/** What the catalog says about plates and filaments that a decision shows. */
export interface SlotProfiles {
  /** The filament profile of each slot of a plate version, with its name. */
  slots(versionId: string): Promise<Array<{ slot: number; id: string; name: string }>>;
  /** Where a plate version's thumbnail is served; null when its file has none. */
  thumbnailUrl(versionId: string): Promise<string | null>;
  /** The farm's name for each Spoolman filament's colour, by filament id (`colourNamesOf`). */
  colourNames(): Promise<ReadonlyMap<string, string>>;
}

/** What a decision is read from: the loop's last run. */
export interface DecisionSource {
  decisions(): ReadonlyMap<string, Decision>;
  /** What printing printers would likely get once cleared (`SchedulerLoop.likely`). */
  likely(): ReadonlyMap<string, Decision>;
  input(): SchedulerInput | null;
  mode(): SchedulerMode;
}

/** A plate the engine weighed, as the API shows it. */
export function candidateOut(
  option: Option,
  input: SchedulerInput | null,
  thumbnails: ReadonlyMap<string, string | null> = new Map(),
): CandidateOut {
  const plate = input?.plates.find((candidate) => candidate.id === option.plateId);
  return {
    plateId: option.plateId,
    plateName: plate?.name ?? null,
    versionId: plate?.versionId ?? null,
    orderId: option.orderId,
    allocation: option.allocation.map((share) => ({ orderId: share.orderId, parts: share.parts })),
    queuePriority: option.queuePriority,
    orderPriority: option.orderPriority,
    deadlineAtRisk: option.deadlineAtRisk,
    hassle: option.hassle,
    heatAt: option.heatAt,
    printAt: option.printAt,
    endsAt: option.endsAt,
    clearAt: option.clearAt,
    idleS: option.idleS,
    addedVisits: option.addedVisits,
    runoutAt: option.runoutAt,
    spoolFirst: option.spoolFirst,
    confirmationReasons: option.confirmationReasons,
    grams: plate?.filamentG ?? 0,
    thumbnailUrl: plate === undefined ? null : (thumbnails.get(plate.versionId) ?? null),
  };
}

/** The thumbnails of the plates of `options`, by version id. */
export async function thumbnailsOf(
  options: readonly Option[],
  input: SchedulerInput | null,
  profiles: Pick<SlotProfiles, 'thumbnailUrl'>,
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  for (const option of options) {
    const plate = input?.plates.find((candidate) => candidate.id === option.plateId);
    if (plate === undefined || out.has(plate.versionId)) continue;
    out.set(plate.versionId, await profiles.thumbnailUrl(plate.versionId));
  }
  return out;
}

const iso = (at: Date) => at.toISOString();

/**
 * A printer's decision of the last run as the API shows it, with the confirmation of its
 * reservation. Null when the printer has none: it is not ready, or the scheduler is off.
 */
export async function decisionOut(
  source: DecisionSource,
  printerId: string,
  reservation: Reservation | undefined,
  profiles: SlotProfiles,
): Promise<DecisionOut | null> {
  const ready = source.decisions().get(printerId);
  const decision = ready ?? source.likely().get(printerId);
  const input = source.input();
  const mode = source.mode();
  if (decision === undefined || input === null || mode === 'off') return null;
  const base = {
    printerId,
    likely: ready === undefined,
    mode,
    start: null,
    wait: null,
    measure: null,
    explanation: explain(decision, input, iso),
  };
  if (decision.kind === 'wait') {
    return {
      ...base,
      kind: 'wait',
      wait: {
        reason: decision.reason,
        text: decision.text ?? null,
        stretch: decision.stretch === undefined ? null : stretchOut(decision.stretch),
      },
    };
  }
  if (decision.kind === 'measure') {
    return {
      ...base,
      kind: 'measure',
      measure: { reason: decision.reason, at: decision.at, endsAt: decision.endsAt },
    };
  }
  const plateName = (plateId: string) =>
    input.plates.find((plate) => plate.id === plateId)?.name ?? null;
  const reserved =
    ready !== undefined && reservation?.plateId === decision.chosen.plateId
      ? reservation
      : undefined;
  const plate = input.plates.find((candidate) => candidate.id === decision.chosen.plateId);
  const printer = input.printers.find((candidate) => candidate.id === printerId);
  const unmapped =
    plate === undefined || !decision.confirmationReasons.includes('filament_unmapped')
      ? []
      : await unmappedSlots(plate.versionId, plate.slots, profiles);
  const { followUp } = decision.chosen;
  const thumbnails = await thumbnailsOf(
    [decision.chosen, ...decision.passedOver.map((entry) => entry.option)],
    input,
    profiles,
  );
  return {
    ...base,
    kind: 'start',
    start: {
      plate: candidateOut(decision.chosen, input, thumbnails),
      rule: decision.rule,
      farmPlan:
        decision.farmPlan === null
          ? null
          : {
              plateId: decision.farmPlan.plateId,
              plateName: plateName(decision.farmPlan.plateId),
              visits: decision.farmPlan.visits,
              visitsBefore: decision.farmPlan.visitsBefore,
              savedS: decision.farmPlan.savedS,
              until: decision.farmPlan.until,
            },
      awaitsConfirmation: decision.awaitsConfirmation,
      confirmationReasons: decision.confirmationReasons,
      confirmation:
        reserved?.confirmedAt == null
          ? null
          : { confirmedAt: reserved.confirmedAt, confirmedBy: reserved.confirmedBy },
      frozen: decision.frozen,
      replaces: decision.replaces,
      powerWaitS: decision.powerWaitS,
      thresholdS: decision.thresholdS,
      followUp:
        followUp === null
          ? null
          : {
              plateId: followUp.plateId,
              plateName: plateName(followUp.plateId),
              orderId: followUp.orderId,
              heatAt: followUp.heatAt,
              endsAt: followUp.endsAt,
              clearAt: followUp.clearAt,
              idleS: followUp.idleS,
            },
      passedOver: decision.passedOver.map((entry) => ({
        plate: candidateOut(entry.option, input, thumbnails),
        reason: entry.reason,
        savedS: entry.savedS,
      })),
      stretch: decision.stretch === null ? null : stretchOut(decision.stretch),
      skipped: decision.skipped.map((entry) => ({
        plateId: entry.plateId,
        plateName: plateName(entry.plateId),
        endsAt: entry.endsAt,
      })),
      measurementFirst: decision.measurementFirst,
      unmappedSlots: unmapped,
      loadedSpool:
        printer?.spool == null
          ? null
          : {
              spoolId: printer.spool.id,
              filamentId: printer.spool.filamentId,
              material: printer.spool.material,
              colour: printer.spool.colour,
              colourName: spoolColourName(printer.spool, await profiles.colourNames()),
            },
    },
  };
}

function stretchOut(stretch: {
  from: Date;
  to: Date | null;
  blockIds: string[];
  notes: string[];
}): Static<typeof StretchSchema> {
  return { from: stretch.from, to: stretch.to, blockIds: stretch.blockIds, notes: stretch.notes };
}

/** The slots of a version whose filament profile no filament is linked to yet. */
async function unmappedSlots(
  versionId: string,
  slots: ReadonlyArray<{ slot: number; compatibleFilamentIds: string[] | null }>,
  profiles: SlotProfiles,
): Promise<Static<typeof UnmappedSlotSchema>[]> {
  const unlinked = new Set(
    slots.filter((slot) => slot.compatibleFilamentIds === null).map((slot) => slot.slot),
  );
  if (unlinked.size === 0) return [];
  return (await profiles.slots(versionId))
    .filter((slot) => unlinked.has(slot.slot))
    .map((slot) => ({
      slot: slot.slot,
      filamentProfileId: slot.id,
      filamentProfileName: slot.name,
    }));
}

/** The decisions of every printer the last run decided, sorted by printer id. */
export async function decisionsOut(
  source: DecisionSource,
  reservations: readonly Reservation[],
  profiles: SlotProfiles,
): Promise<DecisionOut[]> {
  const byPrinter = new Map(
    reservations.map((reservation) => [reservation.printerId, reservation]),
  );
  const out: DecisionOut[] = [];
  const printerIds = new Set([...source.decisions().keys(), ...source.likely().keys()]);
  for (const printerId of [...printerIds].sort()) {
    const decision = await decisionOut(source, printerId, byPrinter.get(printerId), profiles);
    if (decision !== null) out.push(decision);
  }
  return out;
}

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

/**
 * The starts the scheduler holds, sorted by printer id; none while it is off. Whether a start waits
 * for power comes from the printer's decision of the last run for the same plate, else from the run
 * that chose the start.
 */
export function reservedStartsOut(
  source: DecisionSource,
  reservations: readonly Reservation[],
): ReservedStartOut[] {
  if (source.mode() === 'off') return [];
  const input = source.input();
  return [...reservations]
    .sort((a, b) => a.printerId.localeCompare(b.printerId))
    .map((reservation) => {
      const decided = source.decisions().get(reservation.printerId);
      const powerWaitS =
        decided?.kind === 'start' && decided.chosen.plateId === reservation.plateId
          ? decided.powerWaitS
          : reservation.decision.powerWaitS;
      return {
        printerId: reservation.printerId,
        plateId: reservation.plateId,
        plateName: input?.plates.find((plate) => plate.id === reservation.plateId)?.name ?? null,
        heatAt: reservation.heatAt,
        printAt: reservation.printAt,
        endsAt: reservation.endsAt,
        waitsForPower: typeof powerWaitS === 'number' && powerWaitS > 0,
        awaitsConfirmation: reservation.awaitsConfirmation,
        confirmation:
          reservation.confirmedAt === null
            ? null
            : { confirmedAt: reservation.confirmedAt, confirmedBy: reservation.confirmedBy },
        preheatSentAt: reservation.preheatSentAt,
      };
    });
}

/** Where an order stands in the last decision run (spec 11.3). */
export const OrderWhySchema = Type.Object({
  orderId: Id,
  atRisk: Type.Boolean({
    description: 'The deadline forecast says the order misses its deadline.',
  }),
  mode: Type.Union([Type.Literal('off'), Type.Literal('shadow'), Type.Literal('on')]),
  printers: Type.Array(
    Type.Object({
      printerId: Id,
      role: Type.Union([Type.Literal('chosen'), Type.Literal('passed_over')], {
        description:
          '`chosen`: the printer’s next plate serves the order. `passed_over`: a plate for the order ' +
          'lost to the printer’s chosen one.',
      }),
      plate: CandidateSchema,
      reason: Type.String({
        description:
          'For `chosen` the rule that chose the plate, for `passed_over` why it lost (as `passedOver[].reason` of a decision).',
      }),
      savedS: Type.Union([Type.Number(), Type.Null()], {
        description: 'For `passed_over`, the idle time the chosen plate saves against it.',
      }),
      chosenPlateId: Type.Union([Id, Type.Null()], {
        description: 'For `passed_over`, the plate that won.',
      }),
    }),
  ),
});
export type OrderWhyOut = Static<typeof OrderWhySchema>;

/**
 * Why an order's plates go or wait in the last decision run: every printer whose next plate serves
 * it, and every printer that weighed a plate for it and chose another (scheduler spec 11.3).
 */
export function orderWhy(
  source: DecisionSource & { atRisk(): ReadonlySet<string> },
  orderId: string,
): OrderWhyOut {
  const input = source.input();
  const serves = (option: Option) =>
    option.orderId === orderId || option.allocation.some((share) => share.orderId === orderId);
  const printers: OrderWhyOut['printers'] = [];
  for (const decision of source.decisions().values()) {
    if (decision.kind !== 'start') continue;
    if (serves(decision.chosen)) {
      printers.push({
        printerId: decision.printerId,
        role: 'chosen',
        plate: candidateOut(decision.chosen, input),
        reason: decision.rule,
        savedS: null,
        chosenPlateId: null,
      });
      continue;
    }
    for (const entry of decision.passedOver) {
      if (!serves(entry.option)) continue;
      printers.push({
        printerId: decision.printerId,
        role: 'passed_over',
        plate: candidateOut(entry.option, input),
        reason: entry.reason,
        savedS: entry.savedS,
        chosenPlateId: decision.chosen.plateId,
      });
    }
  }
  printers.sort((a, b) => a.printerId.localeCompare(b.printerId));
  return { orderId, atRisk: source.atRisk().has(orderId), mode: source.mode(), printers };
}
