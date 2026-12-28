/**
 * The input of a decision request as data (scheduler rethink spec 11.6e): the snapshot the player
 * decides on, narrowed to the printers a scheduler is asked about and the queues they were handed,
 * with the parts that are functions in the server turned into data and every object's ids, so a
 * scheduler outside the server can decide on it and read more through the API.
 */
import {
  conditionsToJson,
  type DecideInput,
  type DecidePrinter,
  plateRefusal,
  type QueueRow,
  queueCandidates,
  writeOutTeams,
} from '@plastic-barrel/core';
import Type, { type Static } from 'typebox';
import { type PlayerSnapshot, takesRow } from './player-input.ts';
import { PassedOverSchema } from './scheduler-decisions.ts';
import { ConditionsJson, repeatsOut, SpoolmanWeightFields } from './schemas.ts';

const Id = Type.String({ description: 'An id; uuids on a running farm.' });
const Time = Type.String({ format: 'date-time' });
const NullableTime = Type.Union([Time, Type.Null()]);

const CandidateSchema = Type.Object(
  {
    rowId: Id,
    plateId: Id,
    versionId: Type.Union([Id, Type.Null()], {
      description: 'The version the farm would print; null for a plate with none it can print.',
    }),
    group: Type.Integer({ description: 'The row’s group, 1 first: the person’s priority.' }),
    position: Type.Integer({ description: 'The row’s place among the rows of its group.' }),
    variant: Type.Integer({ description: 'The plate’s place among the row’s variants, 0 first.' }),
    printAt: NullableTime,
    endsAt: NullableTime,
    readyAt: Type.Union([Time, Type.Null()], {
      description: 'When a visit can take it off: its end plus the printer’s cooling.',
    }),
    refusal: Type.Union([Type.String(), Type.Null()], {
      description:
        'Null when the printer may start it now. Otherwise why not, as the server would drop it: ' +
        '`row_done`, `row_closed`, `no_fit` (profile or tags), `colour` (the loaded spool), ' +
        '`print_blocked`, `conditions` (the queue’s), `filament` (a person has to say first whether ' +
        'the loaded filament suits it; named anyway, the start waits for one), or a start check’s ' +
        'code such as `no_file`.',
    }),
  },
  { description: 'A plate of a row the printer was handed, started now.' },
);

const PrinterSchema = Type.Object({
  id: Id,
  name: Type.String(),
  locationId: Id,
  placeId: Type.Union([Id, Type.Null()]),
  profileId: Type.Union([Id, Type.Null()]),
  tags: Type.Array(Type.String()),
  coolingS: Type.Integer({ description: 'How long a finished plate cools before it comes off.' }),
  startS: Type.Integer({ description: 'From the decision to the first layer: heating and mesh.' }),
  queueIds: Type.Array(Id, {
    description:
      'The queues it was handed: the one it reached and those right after it on the same scheduler.',
  }),
  walked: Type.Array(PassedOverSchema, {
    description: 'The queues the farm passed before them, and why.',
  }),
  block: Type.Union(
    [
      Type.Object({
        endsAt: NullableTime,
        preheatS: Type.Integer(),
        autoStart: Type.Boolean(),
      }),
      Type.Null(),
    ],
    { description: 'The print block it is under now; a start heats now and prints at its end.' },
  ),
  blocks: Type.Array(Type.Object({ from: Time, to: NullableTime }), {
    description: 'Its print block stretches for the next eight days; `to` null for an open one.',
  }),
  spool: Type.Union([
    Type.Object({
      spoolId: Type.Union([Id, Type.Null()]),
      filamentId: Type.Union([Id, Type.Null()]),
      material: Type.String(),
      colour: Type.Union([Type.String(), Type.Null()]),
      remainingG: Type.Union([Type.Number(), Type.Null()]),
      ...SpoolmanWeightFields,
    }),
    Type.Null(),
  ]),
  takesRowIds: Type.Array(Id, {
    description:
      'The rows of its queues whose colour rules its loaded spool meets, with a plate sliced for its material.',
  }),
  candidates: Type.Array(CandidateSchema),
});

const ProgressSchema = Type.Object({
  target: Type.Union([Type.Integer(), Type.Null()], {
    description:
      'The target of a row outside orders; the cap of a row from an order, null for none.',
  }),
  made: Type.Integer(),
  printing: Type.Integer(),
  left: Type.Integer(),
  order: Type.Optional(
    Type.Object(
      {
        needed: Type.Integer(),
        made: Type.Integer(),
        printing: Type.Integer(),
        left: Type.Integer(),
      },
      { description: 'The order’s counter of the part, the same on every row from the order.' },
    ),
  ),
});

/** Progress as a request tells it: the dates of an order are the player's own rule. */
function withoutDates(
  progress: QueueRow['progress'],
): Record<string, Static<typeof ProgressSchema>> {
  return Object.fromEntries(
    Object.entries(progress).map(([partId, part]) => {
      if (part.order === undefined) return [partId, part];
      const { dates: _, ...order } = part.order;
      return [partId, { ...part, order }];
    }),
  );
}

