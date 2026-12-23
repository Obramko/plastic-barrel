import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIPv4 } from 'node:net';
import {
  type ArchivedSpool,
  multiColourOf,
  parseHex,
  type SpoolmanFilament,
  type SpoolmanStockSpool,
} from '@plastic-barrel/core';

/** A Spoolman reply larger than this is dropped; 200 spools with their filaments fit easily. */
export const SPOOLMAN_MAX_REPLY_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 3_000;

/** A Spoolman address that is refused, or a Spoolman that did not answer as expected. */
export class SpoolmanError extends Error {}

/** Spoolman answered 401 or 403: it refused the login or the password. */
export class SpoolmanAuthError extends SpoolmanError {}

export interface SpoolmanClientOptions {
  /** The address of Spoolman, such as `http://10.0.0.5:7912`; a path in it is kept. */
  url: string;
  /** The HTTP Basic login; null or left out sends none. */
  username?: string | null;
  /** The HTTP Basic password; used only with a login. */
  password?: string | null;
  /** How long a request may take; 3 s. Tests shorten it. */
  timeoutMs?: number;
}

/**
 * What the farm reads from its Spoolman, and the three things it writes: a filament's density, a
 * spool's used weight and its archive mark.
 */
export interface SpoolmanClient {
  info(): Promise<{ version: string }>;
  filaments(): Promise<SpoolmanFilament[]>;
  /** Spools that are not archived. */
  spools(): Promise<SpoolmanStockSpool[]>;
  /** Archived spools, the used-up ones. */
  archivedSpools(): Promise<ArchivedSpool[]>;
  /** One spool, archived or not (`GET /api/v1/spool/{id}`); an unknown one fails the call. */
  spool(spoolId: string): Promise<SpoolmanStockSpool & { archived: boolean }>;
  /** Writes a filament's density in g/cm³ (`PATCH /api/v1/filament/{id}`), no other field. */
  setFilamentDensity(filamentId: string, density: number): Promise<void>;
  /**
   * Writes a spool's used weight in grams (`PATCH /api/v1/spool/{id}` with `used_weight`), no other
   * field, and answers the spool as Spoolman has it then. Unlike adding use, it can be repeated.
   */
  setSpoolUsed(spoolId: string, usedG: number): Promise<SpoolmanStockSpool>;
  /** Archives a spool (`PATCH /api/v1/spool/{id}` with `archived: true`), no other field. */
  archiveSpool(spoolId: string): Promise<void>;
}

/** Reads the address: `http` or `https`, a host, maybe a port and a path; no user name. */
export function parseSpoolmanUrl(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new SpoolmanError(`${url} is not an address`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SpoolmanError(`${url} is not an http or https address`);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new SpoolmanError(
      'The address may not carry a login or password; enter them in the Login and Password fields',
    );
  }
  if (parsed.hostname.startsWith('[')) {
    throw new SpoolmanError(`${url} is an IPv6 address; give a host name or an IPv4 address`);
  }
  return parsed;
}

/** Whether a host is on the farm's own network: a private or loopback IPv4 address or a local name. */
export function isLocalHost(host: string): boolean {
  const name = host.toLowerCase();
  if (name === 'localhost' || !name.includes('.')) return true;
  if (/\.(local|lan|home\.arpa|internal)$/.test(name)) return true;
  if (!isIPv4(name)) return false;
  const [a, b] = name.split('.').map(Number);
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b !== undefined && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

/** Whether a login would travel as plain text: plain http to a host outside the farm's network. */
export function sendsLoginInClear(url: string, username: string | null): boolean {
  if (username === null) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' && !isLocalHost(parsed.hostname);
  } catch {
    return false;
  }
}

