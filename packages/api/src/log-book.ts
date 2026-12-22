import { randomBytes } from 'node:crypto';
import type { Clock } from '@plastic-barrel/core';
import { hidePeople, type KnownName, Redactor } from './redact.ts';

/** The parts of the manager whose detailed log can be switched on (F74). */
export const DEBUG_CATEGORIES = [
  'printer-link',
  'printer-state',
  'scheduler',
  'notifications',
  'uploads',
  'lights',
  'requests',
] as const;

export type DebugCategory = (typeof DEBUG_CATEGORIES)[number];

export function isDebugCategory(value: string): value is DebugCategory {
  return (DEBUG_CATEGORIES as readonly string[]).includes(value);
}

/** Where a module writes its detailed log; a write for a category that is off costs nothing. */
export interface DebugLog {
  on(category: DebugCategory): boolean;
  write(category: DebugCategory, msg: string, fields?: Record<string, unknown>): void;
}

/** A debug log that keeps nothing, for wiring without a book. */
export const NO_DEBUG_LOG: DebugLog = { on: () => false, write: () => {} };

type Level = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

interface Entry {
  fields: Record<string, unknown>;
  bytes: number;
}

/** Where the server's own log goes besides the book: standard output in production. */
export interface LineSink {
  write(line: string): unknown;
}

export interface LogBookOptions {
  clock: Clock;
  /** At most this many entries; 20 000 by default. */
  maxEntries?: number;
  /** At most this many characters of JSON in all; 16 MiB by default. */
  maxBytes?: number;
  /** The key chat ids are hashed with; a new random one by default, so hashes change per run. */
  chatKey?: Buffer;
}

export interface ExportOptions {
  /** `hidden` replaces printer and user names and addresses (see `hidePeople`). */
  people: 'hidden' | 'shown';
  known: readonly KnownName[];
  /** More header fields from the caller: version, time zones, printers, settings. */
  header: Record<string, unknown>;
}

const PINO_LEVELS: Record<number, Level> = {
  10: 'trace',
  20: 'debug',
  30: 'info',
  40: 'warn',
  50: 'error',
  60: 'fatal',
};

/** An entry larger than this keeps its message and a cut copy of its fields. */
const MAX_ENTRY_BYTES = 8 * 1024;

/**
 * The recent log in memory (F74): the server's own log at `info` and above, and the debug entries
 * of the categories that are on. Bounded by entries and by characters of JSON; the oldest go first
 * and are counted. Every entry is cleaned of secrets before it is kept (see `Redactor`). A restart
 * empties it.
 */
export class LogBook implements DebugLog {
  readonly #clock: Clock;
  readonly #maxEntries: number;
  readonly #maxBytes: number;
  readonly #redactor: Redactor;
  #on = new Set<DebugCategory>();
  #entries: Entry[] = [];
  #start = 0;
  #bytes = 0;
  #dropped = 0;
  /** Names that changed while the book was filling; its older lines still hold them. */
  readonly #formerNames: KnownName[] = [];

  constructor(options: LogBookOptions) {
    this.#clock = options.clock;
    this.#maxEntries = options.maxEntries ?? 20_000;
    this.#maxBytes = options.maxBytes ?? 16 * 1024 * 1024;
    this.#redactor = new Redactor(options.chatKey ?? randomBytes(32));
  }

