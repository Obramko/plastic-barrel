import {
  CatalogRateLimitError,
  CatalogTokenError,
  CatalogUnavailableError,
  FakeClock,
} from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { githubTransport } from './github.ts';
import { OrcaCatalogSource } from './source.ts';
import { FIXTURE, orcaFixture } from './testing.ts';
import { gitBlobSha } from './transport.ts';

const COMMIT = 'abcdef0123456789abcdef0123456789abcdef01';
const API = 'https://api.github.com/repos/OrcaSlicer/OrcaSlicer';
const RAW = `https://raw.githubusercontent.com/OrcaSlicer/OrcaSlicer/${COMMIT}/resources/profiles/`;
const START = new Date('2026-10-27T10:00:00Z');

interface Call {
  url: string;
  authorization: string | null;
}

type Answer = { status: number; body?: unknown; headers?: Record<string, string> } | Uint8Array;

/**
 * A fake GitHub serving the synthetic tree at one release. `override` answers a URL first, so a test
 * can make GitHub refuse; every call is recorded with its token, and so is the most requests that
 * ran at once.
 */
function fakeGitHub(override?: (url: string, calls: Call[]) => Answer | undefined) {
  const files = orcaFixture();
  const calls: Call[] = [];
  let running = 0;
  let peak = 0;
  const blobs = [...files].map(([path, bytes]) => ({ path, type: 'blob', sha: gitBlobSha(bytes) }));
  const routes: Record<string, unknown> = {
    [`${API}/releases/latest`]: { tag_name: 'v9.9.9' },
    [`${API}/git/trees/${COMMIT}`]: { tree: [{ path: 'resources', type: 'tree', sha: 'res' }] },
    [`${API}/git/trees/res`]: {
      tree: [
        { path: 'web', type: 'tree', sha: 'web' },
        { path: 'profiles', type: 'tree', sha: 'pro' },
      ],
    },
    [`${API}/git/trees/pro?recursive=1`]: {
      tree: [{ path: FIXTURE.VENDOR, type: 'tree', sha: 'v' }, ...blobs],
      truncated: false,
    },
  };
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    calls.push({ url, authorization: headers.get('authorization') });
    running += 1;
    peak = Math.max(peak, running);
    try {
      await new Promise((resolve) => setTimeout(resolve, 1));
      const answer =
        override?.(url, calls) ??
        (url === `${API}/commits/v9.9.9`
          ? new TextEncoder().encode(COMMIT)
          : url.startsWith(RAW)
            ? files.get(decodeURIComponent(url.slice(RAW.length)))
            : routes[url] === undefined
              ? undefined
              : { status: 200, body: routes[url] });
      if (answer === undefined) return new Response('Not Found', { status: 404 });
      if (answer instanceof Uint8Array) return new Response(answer, { status: 200 });
      return new Response(JSON.stringify(answer.body ?? {}), {
        status: answer.status,
        headers: answer.headers ?? {},
      });
    } finally {
      running -= 1;
    }
  };
  return { fetch, calls, peak: () => peak };
}

function transport(github: ReturnType<typeof fakeGitHub>, extra: object = {}) {
  const clock = new FakeClock(START);
  const slept: number[] = [];
  return {
    clock,
    slept,
    transport: githubTransport({
      clock,
      fetch: github.fetch as typeof fetch,
      sleep: async (ms) => {
        slept.push(ms);
      },
      ...extra,
    }),
  };
}

