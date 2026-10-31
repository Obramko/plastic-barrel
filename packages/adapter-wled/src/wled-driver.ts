import { request } from 'node:http';
import { isIPv4, type LookupFunction } from 'node:net';
import {
  brightness255,
  brightnessPct,
  type LightDriver,
  type LightState,
  levelRgb,
  rgbColour,
} from '@plastic-barrel/core';
import { allowedAddresses, type NetworkOptions, parseWledAddress } from './network-limits.ts';

export interface WledOptions extends NetworkOptions {
  /** How long a request may take; 3 s (spec 8). Tests shorten it. */
  timeoutMs?: number;
}

/** A WLED reply larger than this is dropped (spec 8). */
export const WLED_MAX_REPLY_BYTES = 64 * 1024;
const TIMEOUT_MS = 3_000;
/** The one path the driver calls, with `GET` to read and `POST` to set. */
const STATE_PATH = '/json/state';

/** A WLED controller that answered with something other than a state. */
export class WledError extends Error {}

/** The body that sets a state: `on`, `bri` and, for a colour, one segment with `col`. */
export function wledStateBody(state: LightState): Record<string, unknown> {
  if (!state.on) return { on: false };
  const level = state.level ?? { brightnessPct: 100, colour: null };
  const body: Record<string, unknown> = { on: true, bri: brightness255(level.brightnessPct) };
  if (level.colour !== null) body.seg = [{ col: [levelRgb(level)] }];
  return body;
}

/** The light as `GET /json/state` describes it. */
export function parseWledState(reply: unknown): LightState {
  const value =
    typeof reply === 'object' && reply !== null ? (reply as Record<string, unknown>) : {};
  if (typeof value.on !== 'boolean') throw new WledError('The controller sent no state');
  if (!value.on) return { on: false, level: null };
  const bri = typeof value.bri === 'number' ? value.bri : 255;
  const segment = Array.isArray(value.seg) ? (value.seg[0] as Record<string, unknown>) : undefined;
  const first = Array.isArray(segment?.col) ? segment.col[0] : undefined;
  const rgb =
    Array.isArray(first) &&
    first.length >= 3 &&
    first.slice(0, 3).every((n) => typeof n === 'number')
      ? (first.slice(0, 3) as [number, number, number])
      : null;
  return {
    on: true,
    level: { brightnessPct: brightnessPct(bri), colour: rgb === null ? null : rgbColour(rgb) },
  };
}

/**
 * Hands `net` only addresses the limits allow. It runs when the socket is about to connect, so the
 * address checked is the address used, whatever the name resolved to when the light was saved.
 */
function guardedLookup(options: NetworkOptions): LookupFunction {
  return (hostname, lookupOptions, callback) => {
    allowedAddresses(hostname, options).then(
      (addresses) => {
        if (lookupOptions.all === true) {
          callback(
            null,
            addresses.map((address) => ({ address, family: 4 })),
          );
        } else {
          callback(null, addresses[0] ?? '', 4);
        }
      },
      (error: unknown) => callback(error as NodeJS.ErrnoException, '', 4),
    );
  };
}

async function call(
  address: string,
  method: 'GET' | 'POST',
  body: Record<string, unknown> | null,
  options: WledOptions,
): Promise<unknown> {
  const { host, port } = parseWledAddress(address);
  // An IP address never reaches `lookup`, so it is checked here; a name is checked at connect.
  if (isIPv4(host)) await allowedAddresses(host, options);
  const payload = body === null ? null : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const outgoing = request(
      {
        host,
        port,
        method,
        path: STATE_PATH,
        agent: false,
        lookup: guardedLookup(options),
        headers: payload === null ? {} : { 'content-type': 'application/json' },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status !== 200) {
          response.resume();
          reject(new WledError(`The controller answered ${status}`));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > WLED_MAX_REPLY_BYTES) {
            outgoing.destroy(new WledError('The controller sent more than 64 KB'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch {
            reject(new WledError('The controller sent no JSON'));
          }
        });
        response.on('error', reject);
      },
    );
    const timer = setTimeout(
      () => outgoing.destroy(new WledError('The controller did not answer in time')),
      options.timeoutMs ?? TIMEOUT_MS,
    );
    outgoing.on('error', reject);
    outgoing.on('close', () => clearTimeout(timer));
    outgoing.end(payload ?? undefined);
  });
}

/**
 * Drives a WLED controller over HTTP (spec 3 and 8): `GET /json/state` to read and
 * `POST /json/state` to set, nothing else, inside the private networks.
 */
export function createWledDriver(address: string, options: WledOptions = {}): LightDriver {
  parseWledAddress(address);
  return {
    async read() {
      return parseWledState(await call(address, 'GET', null, options));
    },
    async set(state) {
      await call(address, 'POST', wledStateBody(state), options);
    },
  };
}