  /** The categories that are on, in the order of `DEBUG_CATEGORIES`. */
  categories(): DebugCategory[] {
    return DEBUG_CATEGORIES.filter((category) => this.#on.has(category));
  }

  setCategories(categories: readonly DebugCategory[]): void {
    for (const category of categories) {
      if (!isDebugCategory(category)) throw new Error(`Unknown debug log category ${category}`);
    }
    this.#on = new Set(categories);
  }

  on(category: DebugCategory): boolean {
    return this.#on.has(category);
  }

  write(category: DebugCategory, msg: string, fields: Record<string, unknown> = {}): void {
    if (!this.#on.has(category)) return;
    this.#keep(this.#clock.now().toISOString(), 'debug', category, msg, fields);
  }

  /** Hides a name nobody has any more, as an export hides the names the farm knows. */
  rememberName(name: KnownName): void {
    this.#formerNames.push(name);
  }

  /** How many entries the book holds. */
  size(): number {
    return this.#entries.length - this.#start;
  }

  /** The most entries and characters of JSON the book keeps. */
  limits(): { entries: number; bytes: number } {
    return { entries: this.#maxEntries, bytes: this.#maxBytes };
  }

  /** How many characters of JSON the book holds. */
  bytes(): number {
    return this.#bytes;
  }

  /**
   * A destination for the server's logger: each line goes on to `sink` unchanged and, at `info` and
   * above, into the book. Fastify's request lines count as the category `requests`.
   */
  stream(sink: LineSink): { write(line: string): void } {
    return {
      write: (line: string) => {
        sink.write(line);
        this.#ingest(line);
      },
    };
  }

  /** The book as JSON Lines: a header, then one entry per line, oldest first. */
  export(options: ExportOptions): string {
    const entries = this.#entries.slice(this.#start);
    const header = {
      type: 'header',
      ...options.header,
      exportedAt: this.#clock.now().toISOString(),
      people: options.people,
      categories: this.categories(),
      from: entries[0]?.fields.time ?? null,
      to: entries.at(-1)?.fields.time ?? null,
      entries: entries.length,
      dropped: this.#dropped,
      limits: this.limits(),
    };
    const known = [...options.known, ...this.#formerNames];
    const out = [JSON.stringify(header)];
    for (const entry of entries) {
      const fields = options.people === 'hidden' ? hidePeople(entry.fields, known) : entry.fields;
      out.push(JSON.stringify(fields));
    }
    return `${out.join('\n')}\n`;
  }

  #ingest(line: string): void {
    const text = line.trim();
    if (text === '') return;
    let parsed: Record<string, unknown>;
    try {
      const value: unknown = JSON.parse(text);
      if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error();
      parsed = value as Record<string, unknown>;
    } catch {
      this.#keep(this.#clock.now().toISOString(), 'info', 'server', text, {});
      return;
    }
    const { level, time, msg, pid: _pid, hostname: _hostname, ...fields } = parsed;
    const named = typeof level === 'number' ? (PINO_LEVELS[level] ?? 'info') : 'info';
    const at =
      typeof time === 'number' && Number.isFinite(time)
        ? new Date(time).toISOString()
        : this.#clock.now().toISOString();
    const message = typeof msg === 'string' ? msg : '';
    if ('req' in fields || 'res' in fields) {
      if (this.#on.has('requests')) this.#keep(at, 'debug', 'requests', message, fields);
      return;
    }
    if (named === 'trace' || named === 'debug') return;
    this.#keep(at, named, 'server', message, fields);
  }

  #keep(
    time: string,
    level: Level,
    category: DebugCategory | 'server',
    msg: string,
    fields: Record<string, unknown>,
  ): void {
    const cleaned = this.#redactor.clean(fields) as Record<string, unknown>;
    const cleanMsg = this.#redactor.clean(msg) as string;
    let entry: Record<string, unknown> = { time, level, category, msg: cleanMsg, ...cleaned };
    let json = JSON.stringify(entry);
    if (json.length > MAX_ENTRY_BYTES) {
      entry = {
        time,
        level,
        category,
        msg: cleanMsg,
        cut: `the entry had ${json.length} characters; its fields are cut`,
        fields: JSON.stringify(cleaned).slice(0, MAX_ENTRY_BYTES / 2),
      };
      json = JSON.stringify(entry);
    }
    this.#entries.push({ fields: entry, bytes: json.length });
    this.#bytes += json.length;
    while (this.size() > this.#maxEntries || (this.#bytes > this.#maxBytes && this.size() > 1)) {
      const oldest = this.#entries[this.#start];
      if (oldest === undefined) break;
      this.#bytes -= oldest.bytes;
      this.#start++;
      this.#dropped++;
    }
    if (this.#start > 4096 && this.#start * 2 > this.#entries.length) {
      this.#entries = this.#entries.slice(this.#start);
      this.#start = 0;
    }
  }
}
