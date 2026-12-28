/**
 * The answer shape of the scheduler's decisions (scheduler rethink spec 11.1, 11.5, 12.1): what each
 * ready printer starts or why it starts nothing, the sentence for people, and the reasons as data
 * from which the web and the bots build their own words.
 */
import {
  type ConditionResult,
  conditionsToJson,
  type DecideInput,
  type Decision,
  emptyConditions,
  misfitSpool,
  type Queue,
  spoolDetailText,
  spoolLabelParts,
  type TriedConditions,
} from '@plastic-barrel/core';
import Type, { type Static } from 'typebox';
import type { ActedDecision, ConfirmDetails } from './player-runtime.ts';
import { ConditionsJson, DateTime, LinkSuggestionSchema, TeamSchema } from './schemas.ts';

const Id = Type.String({ description: 'An id; uuids on a running farm.' });

export const QueueRefSchema = Type.Object(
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
  [
    Type.Literal('block'),
    Type.Literal('pause_change'),
    Type.Literal('filament_unmapped'),
    Type.Literal('filament_not_linked'),
  ],
  {
    description:
      '`block`: a print block that does not start by itself after it ends. `pause_change`: the plate ' +
      'changes filament at a pause, so someone has to be there. `filament_unmapped`: a slot’s ' +
      'filament profile is linked to no filament yet. `filament_not_linked`: the profile is linked ' +
      'to other filaments than the one loaded, which is of the right material (spec 6.5a, 10.4).',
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
        Type.Literal('filament'),
      ],
      {
        description:
          '`empty`: no row needs parts. `no_fit`: no variant fits the printer’s profile, tags or ' +
          'blocks. `conditions`: no fitting variant passes the queue’s conditions. `colour`: no row ' +
          'takes the loaded spool. `taken`: printers decided earlier in the same run took what was left. ' +
          '`declined`: the queue’s scheduler gave the printer nothing (rethink spec 11.6b). `paused`: the queue, or every row of it that could print, is paused (11.7). `filament`: all it could start waits for a person to say whether the loaded filament suits the plate (6.5b).',
      },
    ),
    tried: Type.Optional(
      Type.Object(
        {
          printAt: Type.String({ format: 'date-time' }),
          endsAt: Type.String({ format: 'date-time' }),
          readyAt: Type.String({
            format: 'date-time',
            description: 'When the plate can be taken off: its end plus cooling.',
          }),
          conditions: ConditionsJson,
          teams: Type.Optional(
            Type.Array(TeamSchema, {
              description:
                'The teams the tree names, with their people at the decision; left out of decisions made before teams.',
            }),
          ),
          result: Type.Unsafe<ConditionResultJson>({
            type: 'object',
            additionalProperties: true,
            description:
              'The result of every node of `conditions` for the plate, after its NOT: `{"pass":bool,"children":[...]}` in the order of the tree. A who-is-on-shift condition adds `here`: `{"at":ISO time or null,"userIds":[...],"unnamed":bool}`, who is at the location when the plate can be taken off.',
          }),
        },
        {
          description:
            'For `conditions`: the first plate that fitted the printer, when it would print, and the queue’s tree with a tick or a cross on every node (queue condition groups spec).',
        },
      ),
    ),
  },
  { description: 'A queue the printer passed over, and why (spec 12.1).' },
);

