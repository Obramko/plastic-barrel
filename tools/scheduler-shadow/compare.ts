import type { LoggedDecision } from '@plastic-barrel/core';

/** A print a person or the printer started, as the farm's print runs record it. */
export interface RealStart {
  runId: string;
  printerId: string;
  printerName: string;
  /** When the run opened: the moment the start was asked for. */
  at: Date;
  /** `manager` for a start from the manager, `printer` from the printer's screen, `external` for one the farm adopted. */
  source: string;
  /** The account that started it; null when the farm does not know. */
  startedBy: string | null;
  /** Null for an external file the catalog does not know. */
  plateId: string | null;
  versionId: string | null;
}

/** How the real start compares with what the shadow engine said for the printer just before. */
export type Verdict =
  /** The engine wanted the same plate. */
  | 'same_plate'
  /** The engine wanted another plate. */
  | 'other_plate'
  /** The engine would have let the printer wait. */
  | 'engine_waited'
  /** The engine would have measured the bed. */
  | 'engine_measured'
  /** The engine left the printer out, for example because its plate was not cleared yet. */
  | 'engine_skipped'
  /** The scheduler was off. */
  | 'engine_off'
  /** No decision was recorded for the printer before the start. */
  | 'no_record';

export interface ComparedStart {
  start: RealStart;
  /** The printer's last recorded decision at or before the start; null without one. */
  engine: LoggedDecision | null;
  verdict: Verdict;
  /**
   * For an engine start: how much later the person started than the engine would have begun its
   * pre-heat, in seconds; negative when the person was earlier. Null otherwise.
   */
  lateS: number | null;
}

function verdictOf(start: RealStart, engine: LoggedDecision | null): Verdict {
  if (engine === null) return 'no_record';
  if (engine.mode === 'off') return 'engine_off';
  switch (engine.kind) {
    case 'start':
      return engine.plateId !== null && engine.plateId === start.plateId
        ? 'same_plate'
        : 'other_plate';
    case 'wait':
      return 'engine_waited';
    case 'measure':
      return 'engine_measured';
    default:
      return 'engine_skipped';
  }
}

/**
 * For each real start, the shadow engine's last decision for that printer at or before the moment
 * of the start, and how the two compare. Starts come back oldest first.
 */
export function compareStarts(starts: RealStart[], entries: LoggedDecision[]): ComparedStart[] {
  const byPrinter = new Map<string, LoggedDecision[]>();
  for (const entry of [...entries].sort((a, b) => a.decidedAt.getTime() - b.decidedAt.getTime())) {
    const list = byPrinter.get(entry.printerId) ?? [];
    list.push(entry);
    byPrinter.set(entry.printerId, list);
  }
  return [...starts]
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .map((start) => {
      const engine =
        (byPrinter.get(start.printerId) ?? [])
          .filter((entry) => entry.decidedAt.getTime() <= start.at.getTime())
          .at(-1) ?? null;
      const verdict = verdictOf(start, engine);
      const lateS =
        engine?.kind === 'start' && engine.mode !== 'off' && engine.heatAt !== null
          ? Math.round((start.at.getTime() - engine.heatAt.getTime()) / 1000)
          : null;
      return { start, engine, verdict, lateS };
    });
}

/** Names to show in place of ids; an id without a name shows as itself. */
export interface Names {
  plates: Map<string, string>;
  orders: Map<string, string>;
  users: Map<string, string>;
}

const VERDICT_TEXT: Record<Verdict, string> = {
  same_plate: 'same plate',
  other_plate: 'other plate',
  engine_waited: 'engine would wait',
  engine_measured: 'engine would measure',
  engine_skipped: 'engine left it out',
  engine_off: 'scheduler off',
  no_record: 'no record',
};

function duration(seconds: number): string {
  const sign = seconds < 0 ? '-' : '';
  const minutes = Math.round(Math.abs(seconds) / 60);
  return minutes < 60
    ? `${sign}${minutes} min`
    : `${sign}${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** A cell of a Markdown table: no line breaks, no column separators. */
function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');
}

/**
 * The comparison as a Markdown report: a summary by verdict, then one row per real start with
 * what the engine had said for that printer, when, and why.
 */
export function renderReport(
  compared: ComparedStart[],
  names: Names,
  formatTime: (at: Date) => string,
  range: { from: Date; to: Date },
): string {
  const name = (map: Map<string, string>, id: string | null) =>
    id === null ? '' : (map.get(id) ?? id);
  const lines = [
    '# Shadow scheduler against real starts',
    '',
    `Starts from ${formatTime(range.from)} to ${formatTime(range.to)}: ${compared.length}.`,
    '',
    '| Verdict | Starts |',
    '|---|---|',
  ];
  const counts = new Map<Verdict, number>();
  for (const row of compared) counts.set(row.verdict, (counts.get(row.verdict) ?? 0) + 1);
  for (const [verdict, text] of Object.entries(VERDICT_TEXT) as Array<[Verdict, string]>) {
    const count = counts.get(verdict) ?? 0;
    if (count > 0) lines.push(`| ${text} | ${count} |`);
  }
  const late = compared.flatMap((row) => (row.lateS === null ? [] : [row.lateS]));
  if (late.length > 0) {
    const sorted = [...late].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] as number;
    lines.push(
      '',
      `Where the engine had a plate ready, people started a median ${duration(median)} after its pre-heat time.`,
    );
  }
  lines.push(
    '',
    '| Started | Printer | Plate started | By | Engine said | Engine plate | Order | Pre-heat at | Late by | Decided at | Why |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
  );
  for (const { start, engine, verdict, lateS } of compared) {
    const by = start.startedBy === null ? start.source : name(names.users, start.startedBy);
    const said =
      engine === null
        ? VERDICT_TEXT[verdict]
        : `${VERDICT_TEXT[verdict]} (${engine.kind}: ${engine.reason})`;
    lines.push(
      `| ${[
        formatTime(start.at),
        start.printerName,
        start.plateId === null ? 'external file' : name(names.plates, start.plateId),
        by,
        said,
        name(names.plates, engine?.plateId ?? null),
        name(names.orders, engine?.orderId ?? null),
        engine?.heatAt == null ? '' : formatTime(engine.heatAt),
        lateS === null ? '' : duration(lateS),
        engine === null ? '' : formatTime(engine.decidedAt),
        engine?.explanation.join(' / ') ?? '',
      ]
        .map(cell)
        .join(' | ')} |`,
    );
  }
  return `${lines.join('\n')}\n`;
}