async function call(
  base: URL,
  method: 'GET' | 'PATCH',
  path: string,
  options: SpoolmanClientOptions,
  body?: unknown,
): Promise<unknown> {
  const host = base.hostname;
  const prefix = base.pathname.replace(/\/+$/, '');
  const request = base.protocol === 'https:' ? httpsRequest : httpRequest;
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
  const headers: Record<string, string> = { accept: 'application/json' };
  if (payload !== null) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(payload.length);
  }
  if (options.username !== undefined && options.username !== null) {
    const pair = `${options.username}:${options.password ?? ''}`;
    headers.authorization = `Basic ${Buffer.from(pair, 'utf8').toString('base64')}`;
  }
  return new Promise((resolve, reject) => {
    const outgoing = request(
      {
        host,
        port: base.port === '' ? undefined : Number(base.port),
        method,
        path: `${prefix}${path}`,
        agent: false,
        headers,
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status !== 200) {
          response.resume();
          reject(
            status === 401 || status === 403
              ? new SpoolmanAuthError(`Spoolman refused the login or password (${status})`)
              : new SpoolmanError(`Spoolman answered ${status}`),
          );
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > SPOOLMAN_MAX_REPLY_BYTES) {
            outgoing.destroy(new SpoolmanError('Spoolman sent more than 4 MB'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch {
            reject(new SpoolmanError('Spoolman sent no JSON'));
          }
        });
        response.on('error', reject);
      },
    );
    const timer = setTimeout(
      () => outgoing.destroy(new SpoolmanError('Spoolman did not answer in time')),
      options.timeoutMs ?? TIMEOUT_MS,
    );
    outgoing.on('error', reject);
    outgoing.on('close', () => clearTimeout(timer));
    outgoing.end(payload ?? undefined);
  });
}

const get = (base: URL, path: string, options: SpoolmanClientOptions) =>
  call(base, 'GET', path, options);