const LoadedSpoolSchema = Type.Object({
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
  label: Type.String({
    description:
      'The spool’s label on one line, as the farm’s settings say: the filament name or the colour name, then the maker, `№` and the number, and the comment, joined by ` · `.',
  }),
});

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
        Type.Literal('shorter'),
        Type.Literal('ends_without_people'),
        Type.Literal('not_for_date'),
        Type.Literal('more_kits_made'),
      ]),
    }),
    {
      description:
        'The candidates of the same group that lost, and why. `shorter` and `ends_without_people`: ' +
        'a longer variant of the same row, ready while people are here, stood for the row (spec ' +
        '7.3d). `not_for_date`: it makes nothing its order lacks for the nearest date, and another ' +
        'plate of the order does. `more_kits_made`: it was as good as the chosen plate, whose part ' +
        'has fewer kits in the order they share.',
    },
  ),
  lackingBy: Type.Optional(
    Type.Union([DateTime, Type.Null()], {
      description:
        'The date the order lacks parts for, when that dropped other plates of the order from the ' +
        'choice; null otherwise. Absent in log entries from before orders had several dates.',
    }),
  ),
  measurementFirst: Type.Union(
    [Type.Object({ endsAt: DateTime, forced: Type.Boolean() }), Type.Null()],
    { description: 'A bed measurement in front of the plate (spec 10.6); null when none.' },
  ),
  awaitsConfirmation: Type.Array(ConfirmReasonSchema, {
    description: 'Why the start waits for a person; empty when it starts by itself.',
  }),
  loadedSpool: Type.Union([LoadedSpoolSchema, Type.Null()], {
    description:
      'For a start that waits for a person: the spool on the printer, or on the tool that prints the plate; null otherwise and for a plate that several tools print.',
  }),
  loadedTools: Type.Optional(
    Type.Array(
      Type.Object({
        tool: Type.Integer({ minimum: 0 }),
        spool: Type.Union([LoadedSpoolSchema, Type.Null()]),
        untracked: Type.Union([Type.String(), Type.Null()], {
          description: 'The filaments of a tool without tracking in words; null otherwise.',
        }),
      }),
      {
        description:
          'For a start that waits for a person, of a plate that several tools print: what each holds. Absent for any other.',
      },
    ),
  ),
  unmappedSlots: Type.Array(
    Type.Object({
      slot: Type.Integer({ minimum: 0 }),
      tool: Type.Optional(
        Type.Union([Type.Integer({ minimum: 0 }), Type.Null()], {
          description:
            'The tool that prints the slot; null on a printer that keeps one spool. Absent in log entries from before spools per tool.',
        }),
      ),
      filamentProfileId: Id,
      filamentProfileName: Type.String(),
      suggestion: Type.Optional(
        Type.Union([LinkSuggestionSchema, Type.Null()], {
          description:
            'The links the farm proposes for the profile; null without a close enough profile. ' +
            'Absent in log entries from before proposals.',
        }),
      ),
    }),
    {
      description:
        'For `filament_unmapped`: the slots whose filament profile is linked to no filament.',
    },
  ),
  notLinkedSlots: Type.Optional(
    Type.Array(
      Type.Object({
        slot: Type.Integer({ minimum: 0 }),
        tool: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()], {
          description: 'The tool that prints the slot; null on a printer that keeps one spool.',
        }),
        filamentProfileId: Id,
        filamentProfileName: Type.String(),
        filamentId: Type.Union([Type.String(), Type.Null()], {
          description:
            'The loaded filament, which `saveCompatibility` links; null without tracking, when the farm does not know it.',
        }),
        filamentName: Type.Union([Type.String(), Type.Null()]),
      }),
      {
        description:
          'For `filament_not_linked`: the slots whose filament profile is not linked to the filament loaded. Absent without any.',
      },
    ),
  ),
  waitId: Type.Optional(
    Type.String({
      description:
        'While the start waits: names it with its plate and the spool on the printer. Send it back ' +
        'with the confirmation, so it counts for nothing else.',
    }),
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
        'bed measurement in front of the plate, and the plate goes at a later decision, and with ' +
        '`repeats_end_first` it ends the repeated print on the printer, and the plate goes once its ' +
        'pass is over. ' +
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
          Type.Literal('heat'),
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
        emptyTools: Type.Optional(
          Type.Array(Type.Integer({ minimum: 0 }), {
            description:
              'The empty tools of a printer with several that a fitting plate of its queues needs; ' +
              'absent when there are none.',
          }),
        ),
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

/** A node's result as JSON. */
export interface ConditionResultJson {
  pass: boolean;
  children?: ConditionResultJson[];
  here?: { at: string | null; userIds: string[]; unnamed: boolean };
}

function resultOut(result: ConditionResult): ConditionResultJson {
  return {
    pass: result.pass,
    ...(result.children === undefined ? {} : { children: result.children.map(resultOut) }),
    ...(result.here === undefined
      ? {}
      : {
          here: {
            at: result.here.at?.toISOString() ?? null,
            userIds: result.here.userIds,
            unnamed: result.here.unnamed,
          },
        }),
  };
}

function triedOut(tried: TriedConditions, queue: Queue | undefined) {
  return {
    printAt: tried.printAt.toISOString(),
    endsAt: tried.endsAt.toISOString(),
    readyAt: tried.readyAt.toISOString(),
    conditions: conditionsToJson(queue?.conditions ?? emptyConditions()),
    teams: queue?.teams ?? [],
    result: resultOut(tried.result),
  };
}

/**
 * A decision as the API answers it, with the names a screen needs. `planned` is what a person has to
 * know for a start nobody acted on yet; a decision the farm acted on carries its own.
 */
export function decisionOut(
  decision: Decision | ActedDecision,
  input: Pick<DecideInput, 'queues' | 'plates' | 'printerNames' | 'printers'>,
  planned: ConfirmDetails | null = null,
): DecisionOut {
  const acted = 'outcome' in decision ? decision : null;
  const details = acted?.details ?? planned;
  const name = (id: string) => input.printerNames.get(id) ?? id;
  const plateName = (id: string) => input.plates.get(id)?.name ?? null;
  const printer = input.printers.find((one) => one.id === decision.printerId);
  const { spool, emptyTools } =
    printer === undefined
      ? { spool: null, emptyTools: [] }
      : misfitSpool(printer, decision.passedOver);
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
      ...(passed.tried === undefined
        ? {}
        : { tried: triedOut(passed.tried, input.queues.get(passed.queueId)) }),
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
            lackingBy: decision.lackingBy,
            measurementFirst: decision.measurementFirst,
            awaitsConfirmation: decision.awaitsConfirmation,
            loadedSpool: details?.loadedSpool ?? null,
            ...(details === null || details.loadedTools.length === 0
              ? {}
              : { loadedTools: details.loadedTools }),
            unmappedSlots: details?.unmappedSlots ?? [],
            ...(details === null || details.notLinkedSlots.length === 0
              ? {}
              : { notLinkedSlots: details.notLinkedSlots }),
            ...(acted?.waitId === undefined ? {} : { waitId: acted.waitId }),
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
            spool,
            ...(emptyTools.length === 0 ? {} : { emptyTools }),
          },
  };
}

