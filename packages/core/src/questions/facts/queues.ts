import type { ConditionGroup } from '../../queue-conditions.ts';
import { conditionsShort, namesWithTeams } from '../../queue-conditions-text.ts';
import type { Team } from '../../teams.ts';
import { cutLines, type FactContext, hidden, lasting, line, when } from './common.ts';

/** A queue from `GET /api/locations/{id}/queues` or `GET /api/printers/{id}/queues`. */
export interface QueueFacts {
  id: string;
  preset: string | null;
  name: string | null;
  conditions: ConditionGroup;
  /** The teams the conditions name. */
  teams: readonly Team[];
  rows: readonly {
    id: string;
    orderId: string | null;
    plateIds: readonly string[];
    progress: Readonly<
      Record<string, { target: number | null; made: number; printing: number; left: number | null }>
    >;
    done: boolean;
  }[];
  end?: { at: string | null; printS: number; plates: number } | null | undefined;
}

export interface QueuesInput {
  /** The queues of every location and of the printers that have their own, in the order they are tried. */
  owners: readonly { name: string; kind: 'location' | 'printer'; queues: readonly QueueFacts[] }[];
  plateNames: ReadonlyMap<string, string>;
  partNames: ReadonlyMap<string, string>;
  orderNames: ReadonlyMap<string, string>;
  people: ReadonlyMap<string, string>;
  productNames: ReadonlyMap<string, string>;
  /** `GET /api/pauses`. */
  pauses: readonly {
    kind: 'queue' | 'row' | 'part' | 'product';
    targetId: string;
    until: string | null;
  }[];
}

const PRESETS: Record<string, string> = {
  manual: 'Manual',
  day: 'Day',
  night: 'Night',
  rest: 'Rest',
};

/** The queues with what is left to print in each. Rows that are done are only counted. */
export function queuesText(input: QueuesInput, ctx: FactContext): string {
  // A team's name says who works here as a login does, so without people both are left out.
  const namesFor = (queue: QueueFacts) =>
    hidden(ctx, 'people') ? new Map<string, string>() : namesWithTeams(input.people, queue.teams);
  type Pause = QueuesInput['pauses'][number];
  const untilWhen = ({ until }: Pause) =>
    `PAUSED until ${until === null ? 'someone resumes it' : when(until, ctx)}`;
  const paused = (kind: Pause['kind'], id: string) => {
    const pause = input.pauses.find((one) => one.kind === kind && one.targetId === id);
    return pause === undefined ? '' : `${untilWhen(pause)}; `;
  };
  const lines = input.owners.flatMap(({ name, kind, queues }) =>
    queues.flatMap((queue) => {
      const title = queue.name ?? PRESETS[queue.preset ?? ''] ?? 'no name';
      const rows = queue.rows.filter((row) => !row.done);
      const conditions = line(
        conditionsShort(queue.conditions, ctx.timeZone, namesFor(queue)),
        300,
      );
      const end =
        queue.end == null
          ? ''
          : `; ${queue.end.plates} plates left, ${lasting(queue.end.printS * 1000)} of printing on one printer, ${queue.end.at === null ? 'its end is beyond what the farm can foresee' : `about done ${when(queue.end.at, ctx)}`}`;
      const head = `Queue "${line(title, 80)}" of ${kind} ${name}: ${paused('queue', queue.id)}takes ${conditions}; ${
        rows.length === 0 ? 'nothing left to print' : `${rows.length} rows`
      }${end}`;
      return [
        head,
        ...rows.map((row, i) => {
          const plates = row.plateIds.map((id) => input.plateNames.get(id) ?? 'a plate');
          const order =
            row.orderId === null || hidden(ctx, 'orders')
              ? ''
              : `, for order "${input.orderNames.get(row.orderId) ?? 'unknown'}"`;
          const progress = Object.entries(row.progress).map(([partId, p]) => {
            const part = input.partNames.get(partId) ?? 'a part';
            const of = p.target === null ? 'no target' : `of ${p.target}`;
            return `${part}: ${p.made} ${of} made, ${p.printing} printing${p.left === null ? '' : `, ${p.left} left to start`}`;
          });
          return `- row ${i + 1} in ${line(title, 80)} of ${kind} ${name}: ${paused('row', row.id)}${plates.map((plate) => `"${line(plate, 120)}"`).join(' or ')}${order}; ${progress.join('; ')}`;
        }),
      ];
    }),
  );
  const stopped = input.pauses.flatMap((pause) => {
    if (pause.kind !== 'part' && pause.kind !== 'product') return [];
    const names = pause.kind === 'part' ? input.partNames : input.productNames;
    const name = names.get(pause.targetId);
    if (name === undefined) return [];
    return [`- ${pause.kind} "${line(name, 120)}": ${untilWhen(pause)}, in every queue`];
  });
  return cutLines(
    [
      lines.length === 0
        ? 'There are no queues.'
        : 'Queues, each owner’s in the order they are tried:',
    ],
    [...lines, ...stopped],
    ctx.search,
  );
}
