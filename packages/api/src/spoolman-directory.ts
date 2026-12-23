import type {
  ArchivedSpool,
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
  /**
   * Asks Spoolman for the filaments and the spools now, whatever the age of the cached lists, and
   * keeps the answers. A read already under way is waited for and then followed by a new one. With
   * Spoolman down the last lists stay, as for any read; never throws.
   */
  refresh(): Promise<void>;
  lastRead(): SpoolmanReadInfo;
  /** Archived spools, cached like the other lists; null as for them. They leave the status alone. */
  archivedSpools(): Promise<ArchivedSpool[] | null>;
  /**
   * Writes a filament's density to Spoolman and drops the cached lists, so the next read shows it.
   * Throws when the farm has no Spoolman or the write fails.
   */
  setFilamentDensity(filamentId: string, density: number): Promise<void>;
  /**
   * One spool, archived or not, read from Spoolman now rather than from the cached lists. Throws
   * when the farm has no Spoolman or the read fails. It waits for a read of the list under way, so any
   * list that comes after it is newer.
   */
  spool(spoolId: string): Promise<SpoolmanStockSpool & { archived: boolean }>;
  /**
   * Writes a spool's used weight in grams, and puts the spool as Spoolman has it then into the cached
   * list. No list asked for before the write brings the old weight back. Throws when the farm has no
   * Spoolman or the write fails.
   */
  setSpoolUsed(spoolId: string, usedG: number): Promise<SpoolmanStockSpool>;
  /**
   * Archives a spool in Spoolman and drops the cached lists, so the next read leaves it out. Throws
   * when the farm has no Spoolman or the write fails.
   */
  archiveSpool(spoolId: string): Promise<void>;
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
  let archived = empty<ArchivedSpool[]>();
  let readAt: Date | null = null;
  /** The write of a used weight under way; the lists wait for it. */
  let writing: Promise<unknown> | null = null;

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
    archived = empty();
    readAt = null;
  }

  async function read<T>(
    cache: () => Cached<T>,
    fetch: (client: SpoolmanClient) => Promise<T>,
  ): Promise<T | null> {
    await ensureLoaded();
    if (writing !== null) await writing;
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

  /** Waits for a read under way, so a list it brings cannot be older than the one asked for now. */
  async function readNow<T>(
    cache: () => Cached<T>,
    fetch: (client: SpoolmanClient) => Promise<T>,
  ): Promise<void> {
    await cache().pending;
    cache().askedAt = null;
    await read(cache, fetch);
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
    archivedSpools: () =>
      read(
        () => archived,
        (c) => c.archivedSpools(),
      ),
    async setFilamentDensity(filamentId, density) {
      await ensureLoaded();
      if (client === null) throw new Error('The farm has no Spoolman it can reach');
      await client.setFilamentDensity(filamentId, density);
      // Keep the status and the last lists, but ask Spoolman again on the next read.
      for (const entry of [filaments, spools, archived]) entry.askedAt = null;
    },
    async spool(spoolId) {
      await ensureLoaded();
      if (client === null) throw new Error('The farm has no Spoolman it can reach');
      await spools.pending;
      if (writing !== null) await writing;
      return client.spool(spoolId);
    },
    async setSpoolUsed(spoolId, usedG) {
      await ensureLoaded();
      const to = client;
      if (to === null) throw new Error('The farm has no Spoolman it can reach');
      const before = writing;
      const write = (async () => {
        await before;
        await spools.pending;
        const written = await to.setSpoolUsed(spoolId, usedG);
        const list = spools.value?.map((spool) => (spool.id === spoolId ? written : spool));
        if (list !== undefined) spools.value = list;
        return written;
      })();
      const settled = write
        .catch(() => undefined)
        .then(() => {
          if (writing === settled) writing = null;
        });
      writing = settled;
      return write;
    },
    async archiveSpool(spoolId) {
      await ensureLoaded();
      if (client === null) throw new Error('The farm has no Spoolman it can reach');
      await client.archiveSpool(spoolId);
      for (const entry of [filaments, spools, archived]) entry.askedAt = null;
    },
    reload,
    async refresh() {
      await ensureLoaded();
      await Promise.all([
        readNow(
          () => filaments,
          (c) => c.filaments(),
        ),
        readNow(
          () => spools,
          (c) => c.spools(),
        ),
      ]);
    },
    lastRead: () => ({
      at: readAt,
      filaments: filaments.value?.length ?? null,
      spools: spools.value?.length ?? null,
    }),
  };
}
