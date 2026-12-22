import { createHmac } from 'node:crypto';

/** How long a string in a log entry may be; the rest is cut and counted. */
const MAX_STRING = 1000;
/** How many items of an array a log entry keeps. */
const MAX_ITEMS = 100;
/** How deep a log entry may nest. */
const MAX_DEPTH = 8;

const REDACTED = '[redacted]';

/** Key endings, lower case without separators, whose values are secrets. */
const SECRET_KEY_ENDINGS = [
  'password',
  'passwd',
  'secret',
  'token',
  'apikey',
  'authorization',
  'cookie',
  'credentials',
  'privatekey',
];

/** Keys, lower case without separators, whose values are addresses. */
const ADDRESS_KEYS = new Set([
  'host',
  'hostname',
  'baseurl',
  'address',
  'remoteaddress',
  'ip',
  'remoteip',
]);

/** Patterns that find a secret inside a string, with what takes its place. */
const SECRET_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  // A Telegram bot token: the bot's number, a colon and 35 characters.
  [/\b\d{6,12}:[A-Za-z0-9_-]{30,}/g, REDACTED],
  // The manager's own access tokens.
  [/\bpb_[A-Za-z0-9_-]{8,}/g, `pb_${REDACTED}`],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, `$1 ${REDACTED}`],
  // The password in `scheme://user:password@host`.
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, `$1${REDACTED}@`],
  [/([?&](?:api_?key|token|access_token|password)=)[^&\s#]+/gi, `$1${REDACTED}`],
  // Kiosk pairing codes and chat link codes work like a password while they live.
  [/(\/(?:pairings|codes)\/)[A-Za-z0-9_-]+/g, '$1[code]'],
  [/(\/(?:start|link)\s+)[A-Za-z0-9_-]{4,}/g, '$1[code]'],
];

function normalKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function isSecretKey(key: string): boolean {
  const normal = normalKey(key);
  return SECRET_KEY_ENDINGS.some((ending) => normal.endsWith(ending));
}

function isChatKey(key: string): boolean {
  return normalKey(key).endsWith('chatid');
}

function cut(text: string): string {
  if (text.length <= MAX_STRING) return text;
  return `${text.slice(0, MAX_STRING)}…[cut ${text.length - MAX_STRING} characters]`;
}

/** A string with every secret pattern replaced. */
export function redactText(text: string): string {
  let out = text;
  for (const [pattern, replacement] of SECRET_PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

/**
 * Cleans what goes into the log book, so no secret is ever stored there: values under keys that
 * name a secret become `[redacted]`, chat ids become a keyed hash that stays the same within one
 * run, and secrets inside strings are replaced. Long strings and arrays are cut, cycles and deep
 * nesting stop, errors become plain objects.
 */
export class Redactor {
  readonly #chatKey: Buffer;

  constructor(chatKey: Buffer) {
    this.#chatKey = chatKey;
  }

  clean(value: unknown): unknown {
    return this.#walk(value, 0, new Set());
  }

  #chat(value: string | number): string {
    const hash = createHmac('sha256', this.#chatKey).update(String(value)).digest('hex');
    return `chat:${hash.slice(0, 10)}`;
  }

  #walk(value: unknown, depth: number, seen: Set<object>): unknown {
    if (typeof value === 'string') return cut(redactText(value));
    if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
    if (typeof value === 'bigint') return value.toString();
    if (typeof value !== 'object') return undefined;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
    if (value instanceof Uint8Array) return `[${value.byteLength} bytes]`;
    if (seen.has(value)) return '[cycle]';
    if (depth >= MAX_DEPTH) return '[too deep]';
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        const items = value
          .slice(0, MAX_ITEMS)
          .map((item) => this.#walk(item, depth + 1, seen) ?? null);
        if (value.length > MAX_ITEMS) items.push(`…[${value.length - MAX_ITEMS} more]`);
        return items;
      }
      const source: Record<string, unknown> =
        value instanceof Error ? errorFields(value) : (value as Record<string, unknown>);
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(source)) {
        if (isSecretKey(key)) {
          if (item !== undefined && item !== null) out[key] = REDACTED;
          continue;
        }
        if (isChatKey(key) && (typeof item === 'string' || typeof item === 'number')) {
          out[key] = this.#chat(item);
          continue;
        }
        const cleaned = this.#walk(item, depth + 1, seen);
        if (cleaned !== undefined) out[key] = cleaned;
      }
      return out;
    } finally {
      seen.delete(value);
    }
  }
}

function errorFields(error: Error): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    type: error.name,
    message: error.message,
    stack: error.stack,
  };
  for (const [key, item] of Object.entries(error)) fields[key] = item;
  if (error.cause !== undefined) fields.cause = error.cause;
  return fields;
}

/** A name to hide on export and what stands in its place. */
export interface KnownName {
  text: string;
  as: string;
}

/** How an exported log names a user instead of by their username. */
export function nameOfUser(user: { id: string; username: string }): KnownName {
  return { text: user.username, as: `user ${user.id.slice(0, 8)}` };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const URL_HOST = /(\b[a-z][a-z0-9+.-]*:\/\/)(?:[^\s/@]*@)?(\[[0-9a-f:.]+\]|[^\s/:?#]+)/gi;
const IPV6_BRACKETED = /\[[0-9a-f]*:[0-9a-f:.]*\]/gi;
const IPV4 = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g;

/**
 * Hides printer and user names and every address in an exported entry (`people=hidden`): the
 * file is meant to be attached to bug reports. Names match as whole words and case by case.
 */
export function hidePeople(value: unknown, known: readonly KnownName[]): unknown {
  const names = known
    .filter((name) => name.text.trim().length >= 2)
    .sort((a, b) => b.text.length - a.text.length)
    .map(
      (name) =>
        [
          new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(name.text)}(?![\\p{L}\\p{N}_])`, 'gu'),
          name.as,
        ] as const,
    );
  const text = (input: string): string => {
    let out = input;
    for (const [pattern, as] of names) out = out.replace(pattern, as);
    return out
      .replace(URL_HOST, '$1[address]')
      .replace(IPV6_BRACKETED, '[address]')
      .replace(IPV4, '[address]');
  };
  const walk = (item: unknown): unknown => {
    if (typeof item === 'string') return text(item);
    if (Array.isArray(item)) return item.map(walk);
    if (item === null || typeof item !== 'object') return item;
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(item)) {
      out[key] =
        ADDRESS_KEYS.has(normalKey(key)) && typeof inner === 'string' ? '[address]' : walk(inner);
    }
    return out;
  };
  return walk(value);
}