describe('githubTransport', () => {
  it('finds the latest release, its commit and the profiles tree, then reads raw files', async () => {
    const github = fakeGitHub();
    const { transport: orca } = transport(github);
    const source = new OrcaCatalogSource(orca);
    expect(await source.release()).toEqual({
      name: 'OrcaSlicer',
      label: 'v9.9.9',
      commit: COMMIT,
      url: `https://github.com/OrcaSlicer/OrcaSlicer/tree/${COMMIT}/resources/profiles`,
      license: 'AGPL-3.0',
    });
    expect(github.calls.map((call) => call.url)).toEqual([
      `${API}/releases/latest`,
      `${API}/commits/v9.9.9`,
      `${API}/git/trees/${COMMIT}`,
      `${API}/git/trees/res`,
      `${API}/git/trees/pro?recursive=1`,
    ]);

    const { model } = await source.resolve(`${FIXTURE.VENDOR}/${FIXTURE.MITTENS}`, ['0.4']);
    expect(model.ref.url).toBe(
      `https://github.com/OrcaSlicer/OrcaSlicer/blob/${COMMIT}/resources/profiles/Whiskers%20Works/machine/Whiskers%20Works%20Mittens%20220.json`,
    );
    const raw = github.calls.filter((call) => call.url.startsWith(RAW));
    expect(raw.map((call) => decodeURIComponent(call.url.slice(RAW.length)))).toContain(
      `${FIXTURE.VENDOR}.json`,
    );
  });

  it('reads each file once and keeps the release for ten minutes', async () => {
    const github = fakeGitHub();
    const { transport: orca, clock } = transport(github);
    const source = new OrcaCatalogSource(orca);
    await source.models(FIXTURE.VENDOR);
    const first = github.calls.length;
    await source.models(FIXTURE.VENDOR);
    expect(github.calls.length).toBe(first);

    clock.advance(10 * 60 * 1000);
    await source.release();
    // A new look at the release, but the tree of the same commit is not listed again.
    expect(github.calls.slice(first).map((call) => call.url)).toEqual([
      `${API}/releases/latest`,
      `${API}/commits/v9.9.9`,
    ]);
  });

  it('runs at most four file requests at a time', async () => {
    const github = fakeGitHub();
    const { transport: orca } = transport(github);
    const snapshot = await orca.snapshot();
    await Promise.all([...snapshot.files.keys()].map((path) => orca.read(snapshot, path)));
    expect(github.peak()).toBe(4);
  });

  it('waits out a short Retry-After once', async () => {
    let refused = false;
    const github = fakeGitHub((url) => {
      if (url !== `${API}/releases/latest` || refused) return undefined;
      refused = true;
      return { status: 429, headers: { 'retry-after': '3' } };
    });
    const { transport: orca, slept } = transport(github);
    expect((await orca.snapshot()).release.label).toBe('v9.9.9');
    expect(slept).toEqual([3000]);
  });

  it('gives up on a long wait with the time GitHub names', async () => {
    const github = fakeGitHub((url) =>
      url === `${API}/releases/latest`
        ? { status: 403, headers: { 'retry-after': '120', 'x-ratelimit-remaining': '0' } }
        : undefined,
    );
    const { transport: orca, slept } = transport(github);
    const error = await orca.snapshot().catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(CatalogRateLimitError);
    expect(error).toMatchObject({ retryAt: new Date(START.getTime() + 120_000), tokenUsed: false });
    expect(slept).toEqual([]);
  });

  it('gives up at once when the hourly limit is spent, with its reset time', async () => {
    const reset = Math.floor(START.getTime() / 1000) + 1800;
    const github = fakeGitHub((url) =>
      url.startsWith(RAW)
        ? {
            status: 403,
            headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) },
          }
        : undefined,
    );
    const { transport: orca } = transport(github, { token: async () => 'ghp_catnip' });
    const source = new OrcaCatalogSource(orca);
    await expect(source.models(FIXTURE.VENDOR)).rejects.toMatchObject({
      name: 'CatalogRateLimitError',
      retryAt: new Date(reset * 1000),
      tokenUsed: true,
    });
  });

  it('stops sending once GitHub has refused, until the time it named', async () => {
    const reset = Math.floor(START.getTime() / 1000) + 600;
    const github = fakeGitHub((url) =>
      url.startsWith(RAW)
        ? {
            status: 429,
            headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) },
          }
        : undefined,
    );
    const { transport: orca, clock } = transport(github);
    const snapshot = await orca.snapshot();
    const paths = [...snapshot.files.keys()];
    const results = await Promise.allSettled(paths.map((path) => orca.read(snapshot, path)));
    expect(results.every((result) => result.status === 'rejected')).toBe(true);
    // The four requests already on their way were refused; the rest were never sent.
    const raw = () => github.calls.filter((call) => call.url.startsWith(RAW)).length;
    expect(raw()).toBe(4);
    expect(
      results.every(
        (result) => result.status === 'rejected' && result.reason instanceof CatalogRateLimitError,
      ),
    ).toBe(true);

    clock.advance(600_000);
    await orca.read(snapshot, paths[0] as string).catch(() => {});
    expect(raw()).toBe(5);
  });

  it('does not ask for the latest release again while the rate limit lasts', async () => {
    const reset = Math.floor(START.getTime() / 1000) + 1800;
    const github = fakeGitHub((url) =>
      url === `${API}/releases/latest`
        ? {
            status: 403,
            headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) },
          }
        : undefined,
    );
    const { transport: orca, clock } = transport(github);
    const releases = () => github.calls.filter((call) => call.url === `${API}/releases/latest`);
    await expect(orca.snapshot()).rejects.toBeInstanceOf(CatalogRateLimitError);
    clock.advance(60_000);
    await expect(orca.snapshot()).rejects.toBeInstanceOf(CatalogRateLimitError);
    expect(releases()).toHaveLength(1);

    clock.advance(1800_000);
    await orca.snapshot().catch(() => {});
    expect(releases()).toHaveLength(2);
  });

  it('sends the token to GitHub and never to a mirror', async () => {
    const github = fakeGitHub();
    const { transport: orca } = transport(github, { token: async () => 'ghp_catnip' });
    const source = new OrcaCatalogSource(orca);
    await source.image(`${FIXTURE.VENDOR}/${FIXTURE.MITTENS}`);
    expect(github.calls.length).toBeGreaterThan(5);
    expect(github.calls.every((call) => call.authorization === 'Bearer ghp_catnip')).toBe(true);

    const mirrored = fakeGitHub((url) => {
      if (url.startsWith('https://mirror.example/')) {
        return new TextEncoder().encode('{}');
      }
      return undefined;
    });
    const { transport: mirror } = transport(mirrored, {
      token: async () => 'ghp_catnip',
      rawBase: 'https://mirror.example',
    });
    const snapshot = await mirror.snapshot();
    await mirror.read(snapshot, `${FIXTURE.VENDOR}.json`).catch(() => {});
    const toMirror = mirrored.calls.filter((call) =>
      call.url.startsWith('https://mirror.example/'),
    );
    expect(toMirror).toHaveLength(1);
    expect(toMirror[0]?.authorization).toBeNull();
  });

  it('says when GitHub refuses the token', async () => {
    const github = fakeGitHub((url) =>
      url === `${API}/releases/latest`
        ? { status: 401, body: { message: 'Bad credentials' } }
        : undefined,
    );
    const { transport: orca } = transport(github, { token: async () => 'ghp_wrong' });
    await expect(orca.snapshot()).rejects.toBeInstanceOf(CatalogTokenError);
  });

  it('refuses a file that does not match its hash in the release', async () => {
    const github = fakeGitHub((url) =>
      url === `${RAW}blacklist.json` ? new TextEncoder().encode('{"tampered":true}') : undefined,
    );
    const { transport: orca } = transport(github);
    const snapshot = await orca.snapshot();
    await expect(orca.read(snapshot, 'blacklist.json')).rejects.toBeInstanceOf(
      CatalogUnavailableError,
    );
  });

  it('turns a network failure into an unavailable source and tries again next time', async () => {
    let down = true;
    const github = fakeGitHub();
    const { transport: orca } = transport(github, {
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        if (down) throw new TypeError('fetch failed');
        return github.fetch(input, init);
      }) as typeof fetch,
    });
    await expect(orca.snapshot()).rejects.toBeInstanceOf(CatalogUnavailableError);
    down = false;
    expect((await orca.snapshot()).release.commit).toBe(COMMIT);
  });
});
