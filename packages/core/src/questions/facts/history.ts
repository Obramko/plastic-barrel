import {
  by,
  cutLines,
  dayOf,
  type FactContext,
  hidden,
  lasting,
  moment,
  OUTCOMES,
  starter,
} from './common.ts';
import { printed } from './printers.ts';

/** How far back the history goes. */
export const HISTORY_DAYS = 7;

export interface HistoryInput {
  /** `GET /api/print-runs`, newest first. */
  runs: readonly {
    id: string;
    printerName: string;
    plate: { name: string } | null;
    path: string | null;
    source: string;
    startedByName: string | null;
    state: string;
    outcome: string | null;
    reason: string | null;
    yields: Readonly<Record<string, number>>;
    rejects: Readonly<Record<string, number>>;
    reachedAt: Readonly<Record<string, string>>;
    createdAt: string;
    /** Its place in a file that prints the plate several times, each time a print. */
    loop?: { pass: number } | null;
  }[];
  /** Whether the list was cut at the farm's limit, so that older prints are missing. */
  cut: boolean;
  /** Plates cleared in the same days. */
  cleared: readonly { runId: string | null; by: string | null; at: Date }[];
  partNames: ReadonlyMap<string, string>;
}

function counted(names: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => `${name} ${count}`)
    .join(', ');
}

/** The prints of the last 7 days: totals by day and by printer, then every print, newest first. */
export function historyText(input: HistoryInput, ctx: FactContext): string {
  const from = ctx.now.getTime() - HISTORY_DAYS * 86_400_000;
  const startOf = (run: HistoryInput['runs'][number]) =>
    new Date(run.reachedAt.printing ?? run.createdAt);
  const endOf = (run: HistoryInput['runs'][number]) =>
    run.reachedAt.ended === undefined ? null : new Date(run.reachedAt.ended);
  const runs = input.runs.filter((run) => (endOf(run) ?? ctx.now).getTime() >= from);
  const ended = runs.filter((run) => run.state === 'ended');
  const cleared = input.cleared.filter(({ at }) => at.getTime() >= from);

  const days = new Map<string, typeof ended>();
  for (const run of ended) {
    const day = dayOf(endOf(run) ?? startOf(run), ctx);
    days.set(day, [...(days.get(day) ?? []), run]);
  }
  const totals = [...days].map(([day, list]) => {
    const made = new Map<string, { count: number; rejected: number }>();
    for (const run of list) {
      if (run.outcome !== 'complete') continue;
      for (const [partId, count] of Object.entries(run.yields)) {
        const sum = made.get(partId) ?? { count: 0, rejected: 0 };
        sum.count += count;
        sum.rejected += run.rejects[partId] ?? 0;
        made.set(partId, sum);
      }
    }
    const parts = [...made].map(
      ([partId, { count, rejected }]) =>
        `${count} × ${input.partNames.get(partId) ?? 'a part'}${rejected === 0 ? '' : ` (${rejected} of them rejected)`}`,
    );
    const who = cleared
      .filter(({ at }) => dayOf(at, ctx) === day)
      .map((one) => one.by ?? 'unknown');
    const clears = hidden(ctx, 'people') ? `${who.length}` : counted(who);
    return `Prints that ended ${day}: ${list.length} (${counted(list.map((run) => OUTCOMES[run.outcome ?? ''] ?? 'result unknown'))})${
      parts.length === 0 ? '' : `; printed ${parts.join(', ')}`
    }${who.length === 0 ? '' : `; plates cleared: ${clears}`}`;
  });

  const lines = runs.map((run) => {
    const start = startOf(run);
    const end = endOf(run);
    const clear = cleared.find((one) => one.runId === run.id);
    const rejects = Object.entries(run.rejects).filter(([, count]) => count > 0);
    const who = starter(run, ctx);
    const pass = run.loop == null ? '' : `, pass ${run.loop.pass} of a file that repeats the plate`;
    return `- ${run.printerName}: ${printed(run)}${pass}, ${[
      `started ${moment(start, ctx)}${who === null ? '' : ` by ${who}`}`,
      end === null
        ? 'not ended yet'
        : `${OUTCOMES[run.outcome ?? ''] ?? 'ended'} ${moment(end, ctx)} after ${lasting(end.getTime() - start.getTime())}`,
      ...(run.outcome === 'error' && run.reason !== null
        ? [`reason: ${(ctx.clean?.(run.reason) ?? run.reason).replaceAll('_', ' ')}`]
        : []),
      ...rejects.map(
        ([partId, count]) => `rejected ${count} × ${input.partNames.get(partId) ?? 'a part'}`,
      ),
      ...(clear === undefined
        ? []
        : [`cleared ${moment(clear.at, ctx)}${by(clear.by, ctx, ' by ')}`]),
    ].join('; ')}`;
  });

  return cutLines(
    [
      `The last ${HISTORY_DAYS} days: ${ended.length} prints ended.`,
      ...(input.cut ? [`Only the latest ${input.runs.length} prints are counted here.`] : []),
      ...(ended.length === 0
        ? []
        : [`Prints by printer: ${counted(ended.map((run) => run.printerName))}`]),
      ...totals,
    ],
    lines,
    ctx.search,
  );
}
