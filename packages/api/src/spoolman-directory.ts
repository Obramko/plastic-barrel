import type {
  Clock,
  SpoolmanDirectory,
  SpoolmanFilament,
  SpoolmanStatus,
  SpoolmanStockSpool,
} from '@plastic-barrel/core';
import { SpoolmanAuthError, type SpoolmanClient } from './spoolman-client.ts';

/** Where the farm's Spoolman is and how to sign in to it. */
export interface SpoolmanTarget {
  url: string;
  username: string | null;
  password: string | null;
}

/** When the lists were last read and how many entries they held, for the External services tab. */
export interface SpoolmanReadInfo {
  at: Date | null;
  filaments: number | null;
  spools: number | null;
}

/** The farm's Spoolman as the server keeps it: the port, plus what the settings tab needs. */
export interface ServerSpoolmanDirectory extends SpoolmanDirectory {
  /** Reads the configured address again and drops the cached lists; call it after a change. */
  reload(): Promise<void>;
  lastRead(): SpoolmanReadInfo;
}

export interface SpoolmanDirectoryOptions {
  /** The configured Spoolman's address and login, or null while the farm has none. */
  spoolman: () => Promise<SpoolmanTarget | null>;
  /** A client for a target; it may throw for an address it refuses. */
  connect: (target: SpoolmanTarget) => SpoolmanClient;
  clock: Clock;
  /** How long a list is kept before Spoolman is asked again; a minute. */
  ttlMs?: number;
}

interface Cached<T> {
  /** The last list Spoolman gave; null until it answered once. */
  value: T | null;
  /** When Spoolman was last asked, whatever it answered. */
  askedAt: number | null;
  ok: boolean;
  /** The last read failed because Spoolman refused the login or password. */
  rejected: boolean;
  pending: Promise<T | null> | null;
}

const empty = <T>(): Cached<T> => ({
  value: null,
  askedAt: null,
  ok: true,
  rejected: false,
  pending: null,
});

/**
 * The farm's Spoolman read directly (M2a plan R2): each list is cached for `ttlMs`; while Spoolman
 * does not answer, the last list stays and the status is `unavailable`. A failed read is not
 * retried before `ttlMs` either, so a Spoolman that is down slows no route down.
 */
export function createSpoolmanDirectory(
  options: SpoolmanDirectoryOptions,
): ServerSpoolmanDirectory {
  const ttlMs = options.ttlMs ?? 60_000;
  let target: SpoolmanTarget | null = null;
  let client: SpoolmanClient | null = null;
  let loaded = false;
  let filaments = empty<SpoolmanFilament[]>();
  let spools = empty<SpoolmanStockSpool[]>();
  let readAt: Date | null = null;

  async function ensureLoaded(): Promise<void> {
    if (!loaded) await reload();
  }

  async function reload(): Promise<void> {
    target = await options.spoolman();
    loaded = true;
    try {
      client = target === null ? null : options.connect(target);
    } catch {
      client = null;
    }
    filaments = empty();
    spools = empty();
    readAt = null;
  }

  async function read<T>(
    cache: () => Cached<T>,
    fetch: (client: SpoolmanClient) => Promise<T>,
  ): Promise<T | null> {
    await ensureLoaded();
    if (target === null) return null;
    const entry = cache();
    const now = options.clock.now().getTime();
    if (entry.askedAt !== null && now - entry.askedAt < ttlMs) return entry.value;
    if (entry.pending !== null) return entry.pending;
    entry.pending = (async () => {
      try {
        if (client === null) throw new Error('The Spoolman address is refused');
        const value = await fetch(client);
        entry.value = value;
        entry.ok = true;
        entry.rejected = false;
        readAt = options.clock.now();
      } catch (error) {
        entry.ok = false;
        entry.rejected = error instanceof SpoolmanAuthError;
      } finally {
        entry.askedAt = options.clock.now().getTime();
        entry.pending = null;
      }
      return entry.value;
    })();
    return entry.pending;
  }

  return {
    status(): SpoolmanStatus {
      if (target === null) return 'unconfigured';
      if (filaments.rejected || spools.rejected) return 'rejected';
      return filaments.ok && spools.ok ? 'available' : 'unavailable';
    },
    filaments: () =>
      read(
        () => filaments,
        (c) => c.filaments(),
      ),
    spools: () =>
      read(
        () => spools,
        (c) => c.spools(),
      ),
    reload,
    lastRead: () => ({
      at: readAt,
      filaments: filaments.value?.length ?? null,
      spools: spools.value?.length ?? null,
    }),
  };
}
