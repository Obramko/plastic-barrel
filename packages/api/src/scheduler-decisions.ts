/**
 * The answer shape of the scheduler's decisions (scheduler rethink spec 11.1, 11.5, 12.1): what each
 * ready printer starts or why it starts nothing, the sentence for people, and the reasons as data
 * from which the web and the bots build their own words.
 */
import type { DecideInput, Decision, Queue } from '@plastic-barrel/core';
import Type, { type Static } from 'typebox';
import type { ActedDecision } from './player-runtime.ts';
import { DateTime } from './schemas.ts';

const Id = Type.String({ description: 'An id; uuids on a running farm.' });

const QueueRefSchema = Type.Object(
  {
    id: Id,
    name: Type.Union([Type.String(), Type.Null()], {
      description: 'The name a person gave; null shows the preset’s name in the reader’s language.',
    }),
    preset: Type.Union([
      Type.Literal('manual'),
      Type.Literal('day'),
      Type.Literal('night'),
      Type.Literal('rest'),
      Type.Null(),
    ]),
  },
  { description: 'A queue as a decision names it.' },
);

const ConfirmReasonSchema = Type.Union(
  [Type.Literal('block'), Type.Literal('pause_change'), Type.Literal('filament_unmapped')],
  {
    description:
      '`block`: a print block that does not start by itself after it ends. `pause_change`: the plate ' +
      'changes filament at a pause, so someone has to be there. `filament_unmapped`: a slot’s ' +
      'filament profile is linked to no filament yet (spec 10.4).',
  },
);

export const PassedOverSchema = Type.Object(
  {
    queue: QueueRefSchema,
    why: Type.Union(
      [
        Type.Literal('empty'),
        Type.Literal('no_fit'),
        Type.Literal('conditions'),
        Type.Literal('colour'),
        Type.Literal('taken'),
        Type.Literal('declined'),
        Type.Literal('paused'),
      ],
      {
        description:
          '`empty`: no row needs parts. `no_fit`: no variant fits the printer’s profile, tags or ' +
          'blocks. `conditions`: no fitting variant passes the queue’s conditions. `colour`: no row ' +
          'takes the loaded spool. `taken`: printers decided earlier in the same run took what was left. ' +
          '`declined`: the queue’s scheduler gave the printer nothing (rethink spec 11.6b). `paused`: the queue, or every row of it that could print, is paused (11.7).',
      },
    ),
    shift: Type.Optional(
      Type.Object(
        {
          line: Type.Union([
            Type.Literal('only'),
            Type.Literal('notOnly'),
            Type.Literal('someOf'),
            Type.Literal('noneOf'),
          ]),
          listed: Type.Array(Type.String(), { description: 'The people of the line, by user id.' }),
          readyAt: Type.String({
            format: 'date-time',
            description: 'When the first plate that met the other conditions can be taken off.',
          }),
          at: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
            description:
              'When the people below are there: `readyAt`, or the start of the next presence when nobody is there then; null when no presence is known ahead.',
          }),
          userIds: Type.Array(Type.String(), { description: 'Who is there then, by user id.' }),
          unnamed: Type.Boolean({
            description: 'Whether the location’s working hours, nobody in particular, cover it.',
          }),
        },
        {
          description:
            'For `conditions` when that plate failed a line of who is on shift: the first line that failed and who is there (queue who is on shift spec).',
        },
      ),
    ),
  },
  { description: 'A queue the printer passed over, and why (spec 12.1).' },
);