const QueueSchema = Type.Object({
  id: Id,
  name: Type.Union([Type.String(), Type.Null()]),
  preset: Type.Union([Type.String(), Type.Null()]),
  owner: Type.Object({
    kind: Type.Union([Type.Literal('location'), Type.Literal('printer')]),
    id: Id,
  }),
  conditions: ConditionsJson,
  schedulerId: Type.String(),
  rows: Type.Array(
    Type.Object({
      id: Id,
      orderId: Type.Union([Id, Type.Null()]),
      group: Type.Integer(),
      position: Type.Integer(),
      plateIds: Type.Array(Id),
      targets: Type.Record(Type.String(), Type.Union([Type.Integer(), Type.Null()]), {
        description: 'Parts by part id; on a row from an order the cap, null for none.',
      }),
      progress: Type.Record(Type.String(), ProgressSchema, {
        description: 'By part id, with what this run already gave out counted as printing.',
      }),
      done: Type.Boolean(),
    }),
  ),
});

export const RequestInputSchema = Type.Object(
  {
    now: Time,
    printers: Type.Array(PrinterSchema, { description: 'The printers asked about.' }),
    queues: Type.Array(QueueSchema, { description: 'The queues the printers were handed.' }),
    plates: Type.Array(
      Type.Object({
        id: Id,
        name: Type.String(),
        versionId: Type.Union([Id, Type.Null()]),
        profileId: Type.Union([Id, Type.Null()]),
        requiredTags: Type.Array(Type.String()),
        printS: Type.Union([Type.Integer(), Type.Null()]),
        filamentG: Type.Union([Type.Number(), Type.Null()]),
        yields: Type.Record(Type.String(), Type.Integer(), { description: 'Parts by part id.' }),
        repeats: Type.Union(
          [
            Type.Object({
              passes: Type.Union([Type.Integer(), Type.Null()], {
                description:
                  'How many times the file prints the plate; null for a file without an end.',
              }),
            }),
            Type.Null(),
          ],
          {
            description:
              'Set for a file that prints its plate several times: `printS`, `filamentG` and `yields` are then for one time, and a start is one print of the plate. The farm asks again before each pass ends: the same plate goes on, any other answer ends the file. Null for any other file.',
          },
        ),
      }),
    ),
    orders: Type.Array(Type.Object({ id: Id, state: Type.String() })),
    locations: Type.Array(
      Type.Object({
        id: Id,
        zone: Type.String(),
        presence: Type.Array(Type.Object({ from: Time, to: Time })),
        presenceEnd: NullableTime,
        visits: Type.Array(
          Type.Object({ at: Time, opensAt: Time, latestAt: Time, printerIds: Type.Array(Id) }),
        ),
        toleranceS: Type.Integer(),
        waiting: Type.Array(Type.Object({ printerId: Id, readyAt: Time }), {
          description: 'Printers that print or wait to be cleared, with when each plate is ready.',
        }),
      }),
    ),
  },
  { description: 'A decision request’s input (rethink spec 11.6e).' },
);
export type RequestInputOut = Static<typeof RequestInputSchema>;

/** The server's start checks of a plate version on a printer: a refusal code, or null. */
export interface CandidateChecks {
  startRefusal(printerId: string, versionId: string): Promise<string | null>;
}

const iso = (at: Date | null): string | null =>
  at === null || Number.isNaN(at.getTime()) || at.getTime() >= 8.64e15 ? null : at.toISOString();

async function candidatesOf(
  printer: DecidePrinter,
  input: DecideInput,
  checks: CandidateChecks | undefined,
): Promise<RequestInputOut['printers'][number]['candidates']> {
  const out: RequestInputOut['printers'][number]['candidates'] = [];
  for (const queueId of printer.queueIds) {
    const queue = input.queues.get(queueId);
    if (queue === undefined) continue;
    const allowed = queueCandidates(queue, printer, input, new Map());
    const rows = [...queue.rows].sort((a, b) => a.group - b.group || a.position - b.position);
    for (const row of rows) {
      if (row.done) continue;
      for (const [variant, plateId] of row.plateIds.entries()) {
        const plate = input.plates.get(plateId);
        const candidate = allowed.find((one) => one.rowId === row.id && one.plateId === plateId);
        let refusal: string | null =
          candidate === undefined ? plateRefusal(queue, row, plateId, printer, input) : null;
        const versionId = plate?.versionId ?? null;
        if (refusal === null && versionId !== null && checks !== undefined) {
          refusal = await checks.startRefusal(printer.id, versionId);
        }
        out.push({
          rowId: row.id,
          plateId,
          versionId,
          group: row.group,
          position: row.position,
          variant,
          printAt: iso(candidate?.printAt ?? null),
          endsAt: iso(candidate?.endsAt ?? null),
          readyAt: iso(candidate?.readyAt ?? null),
          refusal: refusal ?? (candidate === undefined ? 'no_fit' : null),
        });
      }
    }
  }
  return out;
}

