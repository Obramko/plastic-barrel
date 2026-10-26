import { createHash } from 'node:crypto';
import type { CatalogRelease } from '@plastic-barrel/core';

export interface OrcaFileEntry {
  /** The file's Git blob SHA when the transport knows it without reading the file. */
  sha: string | null;
}

/** One consistent view of `resources/profiles`: the release it belongs to and every file in it. */
export interface OrcaSnapshot {
  release: CatalogRelease;
  /** By path relative to `resources/profiles`, such as `Whiskers Works/machine/x.json`. */
  files: ReadonlyMap<string, OrcaFileEntry>;
}

/** Where Orca's files come from: GitHub, a local folder, or memory in tests. */
export interface OrcaTransport {
  snapshot(): Promise<OrcaSnapshot>;
  /** Reads a file listed in the snapshot. */
  read(snapshot: OrcaSnapshot, path: string): Promise<Uint8Array>;
  /** Where people can see the file, for attribution; null when it has no public address. */
  fileUrl(snapshot: OrcaSnapshot, path: string): string | null;
}

/** Git's blob SHA of the bytes (`sha1("blob <length>\0" + bytes)`), as a tree lists it. */
export function gitBlobSha(bytes: Uint8Array): string {
  return createHash('sha1').update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex');
}

/** Runs at most `size` tasks at a time, in the order they arrive. */
export class Limiter {
  readonly #size: number;
  #running = 0;
  readonly #waiting: Array<() => void> = [];

  constructor(size: number) {
    this.#size = size;
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.#running >= this.#size) {
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    }
    this.#running += 1;
    try {
      return await task();
    } finally {
      this.#running -= 1;
      this.#waiting.shift()?.();
    }
  }
}

/** Keeps the most recently used values up to a total size in bytes. */
export class ByteCache {
  readonly #limit: number;
  readonly #entries = new Map<string, Uint8Array>();
  #bytes = 0;

  constructor(limit: number) {
    this.#limit = limit;
  }

  get(key: string): Uint8Array | undefined {
    const value = this.#entries.get(key);
    if (value !== undefined) {
      this.#entries.delete(key);
      this.#entries.set(key, value);
    }
    return value;
  }

  set(key: string, value: Uint8Array): void {
    if (value.byteLength > this.#limit) return;
    const old = this.#entries.get(key);
    if (old !== undefined) {
      this.#entries.delete(key);
      this.#bytes -= old.byteLength;
    }
    this.#entries.set(key, value);
    this.#bytes += value.byteLength;
    for (const [oldest, bytes] of this.#entries) {
      if (this.#bytes <= this.#limit) break;
      this.#entries.delete(oldest);
      this.#bytes -= bytes.byteLength;
    }
  }
}