const StartSchema = Type.Object({
  queue: QueueRefSchema,
  rowId: Id,
  orderId: Type.Union([Id, Type.Null()]),
  plateId: Id,
  plateName: Type.Union([Type.String(), Type.Null()]),
  versionId: Id,
  group: Type.Integer({ minimum: 1 }),
  heatAt: DateTime,
  printAt: DateTime,
  endsAt: DateTime,
  readyAt: Type.Unsafe<Date>({
    type: 'string',
    format: 'date-time',
    description: 'When a visit can take the plate: its end plus cooling.',
  }),
  rule: Type.Union(
    [
      Type.Literal('planned_visit'),
      Type.Literal('common_end'),
      Type.Literal('nearest_visit'),
      Type.Literal('order'),
    ],
    {
      description:
        'What chose the variant (spec 7.3): it lands in a planned visit, it ends together with other ' +
        'printers ready at the same moment, it ends nearest a planned visit, or the order of rows and ' +
        'variants.',
    },
  ),
  visitAt: Type.Union([DateTime, Type.Null()], {
    description: 'The visit it lands in or is nearest to; null when none is planned.',
  }),
  withPrinters: Type.Array(Type.Object({ id: Id, name: Type.String() }), {
    description: 'Printers whose plates end in the same visit.',
  }),
  others: Type.Array(
    Type.Object({
      rowId: Id,
      plateId: Id,
      plateName: Type.Union([Type.String(), Type.Null()]),
      readyAt: DateTime,
      why: Type.Union([
        Type.Literal('misses_visit'),
        Type.Literal('farther_from_visit'),
        Type.Literal('not_in_common_end'),
        Type.Literal('later_in_order'),
      ]),
    }),
    { description: 'The candidates of the same group that lost, and why.' },
  ),
  measurementFirst: Type.Union(
    [Type.Object({ endsAt: DateTime, forced: Type.Boolean() }), Type.Null()],
    { description: 'A bed measurement in front of the plate (spec 10.6); null when none.' },
  ),
  awaitsConfirmation: Type.Array(ConfirmReasonSchema, {
    description: 'Why the start waits for a person; empty when it starts by itself.',
  }),
  loadedSpool: Type.Union(
    [
      Type.Object({
        spoolId: Type.Union([Type.String(), Type.Null()]),
        filamentId: Type.Union([Type.String(), Type.Null()]),
        material: Type.String(),
        colour: Type.String({
          description:
            'For a Spoolman spool, hex digits without `#`; for a hand-entered filament, the words a person typed; empty when unknown.',
        }),
        colourName: Type.Union([Type.String(), Type.Null()], {
          description: 'The farm’s name for the colour; null when the farm has none.',
        }),
      }),
      Type.Null(),
    ],
    {
      description: 'For a start that waits for a person: the spool on the printer; null otherwise.',
    },
  ),
  unmappedSlots: Type.Array(
    Type.Object({
      slot: Type.Integer({ minimum: 0 }),
      filamentProfileId: Id,
      filamentProfileName: Type.String(),
    }),
    {
      description:
        'For `filament_unmapped`: the slots whose filament profile is linked to no filament.',
    },
  ),
  confirmation: Type.Union(
    [
      Type.Object({
        confirmedAt: DateTime,
        confirmedBy: Type.Union([Type.String(), Type.Null()], {
          description: 'The user id; null for a confirmation given at the printer.',
        }),
      }),
      Type.Null(),
    ],
    { description: 'The confirmation the start got, or null.' },
  ),
});

export const DecisionSchema = Type.Object({
  printerId: Id,
  printerName: Type.String(),
  kind: Type.Union([Type.Literal('start'), Type.Literal('nothing')]),
  sentence: Type.String({
    description:
      'The decision in one English sentence (spec 12.1), such as “Whiskers takes Wand handles x10 ' +
      'from Day: it ends at 16:40 with Mittens, in the visit at 16:45.” Clients build their own text ' +
      'from the fields.',
  }),
  outcome: Type.Union(
    [
      Type.Literal('started'),
      Type.Literal('waiting'),
      Type.Literal('dropped'),
      Type.Literal('none'),
      Type.Literal('suggested'),
    ],
    {
      description:
        '`started`: the farm started it; with `outcomeReason` `bed_measurement_first` it started the ' +
        'bed measurement in front of the plate, and the plate goes at a later decision. ' +
        '`waiting`: it waits for a person to confirm. `dropped`: the ' +
        'server’s check refused it (`outcomeReason`). `none`: nothing to start. `suggested`: only ' +
        'asked, as the start dialog asks; the farm acts on nothing.',
    },
  ),
  outcomeReason: Type.Union([Type.String(), Type.Null()]),
  passedOver: Type.Array(PassedOverSchema),
  start: Type.Union([StartSchema, Type.Null()], { description: 'For `start`; null otherwise.' }),
  nothing: Type.Union(
    [
      Type.Object({
        why: Type.Union([
          Type.Literal('no_queues'),
          Type.Literal('empty'),
          Type.Literal('no_fit'),
          Type.Literal('conditions'),
          Type.Literal('colour'),
          Type.Literal('taken'),
          Type.Literal('paused'),
          Type.Literal('together'),
        ]),
        together: Type.Optional(
          Type.Object(
            {
              until: DateTime,
              withPrinters: Type.Array(Type.Object({ id: Type.String(), name: Type.String() }), {
                description: 'The printers whose plates the visit still has to clear.',
              }),
              bedTempC: Type.Union([Type.Number(), Type.Null()], {
                description:
                  'The lowest bed temperature among the plates it could take, which its bed heats to while it waits; null when none is known.',
              }),
            },
            {
              description:
                'For `together`: the printer was cleared while the visit under way still has plates to clear, and waits to choose its plate with those printers (rethink spec 7.3a).',
            },
          ),
        ),
        spool: Type.Union([
          Type.Object({
            material: Type.String(),
            colour: Type.Union([Type.String(), Type.Null()], {
              description:
                'The farm’s name for the colour of the spool’s filament, or the words typed for a hand-entered filament; null when it has none.',
            }),
          }),
          Type.Null(),
        ]),
      }),
      Type.Null(),
    ],
    { description: 'For `nothing`: why the printer stays idle (spec 7.5); null otherwise.' },
  ),
});
export type DecisionOut = Static<typeof DecisionSchema>;

