/**
 * A Markdown report of a replay (`compare.ts`): how often the engine picks what the person picked,
 * the reasons where it does not, how much earlier it would have started, and one row per start.
 */
import type { Replay, StartComparison, Verdict } from './compare.ts';

export interface ReportOptions {
  /** Where the history came from, as the report should name it. */
  source: string;
  /** The marks file used, if any. */
  marks: string | null;
  /** The farm's time zone; every time in the report is local to it. */
  timeZone: string;
}

const VERDICTS: Array<{ verdict: Verdict; text: string }> = [
  { verdict: 'agree', text: 'the engine starts the same plate' },
  { verdict: 'same_parts', text: 'another plate with the same parts' },
  { verdict: 'other_plate', text: 'another plate' },
  { verdict: 'engine_waits', text: 'the engine starts nothing on that printer' },
  { verdict: 'not_offered', text: "the person's plate is none of the engine's options" },
  { verdict: 'no_plate', text: 'a file the catalog does not know; not compared' },
];

const cell = (text: string) => text.replaceAll('|', '\\|').replaceAll('\n', ' ');

function counts<T>(items: T[]): Array<[T, number]> {
  const map = new Map<T, number>();
  for (const item of items) map.set(item, (map.get(item) ?? 0) + 1);
  return [...map].sort((a, b) => b[1] - a[1]);
}

function percent(part: number, whole: number): string {
  return whole === 0 ? '-' : `${Math.round((part / whole) * 100)} %`;
}

function duration(seconds: number): string {
  const sign = seconds < 0 ? '-' : '';
  const minutes = Math.round(Math.abs(seconds) / 60);
  return minutes < 60
    ? `${sign}${minutes} min`
    : `${sign}${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

/** The share of judged starts the engine agrees with: every start with a known plate. */
export function matchRate(starts: StartComparison[]): { agree: number; judged: number } {
  const judged = starts.filter((s) => s.verdict !== 'no_plate');
  return { agree: judged.filter((s) => s.verdict === 'agree').length, judged: judged.length };
}

export function writeReport(replay: Replay, options: ReportOptions): string {
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone: options.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const local = (at: string | null) =>
    at === null ? '-' : clock.format(new Date(at)).replace(',', '');
  const plateName = (id: string) => replay.plates.find((p) => p.id === id)?.name ?? id;
  const printerName = (id: string) => replay.printers.find((p) => p.id === id)?.name ?? id;
  const orderName = (id: string) => replay.orders.find((o) => o.id === id)?.name ?? id;
  const { starts } = replay;
  const lines: string[] = [];
  const out = (...more: string[]) => lines.push(...more);

  const times = starts.map((s) => s.startAt).sort();
  const { agree, judged } = matchRate(starts);
  out(
    '# Scheduler replay of real starts',
    '',
    `History: ${options.source}. Marks: ${options.marks ?? 'none'}. Times in ${options.timeZone}.`,
    '',
    `${starts.length} starts from ${local(times[0] ?? null)} to ${local(times.at(-1) ?? null)}. ` +
      `The engine picks the person's plate for ${agree} of ${judged} starts with a known plate ` +
      `(${percent(agree, judged)}).`,
    '',
    '## Verdicts',
    '',
    'Each start is judged at the moment just before it, with the farm as the person saw it.',
    '',
    '| Verdict | Starts | Share | Reasons |',
    '|---|---:|---:|---|',
  );
  for (const { verdict, text } of VERDICTS) {
    const group = starts.filter((s) => s.verdict === verdict);
    if (group.length === 0) continue;
    const reasons = counts(group.flatMap((s) => (s.reason === null ? [] : [s.reason])))
      .map(([reason, n]) => `${reason} ${n}`)
      .join(', ');
    out(
      `| \`${verdict}\`: ${text} | ${group.length} | ${percent(group.length, starts.length)} | ${reasons || '-'} |`,
    );
  }

  out(
    '',
    '## By where the start came from',
    '',
    '| Source | Starts | With a known plate | Same plate |',
    '|---|---:|---:|---:|',
  );
  for (const [source, n] of counts(starts.map((s) => s.source))) {
    const rate = matchRate(starts.filter((s) => s.source === source));
    out(
      `| ${cell(source)} | ${n} | ${rate.judged} | ${rate.agree} (${percent(rate.agree, rate.judged)}) |`,
    );
  }

  const late = starts.flatMap((s) => (s.lateS === null ? [] : [s.lateS]));
  const med = median(late);
  out(
    '',
    '## Time',
    '',
    "How much later the person started than the engine would have heated the bed, from the moment the printer became free (its plate cleared). The engine's time is that of the plate it picks, which may not be the person's.",
    '',
    `- starts the engine would have started too: ${late.length}`,
    `- median delay: ${med === null ? '-' : duration(med)}`,
    `- 10 minutes or more: ${late.filter((s) => s >= 600).length}`,
    `- an hour or more: ${late.filter((s) => s >= 3600).length}`,
  );

  out(
    '',
    '## Starts',
    '',
    "Engine: what the engine starts on the person's printer just before the start, and the rule that picked it, or why it waits. Elsewhere: the printer the engine gives the person's plate to instead. Late: the delay of the section above.",
    '',
    '| Start | Printer | Source | Person | Engine | Verdict | Elsewhere | Late |',
    '|---|---|---|---|---|---|---|---:|',
  );
  for (const s of starts) {
    const moment = s.moments.at(-1);
    const choice = moment?.choice;
    const engine =
      choice === undefined || choice.kind === 'none'
        ? '-'
        : choice.kind === 'start'
          ? `${plateName(choice.plateId)} for ${orderName(choice.orderId)} (${choice.rule})`
          : `${choice.kind}: ${choice.reason}`;
    const elsewhere = moment?.plateElsewhere;
    out(
      `| ${local(s.startAt)} | ${cell(s.printerName)} | ${cell(s.source)} | ${cell(s.plateName)} | ${cell(engine)} | ${s.verdict}${s.reason === null ? '' : `: ${s.reason}`} | ${elsewhere == null ? '-' : cell(printerName(elsewhere.printerId))} | ${s.lateS === null ? '-' : duration(s.lateS)} |`,
    );
  }
  return `${lines.join('\n')}\n`;
}
