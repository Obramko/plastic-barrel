import {
  cleanLogEnd,
  type FactContext,
  type FarmRuntime,
  hidePrivate,
  holdsStop,
  type PrintDetails,
  type PrinterLogFacts,
  printDetailsText,
  printerLogText,
  recogniseStop,
} from '@plastic-barrel/core';
import type { AccountRepository, PrinterRepository, PrintRunRepository } from '@plastic-barrel/db';
import type { ReadAs } from '../read-as.ts';
import { redactText } from '../redact.ts';
import {
  type CollectedText,
  type FactsFor,
  type QuestionSubject,
  type SubjectFacts,
  within,
} from './facts.ts';

/** How much of the end of a printer's log the farm reads, and how long it waits for it. */
const LOG_READ_BYTES = 2 * 1024 * 1024;
const LOG_READ_MS = 5000;
/** How far back a question about a printer looks into what the farm logged of it. */
const LOOK_BACK_MS = 24 * 3600 * 1000;
/** What the farm logged this close to a print belongs to the print. */
const AROUND_PRINT_MS = 10 * 60_000;
/** How far from a print's end a stop still ended it. */
const RUN_STOP_MS = 60_000;
const ENTRIES_READ = 200;

export interface SubjectDeps {
  readAs: ReadAs;
  farm: Pick<FarmRuntime, 'logEnd' | 'hostInfo'>;
  printers: Pick<PrinterRepository, 'get'>;
  runs: Pick<PrintRunRepository, 'get'>;
  accounts: Pick<AccountRepository, 'listUsers'>;
  /** Whether the farm agreed to send the end of a printer's log. */
  sendsLog: () => Promise<boolean>;
  onError: (error: unknown, what: string) => void;
}

type LogEntry = PrinterLogFacts & { id: string };
type Run = PrintDetails['run'] & {
  id: string;
  printerId: string | null;
  versionId: string | null;
  stopCause: string | null;
};
interface Explanation {
  what: string;
  together: { sentence: string } | null;
  checks: string[];
}

const isStop = ({ condition }: LogEntry) =>
  condition === 'klipper_shutdown' || condition === 'klipper_error';

/** Reads what the farm knows of one printer or print, as the person who asks. */
class SubjectReader {
  readonly #deps: SubjectDeps;
  readonly #to: FactsFor;
  readonly #ctx: FactContext;

  constructor(deps: SubjectDeps, to: FactsFor) {
    this.#deps = deps;
    this.#to = to;
    this.#ctx = to.ctx;
  }

  async #read<T>(url: string): Promise<T | null> {
    const { status, body } = await within(this.#to.signal, this.#deps.readAs(this.#to.person, url));
    if (status >= 500) this.#to.missed?.(url);
    return status === 200 ? (body as T) : null;
  }

  async run(id: string): Promise<Run | null> {
    return this.#read<Run>(`/api/print-runs/${id}`);
  }

