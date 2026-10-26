import {
  CatalogRateLimitError,
  type CatalogRelease,
  CatalogTokenError,
  CatalogUnavailableError,
  type Clock,
} from '@plastic-barrel/core';
import {
  ByteCache,
  gitBlobSha,
  Limiter,
  type OrcaFileEntry,
  type OrcaSnapshot,
  type OrcaTransport,
} from './transport.ts';

export interface GitHubTransportOptions {
  clock: Clock;
  fetch?: typeof fetch;
  /** Read before every request, so a token changed in the settings applies at once. */
  token?: () => Promise<string | null>;
  /** `owner/name`; Orca Slicer's own repository by default. */
  repository?: string;
  /** For a mirror or a proxy. A token is only ever sent to GitHub's own hosts. */
  apiBase?: string;
  rawBase?: string;
  /** How long the latest release is trusted before GitHub is asked again; 10 minutes. */
  releaseTtlMs?: number;
  /** How many files are fetched at a time; 4. API requests always go one at a time. */
  rawConcurrency?: number;
  /** Total size of files kept in memory; 32 MB. */
  cacheBytes?: number;
  /** The longest `Retry-After` waited out before giving up; 10 s. */
  maxWaitMs?: number;
  /** How long one request may take; 30 s. */
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const TOKEN_HOSTS = new Set(['api.github.com', 'raw.githubusercontent.com']);
const PROFILES = ['resources', 'profiles'];

interface TreeEntry {
  path: string;
  type: string;
  sha: string;
}

function isTree(value: unknown): value is { tree: TreeEntry[]; truncated?: boolean } {
  return (
    typeof value === 'object' && value !== null && Array.isArray((value as { tree?: unknown }).tree)
  );
}

/** When GitHub says it will answer again, from `Retry-After` or the rate-limit reset. */
function retryAt(response: Response, now: Date): Date | null {
  const after = response.headers.get('retry-after');
  if (after !== null) {
    const seconds = Number(after);
    if (Number.isFinite(seconds)) return new Date(now.getTime() + Math.max(0, seconds) * 1000);
    const at = Date.parse(after);
    if (Number.isFinite(at)) return new Date(at);
  }
  const reset = Number(response.headers.get('x-ratelimit-reset'));
  return Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000) : null;
}

function isRateLimited(response: Response): boolean {
  if (response.status === 429) return true;
  return (
    response.status === 403 &&
    (response.headers.get('x-ratelimit-remaining') === '0' ||
      response.headers.get('retry-after') !== null)
  );
}

/**
 * Reads Orca Slicer's profiles from GitHub at the latest stable release (spec 4.12.3, 4.12.4): a few
 * API calls find the release, its commit and the tree of `resources/profiles` with every file's blob
 * SHA; files then come from `raw.githubusercontent.com` at that commit and are checked against their
 * SHA. Releases are cached for a while, trees and files by commit.
 */