type LoadedSpoolOut = NonNullable<NonNullable<DecisionOut['start']>['loadedSpool']>;

/**
 * A decision the log stored, in the shape the API answers today. The log keeps what `decisionOut`
 * gave when it wrote the row, and rows outlive that shape: a start written before the spool label
 * (spool label design) has a spool without `label`, and one such row would fail the answer's schema
 * for the whole page. Null for a row that holds no decision, such as an outside scheduler's answer
 * dropped before it became one.
 */
export function storedDecisionOut(reasons: unknown): DecisionOut | null {
  if (reasons === null || typeof reasons !== 'object' || !('printerId' in reasons)) return null;
  const decision = reasons as DecisionOut;
  const spool = decision.start?.loadedSpool as
    | (Omit<LoadedSpoolOut, 'label'> & { label?: unknown })
    | null
    | undefined;
  if (decision.start == null || spool == null || typeof spool.label === 'string') return decision;
  return {
    ...decision,
    start: { ...decision.start, loadedSpool: { ...spool, label: storedSpoolLabel(spool) } },
  };
}

/**
 * The label of a spool stored without one. The row has neither the farm's settings nor Spoolman's
 * filament name and maker, so the material, the colour and the spool's number stand in.
 */
function storedSpoolLabel(spool: Omit<LoadedSpoolOut, 'label'>): string {
  return spoolDetailText(
    spoolLabelParts(
      {
        source: spool.spoolId === null ? 'manual' : 'spoolman',
        id: spool.spoolId,
        material: spool.material,
        colour: spool.colour,
        colourName: spool.colourName,
      },
      {
        spoolTitle: 'colourName',
        spoolShowVendor: 'off',
        spoolShowNumber: 'on',
        spoolShowComment: 'off',
      },
    ),
  );
}
