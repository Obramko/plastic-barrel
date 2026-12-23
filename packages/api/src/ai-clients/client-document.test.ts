import { createServer, request as httpRequest, type RequestListener, type Server } from 'node:http';
import type { request as httpsRequest } from 'node:https';
import type { AddressInfo } from 'node:net';
import { FakeClock } from '@plastic-barrel/core';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ClientDocuments,
  type DocumentNetwork,
  type FetchedDocument,
  fetchDocument,
  isPublicAddress,
  matchesReturn,
} from './client-document.ts';

const ID = 'https://claude.example/oauth/client';
const BACK = 'https://claude.example/back';

describe('isPublicAddress', () => {
  it.each([
    '0.0.0.0',
    '10.0.0.1',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.1.1',
    '172.20.0.1',
    '192.168.1.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::ffff:10.0.0.1',
    '::ffff:1.1.1.1',
    '64:ff9b::a00:1',
    '2002:a00:1::',
    'fd00::1',
    'fe80::1',
    'ff02::1',
    'cat',
  ])('refuses %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });
  it.each(['1.1.1.1', '172.32.0.1', '2606:4700::1111'])('takes %s', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });
});

describe('matchesReturn', () => {
  it('wants an https address to the letter', () => {
    expect(matchesReturn([BACK], BACK)).toBe(true);
    for (const other of [`${BACK}/`, `${BACK}?a=1`, `${BACK}#a`, 'https://dogs.example/back']) {
      expect(matchesReturn([BACK], other), other).toBe(false);
    }
  });
  it('lets the port differ on this computer, and nothing else', () => {
    const known = ['http://localhost/callback', 'http://127.0.0.1/callback'];
    expect(matchesReturn(known, 'http://localhost:51234/callback')).toBe(true);
    expect(matchesReturn(known, 'http://127.0.0.1:8080/callback')).toBe(true);
    expect(matchesReturn(known, 'http://localhost:51234/other')).toBe(false);
    expect(matchesReturn(known, 'http://localhost.dogs.example/callback')).toBe(false);
    expect(matchesReturn(['https://localhost/callback'], 'http://localhost/callback')).toBe(false);
  });
  it.each(['cats://back', 'http://farm.example/back', 'javascript:meow()', 'back'])(
    'refuses %s, registered or not',
    (address) => {
      expect(matchesReturn([address], address)).toBe(false);
    },
  );
});

describe('ClientDocuments', () => {
  const setUp = (body: unknown = {}, maxAgeMs = 60_000) => {
    const clock = new FakeClock(new Date('2026-12-22T10:00:00Z'));
    const read: string[] = [];
    const answers: (FetchedDocument | Error)[] = [];
    const documents = new ClientDocuments({
      clock,
      fetchDocument: async (url) => {
        read.push(url.href);
        const next = answers.shift() ?? {
          body: {
            client_id: url.href,
            client_name: 'Claude',
            redirect_uris: [BACK],
            ...(body as object),
          },
          maxAgeMs,
        };
        if (next instanceof Error) throw next;
        return next;
      },
    });
    return { clock, read, answers, documents };
  };

  it('reads a client once in the time its answer may be kept, a day at most', async () => {
    const { clock, read, documents } = setUp({}, 9 * 24 * 3600_000);
    const document = { clientId: ID, name: 'Claude', redirectUris: [BACK] };
    expect(await documents.read(ID)).toEqual(document);
    clock.advance(24 * 3600_000 - 1);
    expect(await documents.read(ID)).toEqual(document);
    expect(read).toEqual([ID]);
    clock.advance(1);
    await documents.read(ID);
    expect(read).toHaveLength(2);
  });

  it('keeps a client while the person decides, whatever its answer says', async () => {
    const { clock, read, documents } = setUp({}, 0);
    await documents.read(ID);
    clock.advance(10 * 60_000 - 1);
    expect((await documents.read(ID))?.name).toBe('Claude');
    expect(read).toHaveLength(1);
    clock.advance(1);
    await documents.read(ID);
    expect(read).toHaveLength(2);
  });

  it('does not keep a failure', async () => {
    const { answers, documents } = setUp();
    answers.push(new Error('No cats here'), { body: 'meow', maxAgeMs: 60_000 });
    expect(await documents.read(ID)).toBeNull();
    expect(await documents.read(ID)).toBeNull();
    expect((await documents.read(ID))?.name).toBe('Claude');
  });

  it('refuses a document that names another client', async () => {
    const { documents } = setUp({ client_id: 'https://claude.example/other' });
    expect(await documents.read(ID)).toBeNull();
  });

  it('shows the host for a client without a name, and no invisible letters', async () => {
    expect((await setUp({ client_name: ' ' }).documents.read(ID))?.name).toBe('claude.example');
    const name = (
      await setUp({ client_name: `\u202EClaude\u0000${'e'.repeat(99)}` }).documents.read(ID)
    )?.name;
    expect(name).toMatch(/^Claudee+$/);
    expect(name).toHaveLength(60);
  });

  it.each([
    'http://claude.example/client',
    'https://claude.example:8443/client',
    'https://claude.example/',
    'https://claude.example/client#a',
    'https://cat:purr@claude.example/client',
    'https://claude.example/a/../client',
    'https://10.0.0.1/client',
    'https://[::1]/client',
    'claude',
  ])('fetches nothing for %s', async (id) => {
    const { read, documents } = setUp();
    expect(await documents.read(id)).toBeNull();
    expect(read).toEqual([]);
  });
});