function fields(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function idOf(value: unknown): string | null {
  return typeof value === 'number' && Number.isInteger(value) ? String(value) : null;
}

function numberOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function dateOf(value: unknown): Date | null {
  const text = textOf(value);
  if (text === null) return null;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

function list(reply: unknown): unknown[] {
  if (!Array.isArray(reply)) throw new SpoolmanError('Spoolman sent no list');
  return reply;
}

/** `#rrggbb` of a Spoolman hex with an alpha part below opaque, such as `FF880080`; else null. */
export function translucentHexOf(value: string | null): string | null {
  const match = /^#?([0-9a-f]{6})([0-9a-f]{2})$/i.exec(value?.trim() ?? '');
  if (match === null || match[2]?.toLowerCase() === 'ff') return null;
  return `#${match[1]?.toLowerCase()}`;
}

/** A filament of Spoolman's `GET /api/v1/filament`, or null when it has no id. */
export function filamentFrom(raw: unknown): SpoolmanFilament | null {
  const filament = fields(raw);
  const id = idOf(filament.id);
  if (id === null) return null;
  const multi = multiColourOf(filament.multi_color_hexes, filament.multi_color_direction);
  const translucentHex = multi !== null ? null : translucentHexOf(textOf(filament.color_hex));
  return {
    ...(translucentHex === null ? {} : { translucentHex }),
    id,
    name: textOf(filament.name) ?? '',
    vendor: textOf(fields(filament.vendor).name),
    material: textOf(filament.material) ?? '',
    colourHex: multi !== null ? null : parseHex(textOf(filament.color_hex) ?? ''),

    multiColourHexes: multi?.hexes ?? null,
    multiColourKind: multi?.kind ?? null,
    density: numberOf(filament.density),
    diameterMm: numberOf(filament.diameter),
  };
}

/** A spool of Spoolman's `GET /api/v1/spool`, or null when it lacks its id or its filament's. */
export function stockSpoolFrom(raw: unknown): SpoolmanStockSpool | null {
  const spool = fields(raw);
  const id = idOf(spool.id);
  const filamentId = idOf(fields(spool.filament).id);
  if (id === null || filamentId === null) return null;
  return {
    id,
    filamentId,
    remainingG: numberOf(spool.remaining_weight),
    usedG: numberOf(spool.used_weight) ?? 0,
    wholeG: numberOf(spool.initial_weight) ?? numberOf(fields(spool.filament).weight),
    firstUsedAt: dateOf(spool.first_used),
    lastUsedAt: dateOf(spool.last_used),
    registeredAt: dateOf(spool.registered),
    comment: textOf(spool.comment),
  };
}

/**
 * An archived spool of Spoolman's `GET /api/v1/spool?allow_archived=true`, or null when it is not
 * archived or lacks its id or its filament's. Its initial weight falls back to the filament's, as
 * Spoolman's own does.
 */
export function archivedSpoolFrom(raw: unknown): ArchivedSpool | null {
  const spool = fields(raw);
  const id = idOf(spool.id);
  const filament = fields(spool.filament);
  const filamentId = idOf(filament.id);
  if (spool.archived !== true || id === null || filamentId === null) return null;
  return {
    id,
    filamentId,
    initialG: numberOf(spool.initial_weight) ?? numberOf(filament.weight),
    usedG: numberOf(spool.used_weight) ?? 0,
    firstUsedAt: dateOf(spool.first_used),
    lastUsedAt: dateOf(spool.last_used),
    registeredAt: dateOf(spool.registered),
  };
}

/**
 * Reads a Spoolman over HTTP (M2a plan, Task 6): `GET /api/v1/info`, `/api/v1/filament` and
 * `/api/v1/spool`; 3 s per request, no redirects, at most 4 MB per reply, with HTTP Basic
 * credentials when a login is given. Any address the farm's admin set is allowed (owner,
 * 4 November 2026). It writes three things: a filament's density (spec 4.5.12), only when a person
 * with `filaments.density` asks for it, and for a spool that left a printer its archive mark (spec
 * 4.5.15) while the farm setting `spoolAutoArchive` is on and nothing is left on it, or its used
 * weight (corrected grams design) while `spoolWeightWrite` is on.
 */
export function createSpoolmanClient(options: SpoolmanClientOptions): SpoolmanClient {
  const base = parseSpoolmanUrl(options.url);
  return {
    async info() {
      const version = textOf(fields(await get(base, '/api/v1/info', options)).version);
      if (version === null) throw new SpoolmanError('Spoolman sent no version');
      return { version };
    },
    async filaments() {
      return list(await get(base, '/api/v1/filament', options)).flatMap((raw) => {
        const filament = filamentFrom(raw);
        return filament === null ? [] : [filament];
      });
    },
    async spools() {
      return list(await get(base, '/api/v1/spool', options)).flatMap((raw) => {
        const spool = stockSpoolFrom(raw);
        return spool === null ? [] : [spool];
      });
    },
    async archivedSpools() {
      const reply = await get(base, '/api/v1/spool?allow_archived=true', options);
      return list(reply).flatMap((raw) => {
        const spool = archivedSpoolFrom(raw);
        return spool === null ? [] : [spool];
      });
    },
    async setFilamentDensity(filamentId, density) {
      if (!/^\d+$/.test(filamentId)) throw new SpoolmanError(`${filamentId} is not a filament id`);
      await call(base, 'PATCH', `/api/v1/filament/${filamentId}`, options, { density });
    },
    async spool(spoolId) {
      if (!/^\d+$/.test(spoolId)) throw new SpoolmanError(`${spoolId} is not a spool id`);
      const raw = await get(base, `/api/v1/spool/${spoolId}`, options);
      const spool = stockSpoolFrom(raw);
      if (spool === null) throw new SpoolmanError('Spoolman sent no spool');
      return { ...spool, archived: fields(raw).archived === true };
    },
    async setSpoolUsed(spoolId, usedG) {
      if (!/^\d+$/.test(spoolId)) throw new SpoolmanError(`${spoolId} is not a spool id`);
      const path = `/api/v1/spool/${spoolId}`;
      const spool = stockSpoolFrom(
        await call(base, 'PATCH', path, options, { used_weight: usedG }),
      );
      if (spool === null) throw new SpoolmanError('Spoolman sent no spool');
      return spool;
    },
    async archiveSpool(spoolId) {
      if (!/^\d+$/.test(spoolId)) throw new SpoolmanError(`${spoolId} is not a spool id`);
      await call(base, 'PATCH', `/api/v1/spool/${spoolId}`, options, { archived: true });
    },
  };
}