export function githubTransport(options: GitHubTransportOptions): OrcaTransport {
  const doFetch = options.fetch ?? fetch;
  const repository = options.repository ?? 'OrcaSlicer/OrcaSlicer';
  const apiBase = options.apiBase ?? 'https://api.github.com';
  const rawBase = options.rawBase ?? 'https://raw.githubusercontent.com';
  const releaseTtlMs = options.releaseTtlMs ?? 10 * 60 * 1000;
  const maxWaitMs = options.maxWaitMs ?? 10_000;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const api = new Limiter(1);
  const raw = new Limiter(options.rawConcurrency ?? 4);
  const files = new ByteCache(options.cacheBytes ?? 32 * 1024 * 1024);
  const trees = new Map<string, Promise<Map<string, OrcaFileEntry>>>();
  const reading = new Map<string, Promise<Uint8Array>>();
  let latest: { at: number; snapshot: Promise<OrcaSnapshot> } | null = null;
  /**
   * After GitHub refused, requests waiting in the queue fail at once until the time it named (a
   * minute when it named none), unless the token has changed since.
   */
  let refused: { error: CatalogRateLimitError; untilMs: number; token: string | null } | null =
    null;
  /** How long a refusal that names no time is assumed to last. */
  const UNNAMED_WAIT_MS = 60_000;

  async function get(url: string, accept: string, limiter: Limiter): Promise<Uint8Array> {
    return limiter.run(async () => {
      for (let attempt = 0; ; attempt++) {
        const token = TOKEN_HOSTS.has(new URL(url).hostname)
          ? ((await options.token?.()) ?? null)
          : null;
        if (refused !== null) {
          const stillRefused =
            options.clock.now().getTime() < refused.untilMs && refused.token === token;
          if (stillRefused) throw refused.error;
          refused = null;
        }
        const headers: Record<string, string> = { accept, 'user-agent': 'plastic-barrel' };
        if (token !== null) headers.authorization = `Bearer ${token}`;
        let response: Response;
        try {
          response = await doFetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
        } catch (error) {
          throw new CatalogUnavailableError(`GitHub did not answer: ${url}`, { cause: error });
        }
        if (response.ok) return new Uint8Array(await response.arrayBuffer());
        await response.body?.cancel();
        if (isRateLimited(response)) {
          const now = options.clock.now();
          const until = retryAt(response, now);
          const waitMs = until === null ? null : until.getTime() - now.getTime();
          const shortWait = response.headers.get('retry-after') !== null && waitMs !== null;
          if (attempt === 0 && shortWait && waitMs <= maxWaitMs) {
            await sleep(waitMs);
            continue;
          }
          const error = new CatalogRateLimitError(until, token !== null);
          refused = { error, untilMs: until?.getTime() ?? now.getTime() + UNNAMED_WAIT_MS, token };
          throw error;
        }
        if (response.status === 401 && token !== null) throw new CatalogTokenError();
        throw new CatalogUnavailableError(`GitHub answered ${response.status}: ${url}`);
      }
    });
  }

  async function getJson(path: string): Promise<unknown> {
    const bytes = await get(
      `${apiBase}/repos/${repository}/${path}`,
      'application/vnd.github+json',
      api,
    );
    try {
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch (error) {
      throw new CatalogUnavailableError(`GitHub answered something unreadable for ${path}`, {
        cause: error,
      });
    }
  }

  async function tree(sha: string, recursive = false): Promise<TreeEntry[]> {
    const body = await getJson(`git/trees/${sha}${recursive ? '?recursive=1' : ''}`);
    if (!isTree(body)) throw new CatalogUnavailableError(`GitHub sent no tree for ${sha}`);
    if (body.truncated === true) {
      throw new CatalogUnavailableError(`GitHub cut the tree of ${sha} short`);
    }
    return body.tree;
  }

  async function profiles(commit: string): Promise<Map<string, OrcaFileEntry>> {
    let sha = commit;
    for (const name of PROFILES) {
      const entry = (await tree(sha)).find((item) => item.path === name && item.type === 'tree');
      if (entry === undefined) {
        throw new CatalogUnavailableError(`The release has no ${PROFILES.join('/')} folder`);
      }
      sha = entry.sha;
    }
    const listing = new Map<string, OrcaFileEntry>();
    for (const entry of await tree(sha, true)) {
      if (entry.type === 'blob') listing.set(entry.path, { sha: entry.sha });
    }
    return listing;
  }

  async function load(): Promise<OrcaSnapshot> {
    const release = await getJson('releases/latest');
    const tag = (release as { tag_name?: unknown }).tag_name;
    if (typeof tag !== 'string' || tag === '') {
      throw new CatalogUnavailableError('GitHub named no latest release');
    }
    const commit = new TextDecoder()
      .decode(
        await get(
          `${apiBase}/repos/${repository}/commits/${encodeURIComponent(tag)}`,
          'application/vnd.github.sha',
          api,
        ),
      )
      .trim();
    if (!/^[0-9a-f]{40}$/.test(commit)) {
      throw new CatalogUnavailableError(`GitHub named no commit for ${tag}`);
    }
    let listing = trees.get(commit);
    if (listing === undefined) {
      listing = profiles(commit);
      trees.set(commit, listing);
      listing.catch(() => trees.delete(commit));
      // Only the newest release matters; an older tree goes.
      for (const key of trees.keys()) if (key !== commit) trees.delete(key);
    }
    const info: CatalogRelease = {
      name: 'OrcaSlicer',
      label: tag,
      commit,
      url: `https://github.com/${repository}/tree/${commit}/${PROFILES.join('/')}`,
      license: 'AGPL-3.0',
    };
    return { release: info, files: await listing };
  }

  function encodePath(path: string): string {
    return [...PROFILES, ...path.split('/')].map(encodeURIComponent).join('/');
  }

  return {
    snapshot() {
      const now = options.clock.now().getTime();
      if (latest === null || now - latest.at >= releaseTtlMs) {
        const snapshot = load();
        const entry = { at: now, snapshot };
        latest = entry;
        snapshot.catch(() => {
          if (latest === entry) latest = null;
        });
      }
      return latest.snapshot;
    },

    async read(snapshot, path) {
      const entry = snapshot.files.get(path);
      const commit = snapshot.release.commit;
      if (entry === undefined || commit === null) {
        throw new CatalogUnavailableError(`The release has no file ${path}`);
      }
      const key = `${commit}/${path}`;
      const cached = files.get(key);
      if (cached !== undefined) return cached;
      let pending = reading.get(key);
      if (pending === undefined) {
        pending = get(`${rawBase}/${repository}/${commit}/${encodePath(path)}`, '*/*', raw).then(
          (bytes) => {
            if (entry.sha !== null && gitBlobSha(bytes) !== entry.sha) {
              throw new CatalogUnavailableError(`${path} does not match its hash in the release`);
            }
            files.set(key, bytes);
            return bytes;
          },
        );
        reading.set(key, pending);
        void pending.finally(() => reading.delete(key)).catch(() => {});
      }
      return pending;
    },

    fileUrl(snapshot, path) {
      return snapshot.release.commit === null
        ? null
        : `https://github.com/${repository}/blob/${snapshot.release.commit}/${encodePath(path)}`;
    },
  };
}
