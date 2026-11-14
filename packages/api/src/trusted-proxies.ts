import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const HOST_NAME = /^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*$/i;

/**
 * The entries of `PB_TRUSTED_PROXIES`: comma-separated addresses, CIDR ranges and host names of the
 * proxies whose `X-Forwarded-For` the server believes. Unset or empty trusts none.
 */
export function parseTrustedProxies(value: string | undefined): {
  entries: string[];
  problems: string[];
} {
  const entries = (value ?? '').split(',').flatMap((entry) => entry.trim() || []);
  const problems = entries
    .filter((entry) => kindOf(entry) === null)
    .map((entry) => `PB_TRUSTED_PROXIES: ${entry} is not an address, a range or a host name`);
  return { entries, problems };
}

type Kind = 'address' | 'range' | 'name';

function kindOf(entry: string): Kind | null {
  if (isIP(entry) !== 0) return 'address';
  const [address = '', prefix, ...rest] = entry.split('/');
  if (prefix !== undefined && rest.length === 0) {
    const family = isIP(address);
    const bits = Number(prefix);
    const max = family === 4 ? 32 : 128;
    return family !== 0 && /^\d+$/.test(prefix) && bits <= max ? 'range' : null;
  }
  return HOST_NAME.test(entry) ? 'name' : null;
}

/** Resolves a host name to all its current addresses. */
export type ResolveHost = (name: string) => Promise<string[]>;

const resolveHost: ResolveHost = async (name) =>
  (await lookup(name, { all: true })).map((found) => found.address);

/**
 * Which peers may tell the server the client's address. Addresses and ranges hold for good; a host
 * name, such as a compose service, stands for the addresses it resolved to at the last refresh, so a
 * proxy container that restarts with a new address is trusted again after the next one.
 */
export class TrustedProxies {
  readonly #fixed = new BlockList();
  readonly #names: string[] = [];
  readonly #resolve: ResolveHost;
  #resolved = new Set<string>();
  readonly any: boolean;

  constructor(entries: readonly string[], resolve: ResolveHost = resolveHost) {
    this.#resolve = resolve;
    this.any = entries.length > 0;
    for (const entry of entries) {
      const kind = kindOf(entry);
      if (kind === 'address') this.#fixed.addAddress(entry, family(entry));
      else if (kind === 'range') {
        const [address = '', prefix = ''] = entry.split('/');
        this.#fixed.addSubnet(address, Number(prefix), family(address));
      } else if (kind === 'name') this.#names.push(entry);
    }
  }

  /** Whether a peer at this address is a trusted proxy. */
  trusts(address: string): boolean {
    const plain = unmapped(address);
    if (isIP(plain) === 0) return false;
    return this.#resolved.has(plain) || this.#fixed.check(plain, family(plain));
  }

  /**
   * The client of a request whose `ip` is the result of the walk through `X-Forwarded-For`. When that
   * walk ends at a trusted proxy, no hop named the client, as when a Cloudflare tunnel passes no
   * `X-Forwarded-For`; then a single valid `CF-Connecting-IP` names it. When the walk found a client,
   * any `CF-Connecting-IP` came from that client and is ignored: nginx passes on what a client sends.
   */
  clientAddress(request: {
    ip: string;
    headers: Record<string, string | string[] | undefined>;
  }): string {
    if (!this.trusts(request.ip)) return request.ip;
    const named = request.headers['cf-connecting-ip'];
    if (typeof named !== 'string') return request.ip;
    const address = unmapped(named.trim());
    return isIP(address) === 0 ? request.ip : address;
  }

  /** Looks the host names up again; a name that does not resolve stands for no address. */
  async refresh(): Promise<void> {
    const found = await Promise.all(
      this.#names.map((name) => this.#resolve(name).catch(() => [] as string[])),
    );
    this.#resolved = new Set(found.flat().map(unmapped));
  }

  /** Refreshes the host names every `intervalMs` until the returned function is called. */
  follow(intervalMs: number): () => void {
    if (this.#names.length === 0) return () => {};
    const timer = setInterval(() => void this.refresh(), intervalMs);
    timer.unref();
    return () => clearInterval(timer);
  }
}

function family(address: string): 'ipv4' | 'ipv6' {
  return isIP(address) === 4 ? 'ipv4' : 'ipv6';
}

/** `::ffff:10.0.0.5`, as a dual-stack socket reports an IPv4 peer, is `10.0.0.5`. */
function unmapped(address: string): string {
  const v4 = address.toLowerCase().startsWith('::ffff:') ? address.slice(7) : null;
  return v4 !== null && isIP(v4) === 4 ? v4 : address;
}
