import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import type { Clock } from '@plastic-barrel/core';
import { onThisComputer } from './access.ts';

const DOCUMENT_MAX = 32 * 1024;
const LIMIT_MS = 5000;
const DAY_MS = 24 * 3600_000;
/** A person reads the page and answers in this time, so the farm checks once what it asked them. */
const DECIDE_MS = 10 * 60_000;
/** How many documents the farm remembers; the oldest goes first. */
const REMEMBERED = 100;
const NAME_MAX = 60;
const URL_MAX = 2048;

/** What an AI client says about itself at the address that is its id (MCP design, "Signing a client in"). */
export interface ClientDocument {
  clientId: string;
  /** Its own claim: nobody checked it. */
  name: string;
  redirectUris: string[];
}

export interface FetchedDocument {
  body: unknown;
  /** How long its `cache-control` lets it be kept. */
  maxAgeMs: number;
}

export type FetchDocument = (url: URL) => Promise<FetchedDocument>;

/** Networks that are not the internet: private, local, reserved or a way around to one of them. */
const NOT_PUBLIC = new BlockList();
for (const [network, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const) {
  NOT_PUBLIC.addSubnet(network, bits, 'ipv4');
}
for (const [network, bits] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const) {
  NOT_PUBLIC.addSubnet(network, bits, 'ipv6');
}
/** The only part of IPv6 that is routed on the internet. */
const PUBLIC_V6 = new BlockList();
PUBLIC_V6.addSubnet('2000::', 3, 'ipv6');

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !NOT_PUBLIC.check(address, 'ipv4');
  return family === 6 && PUBLIC_V6.check(address, 'ipv6') && !NOT_PUBLIC.check(address, 'ipv6');
}

/** The address a client's id is, if it may be one: `https` on the usual port, with a path. */
function clientAddress(clientId: string): URL | null {
  const url = clientId.length > URL_MAX ? null : URL.parse(clientId);
  // An address written another way than it is read could be shown as one host and fetched from another.
  if (url === null || url.href !== clientId) return null;
  if (url.protocol !== 'https:' || url.port !== '' || url.pathname === '/') return null;
  if (url.hash !== '' || url.username !== '' || url.password !== '') return null;
  return isIP(url.hostname.replace(/^\[|\]$/g, '')) === 0 ? url : null;
}

/**
 * Whether the client registered this return address. On a person's own computer the port differs each
 * time, so it is not compared. Only `https` and `http` on this computer are taken.
 */
export function matchesReturn(registered: readonly string[], asked: string): boolean {
  const url = URL.parse(asked);
  if (url === null || url.hash !== '') return false;
  if (url.protocol === 'https:') return registered.includes(asked);
  if (!onThisComputer(url)) return false;
  const withoutPort = (one: URL) => `${one.protocol}//${one.hostname}${one.pathname}${one.search}`;
  return registered.some((one) => {
    const known = URL.parse(one);
    return known !== null && withoutPort(known) === withoutPort(url);
  });
}

/** Reads and remembers what clients say about themselves. */
export class ClientDocuments {
  readonly #clock: Clock;
  readonly #fetch: FetchDocument;
  readonly #kept = new Map<string, { document: ClientDocument; until: number }>();

  constructor(deps: { clock: Clock; fetchDocument?: FetchDocument }) {
    this.#clock = deps.clock;
    this.#fetch = deps.fetchDocument ?? fetchDocument;
  }

  /** Null when the client's id is no such address, or nothing usable is there. */
  async read(clientId: string): Promise<ClientDocument | null> {
    const url = clientAddress(clientId);
    if (url === null) return null;
    const now = this.#clock.now().getTime();
    const kept = this.#kept.get(clientId);
    if (kept !== undefined && kept.until > now) return kept.document;
    this.#kept.delete(clientId);
    const fetched = await this.#fetch(url).catch(() => null);
    const document = fetched === null ? null : documentOf(url, fetched.body);
    if (fetched === null || document === null) return null;
    const oldest = this.#kept.keys().next();
    if (this.#kept.size >= REMEMBERED && !oldest.done) this.#kept.delete(oldest.value);
    const keepMs = Math.min(Math.max(fetched.maxAgeMs, DECIDE_MS), DAY_MS);
    this.#kept.set(clientId, { document, until: now + keepMs });
    return document;
  }
}

function documentOf(url: URL, body: unknown): ClientDocument | null {
  if (typeof body !== 'object' || body === null) return null;
  const { client_id, client_name, redirect_uris } = body as Record<string, unknown>;
  if (client_id !== url.href || !Array.isArray(redirect_uris)) return null;
  // Invisible characters could turn the text around it on the page that asks.
  const name =
    typeof client_name === 'string'
      ? client_name.replace(/\p{C}/gu, '').trim().slice(0, NAME_MAX)
      : '';
  return {
    clientId: url.href,
    name: name === '' ? url.hostname : name,
    redirectUris: redirect_uris.filter((one) => typeof one === 'string'),
  };
}

/** The network a document is read over; tests put their own in its place. */
export interface DocumentNetwork {
  request: typeof httpsRequest;
  resolve: (host: string) => Promise<{ address: string; family: number }[]>;
}

const INTERNET: DocumentNetwork = {
  request: httpsRequest,
  resolve: (host) => lookup(host, { all: true }),
};

/**
 * Reads a document from the internet, and only from there: the address checked is the address the
 * socket connects to, so no name can lead the server into the farm's own network. Redirects are
 * not followed.
 */
export function fetchDocument(url: URL, network = INTERNET): Promise<FetchedDocument> {
  const guarded: LookupFunction = (host, options, callback) => {
    network.resolve(host).then(
      (found) => {
        const [first, ...others] = found.filter(({ address }) => isPublicAddress(address));
        if (first === undefined) callback(new Error(`${host} is not on the internet`), '', 0);
        else if (options.all === true) callback(null, [first, ...others]);
        else callback(null, first.address, first.family);
      },
      (error: unknown) => callback(error as NodeJS.ErrnoException, '', 0),
    );
  };
  return new Promise((resolve, reject) => {
    const outgoing = network.request(
      url,
      {
        agent: false,
        lookup: guarded,
        signal: AbortSignal.timeout(LIMIT_MS),
        headers: { accept: 'application/json' },
      },
      (response) => {
        const refuse = (why: string) => outgoing.destroy(new Error(why));
        if (response.statusCode !== 200) return refuse(`Answered ${response.statusCode}`);
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > DOCUMENT_MAX) refuse('The document is too long');
          else chunks.push(chunk);
        });
        response.on('error', reject);
        response.on('end', () => {
          try {
            const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            resolve({ body, maxAgeMs: maxAgeMs(response.headers['cache-control']) });
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    outgoing.on('error', reject);
    outgoing.end();
  });
}

function maxAgeMs(cacheControl: string | undefined): number {
  if (cacheControl === undefined || /no-(store|cache)/i.test(cacheControl)) return 0;
  return Number(/max-age=(\d{1,9})/i.exec(cacheControl)?.[1] ?? 0) * 1000;
}