  async entries(printerId: string): Promise<LogEntry[]> {
    const url = `/api/printers/${printerId}/log?limit=${ENTRIES_READ}`;
    return (await this.#read<LogEntry[]>(url)) ?? [];
  }

  /** What to hide in the words of the subject's printer. */
  async hidden(subject: QuestionSubject): Promise<string[]> {
    const printerId =
      subject.type === 'printer' ? subject.id : (await this.run(subject.id))?.printerId;
    return printerId == null ? [] : this.private(printerId);
  }

  /** What names the printer's host, its files and the farm's people, to hide in a printer's words. */
  async private(printerId: string): Promise<string[]> {
    const [printer, users, runs] = await Promise.all([
      this.#deps.printers.get(printerId),
      this.#deps.accounts.listUsers(),
      this.#read<{ path: string | null }[]>(`/api/print-runs?limit=50&printerId=${printerId}`),
    ]);
    const files = (runs ?? []).flatMap(({ path }) => {
      if (path === null) return [];
      const name = path.split('/').at(-1) ?? path;
      return [path, name, name.replace(/\.\w+$/, '')];
    });
    const host = printer === null ? [] : [new URL(printer.baseUrl).hostname];
    const hostname = this.#deps.farm.hostInfo(printerId)?.hostname;
    const names = [...host, ...(hostname == null ? [] : [hostname]), ...files];
    const logins = users.map(({ username }) => username);
    // One or two letters are in every line, so they go only for a reader who is not to see people.
    const all = this.#ctx.hides?.has('people') === true;
    return [
      ...new Set([
        ...names.filter((name) => name.length > 2),
        ...logins.filter((login) => all || login.length > 2),
      ]),
    ];
  }

  /** Klipper's message whole, and the farm's own explanation when it knows the stop. */
  async stop(message: string | null, explanationUrl: string, hide: readonly string[]) {
    const known = await this.#read<Explanation>(`${explanationUrl}?language=en`);
    const lines = [
      ...(message === null ? [] : [`Klipper says: ${hidePrivate(oneLine(message), hide)}`]),
      ...(known === null
        ? ['The farm has no explanation of its own for this message.']
        : [
            `What it means: ${known.what}`,
            ...(known.together === null ? [] : [known.together.sentence]),
            `What to check, in order: ${known.checks.map((check, i) => `${i + 1}. ${check}`).join(' ')}`,
          ]),
    ];
    return lines.join('\n');
  }

  /**
   * The end of the printer's log; null when the farm did not agree to send it. Lines that do not
   * reach back to a stop that is over tell nothing of it, so they stay at home.
   */
  async logEnd(
    printerId: string,
    { clearedAt }: LogEntry,
    hide: readonly string[],
  ): Promise<CollectedText | null> {
    if (!(await this.#deps.sendsLog())) return null;
    const signal = AbortSignal.any([this.#to.signal, AbortSignal.timeout(LOG_READ_MS)]);
    let text: string | null = null;
    try {
      const read = await within(signal, this.#deps.farm.logEnd(printerId, LOG_READ_BYTES, signal));
      if (read !== null && clearedAt !== null && !holdsStop(read)) {
        text = "The printer's log no longer reaches back to that stop.";
      } else if (read !== null) {
        text = cleanLogEnd(read, hide);
      }
    } catch (error) {
      this.#deps.onError(error, "the printer's log");
    }
    return {
      title: "The end of the printer's own log, up to the stop",
      text: text ?? "The printer's log could not be read.",
    };
  }

  async print(run: Run, hide: readonly string[]): Promise<string> {
    const [record, settings, parts] = await Promise.all([
      this.#deps.runs.get(run.id),
      run.versionId === null
        ? null
        : this.#read<PrintDetails['settings']>(`/api/plate-versions/${run.versionId}/settings`),
      this.#read<{ id: string; name: string }[]>('/api/parts'),
    ]);
    return printDetailsText(
      {
        run,
        printedS: record?.printedS ?? null,
        nozzleTargets: record?.nozzleTargets ?? {},
        settings,
        partNames: new Map((parts ?? []).map(({ id, name }) => [id, name])),
      },
      this.#ctx,
      hide,
    );
  }

  log(entries: readonly LogEntry[], hide: readonly string[]): string {
    return printerLogText(entries, this.#ctx, hide);
  }
}

const present = (blocks: readonly (CollectedText | null)[]) =>
  blocks.filter((block) => block !== null);

/**
 * The facts of `base` with what a question about one printer or print needs besides: the last stop
 * with the farm's explanation, what the farm logged, how the print went and, when the farm agreed,
 * the end of the printer's log (explain printer stops spec, "What the AI gets"). What a printer said
 * is cleaned in all of them, also in those of `base`. What cannot be read is left out, so the
 * question is still answered from the rest.
 */
export function detailedSubject(base: SubjectFacts, deps: SubjectDeps): SubjectFacts {
  return async (to) => {
    const reader = new SubjectReader(deps, to);
    const { subject } = to;
    const hide = await reader.hidden(subject).catch((error: unknown) => {
      deps.onError(error, 'the names to hide');
      return null;
    });
    const clean = (words: string) =>
      hide === null ? 'something, which is not told here' : hidePrivate(oneLine(words), hide);
    const facts = await base({ ...to, ctx: { ...to.ctx, clean } });
    if (facts === null || hide === null) return facts;
    try {
      const { summary, blocks } =
        subject.type === 'printer'
          ? await ofPrinter(reader, facts, subject.id, to.ctx, hide)
          : await ofPrint(reader, facts, subject.id, hide);
      return {
        summary: redactText(summary),
        blocks: blocks.map(({ title, text }) => ({ title, text: redactText(text) })),
      };
    } catch (error) {
      deps.onError(error, 'the details of the subject');
      return facts;
    }
  };
}

/**
 * Cleans a note a person wrote for a reader outside the farm: the farm's hosts, addresses, paths and
 * keys go, and the logins unless the reader may see people (`logins` null).
 */
export function noteCleaner(
  hosts: readonly string[],
  logins: readonly string[] | null,
): (words: string) => string {
  const hide = [...hosts, ...(logins ?? [])];
  return (words) => redactText(hidePrivate(oneLine(words), hide));
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

type Facts = NonNullable<Awaited<ReturnType<SubjectFacts>>>;

async function ofPrinter(
  reader: SubjectReader,
  { summary, blocks }: Facts,
  printerId: string,
  { now }: FactContext,
  hide: readonly string[],
): Promise<Facts> {
  const all = await reader.entries(printerId);
  const entries = all.filter(
    ({ raisedAt, clearedAt }) =>
      clearedAt === null || now.getTime() - Date.parse(raisedAt) <= LOOK_BACK_MS,
  );
  const stop = entries.find(isStop);
  const [now_, ...rest] = blocks;
  return {
    summary: stop === undefined ? summary : `${summary}, stopped: ${firstLine(stop, hide)}`,
    blocks: present([
      now_ ?? null,
      stop === undefined
        ? null
        : {
            title: stop.clearedAt === null ? 'Why it stands now' : 'Its last stop, now over',
            text: await reader.stop(
              stop.message,
              `/api/printers/${printerId}/log/${stop.id}/explanation`,
              hide,
            ),
          },
      stop === undefined ? null : await reader.logEnd(printerId, stop, hide),
      { title: 'What the farm logged of it in the last 24 hours', text: reader.log(entries, hide) },
      ...rest,
    ]),
  };
}

async function ofPrint(
  reader: SubjectReader,
  { summary, blocks }: Facts,
  runId: string,
  hide: readonly string[],
): Promise<Facts> {
  const run = await reader.run(runId);
  if (run === null || run.printerId === null) return { summary, blocks };
  const { printerId } = run;
  const all = await reader.entries(printerId);
  const from = Date.parse(run.reachedAt.printing ?? run.createdAt) - AROUND_PRINT_MS;
  const end = run.reachedAt.ended === undefined ? null : Date.parse(run.reachedAt.ended);
  const during = all.filter(({ raisedAt }) => {
    const at = Date.parse(raisedAt);
    return at >= from && (end === null || at <= end + AROUND_PRINT_MS);
  });
  const last = all.find(isStop);
  const stop =
    run.outcome !== 'error' || end === null
      ? undefined
      : during
          .filter(isStop)
          .find(({ raisedAt }) => Math.abs(Date.parse(raisedAt) - end) <= RUN_STOP_MS);
  return {
    summary: stop === undefined ? summary : `${summary}, stopped: ${firstLine(stop, hide)}`,
    blocks: present([
      { title: 'The print', text: await reader.print(run, hide) },
      stop === undefined && run.stopCause === null
        ? null
        : {
            title: 'Why the printer stopped',
            text: await reader.stop(
              stop?.message ?? null,
              `/api/print-runs/${runId}/explanation`,
              hide,
            ),
          },
      // The log ends with the printer's last stop, so it tells nothing of an earlier one.
      stop === undefined || stop.id !== last?.id
        ? null
        : await reader.logEnd(printerId, stop, hide),
      { title: 'What the farm logged of the printer then', text: reader.log(during, hide) },
      ...blocks,
    ]),
  };
}

function firstLine({ message }: LogEntry, hide: readonly string[]): string {
  const line = recogniseStop(message)?.line ?? message?.split('\n')[0] ?? 'no message';
  return hidePrivate(line, hide);
}