/**
 * The input of a request to a scheduler about `input.printers`, each with the queues it was handed
 * (spec 11.6e), as plain data: times as ISO strings, the functions of the server's printers as the
 * facts behind them, and per printer every plate of its queues with whether it may start now.
 */
export async function requestInputOut(
  input: DecideInput,
  snapshot: Pick<PlayerSnapshot, 'waiting' | 'facts' | 'auto'>,
  checks?: CandidateChecks,
): Promise<RequestInputOut> {
  const queueIds = new Set(input.printers.flatMap((printer) => printer.queueIds));
  const queues = [...queueIds].flatMap((id) => {
    const queue = input.queues.get(id);
    return queue === undefined ? [] : [queue];
  });
  const plateIds = new Set(queues.flatMap((queue) => queue.rows.flatMap((row) => row.plateIds)));
  const orderIds = new Set(
    queues.flatMap((queue) =>
      queue.rows.flatMap((row) => (row.orderId === null ? [] : [row.orderId])),
    ),
  );
  const locationIds = new Set(input.printers.map((printer) => printer.locationId));
  const printers: RequestInputOut['printers'] = [];
  for (const printer of input.printers) {
    const facts = snapshot.facts?.printers.get(printer.id);
    const rows = queues.flatMap((queue) => (printer.queueIds.includes(queue.id) ? queue.rows : []));
    printers.push({
      id: printer.id,
      name: printer.name,
      locationId: printer.locationId,
      placeId: facts?.placeId ?? null,
      profileId: printer.profileId,
      tags: printer.tags,
      coolingS: printer.coolingS,
      startS: printer.startS,
      queueIds: printer.queueIds,
      walked: (printer.walked ?? []).map((passed) => {
        const queue = input.queues.get(passed.queueId);
        return {
          queue: { id: passed.queueId, name: queue?.name ?? null, preset: queue?.preset ?? null },
          why: passed.why,
        };
      }),
      block:
        printer.block === null
          ? null
          : {
              endsAt: iso(printer.block.endsAt),
              preheatS: printer.block.preheatS,
              autoStart: printer.block.autoStart,
            },
      blocks: (facts?.blocks ?? []).map((one) => ({
        from: one.from.toISOString(),
        to: iso(one.to),
      })),
      spool: facts?.spool ?? null,
      takesRowIds: rows.filter((row) => takesRow(printer, row)).map((row) => row.id),
      candidates: await candidatesOf(printer, input, checks),
    });
  }
  return {
    now: input.now.toISOString(),
    printers,
    queues: queues.map((queue) => ({
      id: queue.id,
      name: queue.name,
      preset: queue.preset,
      owner: queue.owner,
      // An outside scheduler gets people, so it needs to know nothing about teams.
      conditions: conditionsToJson(writeOutTeams(queue.conditions, queue.teams)),
      schedulerId: queue.schedulerId,
      rows: queue.rows.map((row) => ({
        id: row.id,
        orderId: row.orderId,
        group: row.group,
        position: row.position,
        plateIds: row.plateIds,
        targets: row.targets,
        progress: withoutDates(row.progress),
        done: row.done,
      })),
    })),
    plates: [...plateIds].flatMap((id) => {
      const plate = input.plates.get(id);
      if (plate === undefined) return [];
      return [
        {
          id: plate.id,
          name: plate.name,
          versionId: plate.versionId,
          profileId: plate.profileId,
          requiredTags: plate.requiredTags,
          // A slicer estimate or a history median comes with a fraction; the schema says seconds.
          printS: plate.printS === null ? null : Math.round(plate.printS),
          filamentG: snapshot.facts?.plateGrams.get(plate.id) ?? null,
          yields: plate.yields,
          repeats: repeatsOut(plate.repeat),
        },
      ];
    }),
    orders: [...orderIds].map((id) => ({ id, state: input.orders.get(id) ?? 'unknown' })),
    locations: [...locationIds].flatMap((id) => {
      const location = input.locations.get(id);
      if (location === undefined) return [];
      const here = new Set(
        snapshot.auto.filter((printer) => printer.locationId === id).map((printer) => printer.id),
      );
      return [
        {
          id,
          zone: location.zone,
          presence: location.presence.map((window) => ({
            from: window.from.toISOString(),
            to: window.to.toISOString(),
          })),
          presenceEnd: iso(location.presenceEnd),
          visits: location.visits.map((visit) => ({
            at: visit.at.toISOString(),
            opensAt: visit.opensAt.toISOString(),
            latestAt: visit.latestAt.toISOString(),
            printerIds: visit.printerIds,
          })),
          toleranceS: location.toleranceS,
          waiting: [...snapshot.waiting]
            .filter(([printerId]) => here.has(printerId))
            .map(([printerId, readyAt]) => ({ printerId, readyAt: readyAt.toISOString() })),
        },
      ];
    }),
  };
}