function queueRef(
  queues: DecideInput['queues'],
  id: string,
): DecisionOut['passedOver'][number]['queue'] {
  const queue: Queue | undefined = queues.get(id);
  return { id, name: queue?.name ?? null, preset: queue?.preset ?? null };
}

/** A decision as the API answers it, with the names a screen needs. */
export function decisionOut(
  decision: Decision | ActedDecision,
  input: Pick<DecideInput, 'queues' | 'plates' | 'printerNames' | 'printers'>,
): DecisionOut {
  const acted = 'outcome' in decision ? decision : null;
  const name = (id: string) => input.printerNames.get(id) ?? id;
  const plateName = (id: string) => input.plates.get(id)?.name ?? null;
  return {
    printerId: decision.printerId,
    printerName: name(decision.printerId),
    kind: decision.kind,
    sentence: decision.sentence,
    outcome: acted?.outcome ?? 'suggested',
    outcomeReason: acted?.outcomeReason ?? null,
    passedOver: decision.passedOver.map((passed) => ({
      queue: queueRef(input.queues, passed.queueId),
      why: passed.why,
      ...(passed.shift === undefined
        ? {}
        : {
            shift: {
              line: passed.shift.line,
              listed: input.queues.get(passed.queueId)?.shift?.[passed.shift.line] ?? [],
              readyAt: passed.shift.readyAt.toISOString(),
              at: passed.shift.at?.toISOString() ?? null,
              userIds: passed.shift.userIds,
              unnamed: passed.shift.unnamed,
            },
          }),
    })),
    start:
      decision.kind !== 'start'
        ? null
        : {
            queue: queueRef(input.queues, decision.queueId),
            rowId: decision.rowId,
            orderId: decision.orderId,
            plateId: decision.plateId,
            plateName: plateName(decision.plateId),
            versionId: decision.versionId,
            group: decision.group,
            heatAt: decision.heatAt,
            printAt: decision.printAt,
            endsAt: decision.endsAt,
            readyAt: decision.readyAt,
            rule: decision.rule,
            visitAt: decision.visitAt,
            withPrinters: decision.withPrinterIds.map((id) => ({ id, name: name(id) })),
            others: decision.others.map((other) => ({
              ...other,
              plateName: plateName(other.plateId),
            })),
            measurementFirst: decision.measurementFirst,
            awaitsConfirmation: decision.awaitsConfirmation,
            loadedSpool: acted?.details?.loadedSpool ?? null,
            unmappedSlots: acted?.details?.unmappedSlots ?? [],
            confirmation:
              acted?.confirmation == null
                ? null
                : { confirmedAt: acted.confirmation.at, confirmedBy: acted.confirmation.by },
          },
    nothing:
      decision.kind !== 'nothing'
        ? null
        : {
            why: decision.why,
            ...(decision.together === undefined
              ? {}
              : {
                  together: {
                    until: decision.together.until,
                    withPrinters: decision.together.withPrinterIds.map((id) => ({
                      id,
                      name: name(id),
                    })),
                    bedTempC: decision.together.bedTempC,
                  },
                }),
            spool:
              input.printers.find((printer) => printer.id === decision.printerId)?.spool ?? null,
          },
  };
}