describe('fetchDocument', () => {
  let server: Server | null = null;
  afterEach(() => {
    server?.close();
    server = null;
  });

  /** A server on this computer that the document's host leads to, whatever its name. */
  async function served(answer: RequestListener) {
    let calls = 0;
    const started = createServer((request, response) => {
      calls += 1;
      answer(request, response);
    });
    server = started;
    await new Promise<void>((resolve) => started.listen(0, '127.0.0.1', resolve));
    const { port } = started.address() as AddressInfo;
    // The guard sees a public address, and the connection goes to this computer.
    const request = ((url: URL, options: object, back: () => void) =>
      httpRequest(
        { ...options, lookup: undefined, host: '127.0.0.1', port, path: url.pathname },
        back,
      )) as unknown as typeof httpsRequest;
    const resolve = async () => [{ address: '1.1.1.1', family: 4 }];
    return { network: { request, resolve } satisfies DocumentNetwork, calls: () => calls, port };
  }

  it('answers the document and how long to keep it', async () => {
    const { network } = await served((_request, response) => {
      response.setHeader('cache-control', 'public, max-age=300').end('{"client_id":"cat"}');
    });
    expect(await fetchDocument(new URL(ID), network)).toEqual({
      body: { client_id: 'cat' },
      maxAgeMs: 300_000,
    });
  });

  it.each<[string, RequestListener]>([
    ['a redirect', (_q, r) => r.writeHead(302, { location: 'http://127.0.0.1/' }).end('{}')],
    ['a missing page', (_q, r) => r.writeHead(404).end('{}')],
    ['a document over 32 KB', (_q, r) => r.end(JSON.stringify('r'.repeat(33 * 1024)))],
    ['something else than JSON', (_q, r) => r.end('meow')],
  ])('fails for %s', async (_name, answer) => {
    const { network } = await served(answer);
    await expect(fetchDocument(new URL(ID), network)).rejects.toThrow();
  });

  it('never connects to an address that is not on the internet', async () => {
    const { calls, port } = await served((_request, response) => response.end('{}'));
    const network: DocumentNetwork = {
      // The real guard decides here: the name leads to this very computer.
      request: ((url: URL, options: object, back: () => void) =>
        httpRequest(
          { ...options, host: url.hostname, port, path: url.pathname },
          back,
        )) as unknown as typeof httpsRequest,
      resolve: async () => [
        { address: '127.0.0.1', family: 4 },
        { address: '::1', family: 6 },
      ],
    };
    await expect(fetchDocument(new URL(ID), network)).rejects.toThrow(/not on the internet/);
    expect(calls()).toBe(0);
  });
});
