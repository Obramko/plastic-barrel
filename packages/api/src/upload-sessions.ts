import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { type Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Clock } from '@plastic-barrel/core';
import type { ErrorCode } from './errors.ts';
import { type DebugLog, NO_DEBUG_LOG } from './log-book.ts';

/** The part size a client is told to send (upload sessions design, section 3). */
export const PART_BYTES = 8 * 1024 * 1024;

/** How long a session lives without a request. */
export const SESSION_IDLE_MS = 60 * 60_000;

/** A refusal with the HTTP status and code a route answers it with. */
export class UploadSessionError extends Error {
  readonly status: number;
  readonly code: ErrorCode;

  constructor(status: number, code: ErrorCode, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** What a failed session tells its client. */
export interface SessionFailure {
  status: number;
  code: ErrorCode | null;
  message: string;
}

/** Who sends a request: the account and its permissions at that moment. */
export interface SessionCaller {
  userId: string;
  permissions: ReadonlySet<string>;
  /** The scope the request comes through; a session of another scope answers as unknown. */
  scope?: string;
}

/** What the consumer that opens a session says about it. */
export interface OpenInput {
  /** The account that may send the parts and finish it. */
  owner: string;
  /** The permission the owner must still have at each part and at the finish. */
  permission: string;
  /**
   * Where the session may be reached, such as one credential of the owner's; a request from another
   * scope, or from none, finds no such session. Without it, only requests without a scope find it.
   */
  scope?: string;
  /** The file's name, for the client to show. */
  name: string;
  /** The file's size in bytes, which the consumer has already checked against its own limit. */
  sizeBytes: number;
  /**
   * The free space the disk must have for this file, `sizeBytes` by default; more when the consumer
   * writes a copy of it, as a farm restore unpacks its archive.
   */
  roomBytes?: number;
  /** A check of the file's first `bytes` bytes, run once they have arrived; null lets it pass. */
  head?: {
    bytes: number;
    check: (head: Uint8Array) => { status: number; code: ErrorCode; message: string } | null;
  };
  /**
   * Takes the whole file once every byte is in and answers what the client reads in `result`; an
   * `UploadSessionError` becomes the session's error. `path` is the file itself, which the consumer
   * may move away instead of copying it; whatever is left there is deleted afterwards.
   */
  finish: (source: Readable, path: string) => Promise<unknown>;
}

export type SessionState = 'receiving' | 'processing' | 'done' | 'failed';

/** A session as a client sees it. */
export interface SessionView {
  id: string;
  name: string;
  sizeBytes: number;
  offsetBytes: number;
  partBytes: number;
  state: SessionState;
  result: unknown;
  error: SessionFailure | null;
  expiresAt: Date;
}

interface Session {
  id: string;
  input: OpenInput;
  offset: number;
  state: SessionState;
  headChecked: boolean;
  result: unknown;
  error: SessionFailure | null;
  touchedAt: number;
  /** The part being written, which a newer part stops. */
  writing: { stop: () => void; done: Promise<void> } | null;
  settled: Promise<void>;
}

/**
 * Files on their way in, part by part (upload sessions design). The bytes are appended to one file
 * per session under `dir`; nothing holds a part in memory. A session belongs to the account that
 * opened it and lives in this process only: a restart ends it, and `dir` sits in `tmp/`, which the
 * start empties.
 */
export class UploadSessions {
  readonly #dir: string;
  readonly #clock: Clock;
  readonly #room: (bytes: number) => Promise<void>;
  readonly #onError: (error: unknown) => void;
  readonly #debug: DebugLog;
  readonly #sessions = new Map<string, Session>();

  constructor(deps: {
    dir: string;
    clock: Clock;
    /** Throws when `bytes` more would not fit on the disk, such as `FileStore.ensureRoom`. */
    room: (bytes: number) => Promise<void>;
    /** Hears of a consumer's failure that was not a refusal; the client gets a 500. */
    onError?: (error: unknown) => void;
    /** Where the sessions' steps go when the `uploads` category is on. */
    debug?: DebugLog;
  }) {
    this.#dir = deps.dir;
    this.#clock = deps.clock;
    this.#room = deps.room;
    this.#onError = deps.onError ?? (() => {});
    this.#debug = deps.debug ?? NO_DEBUG_LOG;
  }

  /** How many sessions there are, how many still take parts, and the bytes they hold on disk. */
  stats(): { open: number; receiving: number; bytes: number } {
    let receiving = 0;
    let bytes = 0;
    for (const session of this.#sessions.values()) {
      if (session.state === 'receiving') receiving += 1;
      if (session.state === 'receiving' || session.state === 'processing') bytes += session.offset;
    }
    return { open: this.#sessions.size, receiving, bytes };
  }

  /** Opens a session once the disk has room for it and for what the open sessions still expect. */
  async open(input: OpenInput): Promise<SessionView> {
    const expected = [...this.#sessions.values()]
      .filter((session) => session.state === 'receiving')
      .reduce((sum, session) => sum + session.input.sizeBytes - session.offset, 0);
    await this.#room((input.roomBytes ?? input.sizeBytes) + expected);
    await mkdir(this.#dir, { recursive: true });
    const id = randomUUID();
    await (await open(this.#path(id), 'wx')).close();
    const session: Session = {
      id,
      input,
      offset: 0,
      state: 'receiving',
      headChecked: input.head === undefined,
      result: null,
      error: null,
      touchedAt: this.#now(),
      writing: null,
      settled: Promise.resolve(),
    };
    this.#sessions.set(id, session);
    this.#debug.write('uploads', 'Upload session opened', {
      sessionId: id,
      owner: input.owner,
      name: input.name,
      sizeBytes: input.sizeBytes,
    });
    return this.#view(session);
  }

  get(id: string, caller: Pick<SessionCaller, 'userId' | 'scope'>): SessionView {
    const session = this.#mine(id, caller);
    session.touchedAt = this.#now();
    return this.#view(session);
  }

  /**
   * Appends a part that starts at `offset`. A part still being written for the session is stopped
   * first; what it wrote stays. A part that breaks off keeps what arrived, and the client reads the
   * offset to go on.
   */
  async append(
    id: string,
    caller: SessionCaller,
    offset: number,
    source: Readable,
  ): Promise<SessionView> {
    try {
      const session = this.#allowed(id, caller);
      if (session.writing !== null) {
        session.writing.stop();
        await session.writing.done.catch(() => {});
      }
      this.#receiving(session);
      if (offset !== session.offset) {
        throw new UploadSessionError(
          409,
          'wrong_offset',
          `The file has come to byte ${session.offset}; send the part that starts there`,
        );
      }
      const stopper = new AbortController();
      const done = this.#write(session, source, stopper.signal);
      session.writing = { stop: () => stopper.abort(), done };
      try {
        await done;
      } finally {
        if (session.writing?.done === done) session.writing = null;
        session.touchedAt = this.#now();
      }
      await this.#checkHead(session);
      return this.#view(session);
    } catch (error) {
      // An unread body would hold its request open.
      source.resume();
      throw error;
    }
  }

  /**
   * Hands the whole file to the consumer in the background and answers at once. Asking again while
   * it runs, or after, answers how it went.
   */
  finish(id: string, caller: SessionCaller): SessionView {
    const session = this.#allowed(id, caller);
    session.touchedAt = this.#now();
    if (session.state !== 'receiving') return this.#view(session);
    if (session.writing !== null) {
      throw new UploadSessionError(409, 'upload_incomplete', 'A part is still arriving');
    }
    if (session.offset < session.input.sizeBytes) {
      throw new UploadSessionError(
        409,
        'upload_incomplete',
        `${session.offset} of ${session.input.sizeBytes} bytes have arrived`,
      );
    }
    session.state = 'processing';
    session.settled = this.#process(session);
    return this.#view(session);
  }

  /** Resolves once the consumer is done with a finished session; for tests and shutdown. */
  async settled(id: string): Promise<void> {
    await this.#sessions.get(id)?.settled;
  }

  /** Ends the sessions nobody touched for an hour and deletes their bytes; answers how many. */
  async sweep(): Promise<number> {
    const before = this.#now() - SESSION_IDLE_MS;
    let ended = 0;
    for (const session of [...this.#sessions.values()]) {
      if (session.touchedAt > before || session.state === 'processing') continue;
      session.writing?.stop();
      this.#sessions.delete(session.id);
      await this.#discard(session);
      ended += 1;
    }
    if (ended > 0) this.#debug.write('uploads', 'Upload sessions swept', { ended });
    return ended;
  }

  /** Stops every part, waits for the consumers and deletes every session's bytes. */
  async stop(): Promise<void> {
    const all = [...this.#sessions.values()];
    for (const session of all) session.writing?.stop();
    await Promise.all(all.map((session) => session.settled));
    for (const session of all) await this.#discard(session);
    this.#sessions.clear();
  }

  async #write(session: Session, source: Readable, signal: AbortSignal): Promise<void> {
    const room = session.input.sizeBytes - session.offset;
    let counted = 0;
    let past = false;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        counted += chunk.length;
        if (counted > room) {
          past = true;
          done(new Error('past the declared size'));
          return;
        }
        done(null, chunk);
      },
    });
    try {
      await pipeline(source, limit, createWriteStream(this.#path(session.id), { flags: 'a' }), {
        signal,
      });
    } catch (error) {
      if (past) {
        await this.#fail(session, {
          status: 413,
          code: 'past_declared_size',
          message: `The parts go past the declared ${session.input.sizeBytes} bytes`,
        });
        throw new UploadSessionError(
          413,
          'past_declared_size',
          `The parts go past the declared ${session.input.sizeBytes} bytes`,
        );
      }
      session.offset = await this.#size(session);
      if (signal.aborted) {
        throw new UploadSessionError(409, 'part_interrupted', 'A newer part replaced this one');
      }
      throw error;
    }
    session.offset = await this.#size(session);
  }

  async #checkHead(session: Session): Promise<void> {
    const head = session.input.head;
    if (session.headChecked || head === undefined) return;
    if (session.offset < Math.min(head.bytes, session.input.sizeBytes)) return;
    session.headChecked = true;
    const file = await open(this.#path(session.id), 'r');
    let bytes: Uint8Array;
    try {
      const buffer = Buffer.alloc(Math.min(head.bytes, session.offset));
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      bytes = buffer.subarray(0, bytesRead);
    } finally {
      await file.close();
    }
    const refusal = head.check(bytes);
    if (refusal === null) return;
    await this.#fail(session, refusal);
    throw new UploadSessionError(refusal.status, refusal.code, refusal.message);
  }

  async #process(session: Session): Promise<void> {
    try {
      const path = this.#path(session.id);
      session.result = await session.input.finish(createReadStream(path), path);
      session.state = 'done';
    } catch (error) {
      session.state = 'failed';
      if (error instanceof UploadSessionError) {
        session.error = { status: error.status, code: error.code, message: error.message };
      } else {
        this.#onError(error);
        session.error = { status: 500, code: null, message: 'Internal server error' };
      }
    } finally {
      session.touchedAt = this.#now();
      await this.#discard(session);
      this.#debug.write('uploads', 'Upload session finished', {
        sessionId: session.id,
        state: session.state,
        error: session.error,
      });
    }
  }

  async #fail(session: Session, failure: SessionFailure): Promise<void> {
    session.state = 'failed';
    session.error = failure;
    this.#debug.write('uploads', 'Upload session refused', { sessionId: session.id, failure });
    await this.#discard(session);
  }

  async #discard(session: Session): Promise<void> {
    await rm(this.#path(session.id), { force: true });
  }

  /** The session of this caller that may still take bytes, with its permission checked. */
  #allowed(id: string, caller: SessionCaller): Session {
    const session = this.#mine(id, caller);
    if (!caller.permissions.has(session.input.permission)) {
      throw new UploadSessionError(
        403,
        'missing_permission',
        `This needs the permission ${session.input.permission}`,
      );
    }
    return session;
  }

  #receiving(session: Session): void {
    if (session.state !== 'receiving') {
      throw new UploadSessionError(
        409,
        'upload_session_closed',
        'The session takes no more parts: it is finished or failed',
      );
    }
  }

  #mine(id: string, caller: Pick<SessionCaller, 'userId' | 'scope'>): Session {
    const session = this.#sessions.get(id);
    if (
      session === undefined ||
      session.input.owner !== caller.userId ||
      (session.input.scope ?? null) !== (caller.scope ?? null)
    ) {
      throw new UploadSessionError(404, 'upload_session_not_found', 'No such upload session');
    }
    return session;
  }

  async #size(session: Session): Promise<number> {
    try {
      return (await stat(this.#path(session.id))).size;
    } catch {
      return 0;
    }
  }

  #path(id: string): string {
    return join(this.#dir, id);
  }

  #now(): number {
    return this.#clock.now().getTime();
  }

  #view(session: Session): SessionView {
    return {
      id: session.id,
      name: session.input.name,
      sizeBytes: session.input.sizeBytes,
      offsetBytes: session.offset,
      partBytes: PART_BYTES,
      state: session.state,
      result: session.result,
      error: session.error,
      expiresAt: new Date(session.touchedAt + SESSION_IDLE_MS),
    };
  }
}
