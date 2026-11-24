import { PassThrough, type Readable } from 'node:stream';
import type { Clock } from '@plastic-barrel/core';
import { boundaryOf, CameraUnreachable, MjpegSplitter } from './mjpeg.ts';

/** The boundary between the frames of a stream the proxy sends. */
export const FRAME_BOUNDARY = 'pbframe';

/** The largest picture or frame the proxy takes from a camera (spec 4.9.6). */
export const MAX_PICTURE_BYTES = 8 * 1024 * 1024;

export interface CameraProxyTimeouts {
  /** How long a camera has to answer, and a stream to send its first frame. */
  answerMs: number;
  /** How long an upstream stays open after its last viewer left. */
  lingerMs: number;
  /** How long a stream may go without a frame before it counts as dead. */
  stallMs: number;
  /** How long a snapshot is kept. */
  snapshotCacheMs: number;
}

const DEFAULT_TIMEOUTS: CameraProxyTimeouts = {
  answerMs: 5000,
  lingerMs: 5000,
  stallMs: 15_000,
  snapshotCacheMs: 1000,
};

export interface Picture {
  type: string;
  body: Buffer;
}

/** One viewer of a stream: whole frames under `FRAME_BOUNDARY`, starting with the latest one. */
export interface Viewer {
  stream: Readable;
  /** Called when the viewer leaves; the upstream closes a while after the last one did. */
  stop(): void;
}

interface Snapshot {
  at: number;
  picture: Picture | null;
  pending: Promise<Picture> | null;
}

/** A frame as the proxy sends it: one part of its own multipart stream. */
function framePart(frame: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from(
      `--${FRAME_BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`,
    ),
    frame,
    Buffer.from('\r\n'),
  ]);
}

function unreachable(error: unknown): CameraUnreachable {
  if (error instanceof CameraUnreachable) return error;
  return new CameraUnreachable(error instanceof Error ? error.message : String(error));
}

/** One upstream MJPEG connection to a camera, shared by its viewers. */
class Upstream {
  readonly #viewers = new Set<PassThrough>();
  readonly #controller = new AbortController();
  readonly #timeouts: CameraProxyTimeouts;
  readonly #onEnd: () => void;
  #latest: Buffer | null = null;
  #ended = false;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #linger: ReturnType<typeof setTimeout> | null = null;
  readonly ready: Promise<void>;

  constructor(
    url: string,
    deps: { fetch: typeof fetch; timeouts: CameraProxyTimeouts; onEnd: () => void },
  ) {
    this.#timeouts = deps.timeouts;
    this.#onEnd = deps.onEnd;
    this.ready = new Promise<void>((resolve, reject) => {
      this.#wait(this.#timeouts.answerMs, 'The camera sent no frame in time');
      this.#read(url, deps.fetch, resolve).catch((error: unknown) => {
        this.end();
        reject(unreachable(error));
      });
    });
    // A viewer that awaits `ready` handles the failure; the promise itself must not go unhandled.
    this.ready.catch(() => {});
  }

  async #read(url: string, fetcher: typeof fetch, onFirst: () => void): Promise<void> {
    const response = await fetcher(url, { signal: this.#controller.signal });
    if (!response.ok) throw new CameraUnreachable(`The camera answered ${response.status}`);
    const boundary = boundaryOf(response.headers.get('content-type'));
    if (boundary === null || response.body === null) {
      throw new CameraUnreachable('The camera did not answer an MJPEG stream');
    }
    const splitter = new MjpegSplitter(boundary, MAX_PICTURE_BYTES);
    for await (const chunk of response.body) {
      for (const frame of splitter.push(Buffer.from(chunk))) {
        this.#latest = framePart(frame);
        this.#wait(this.#timeouts.stallMs, 'The camera stopped sending frames');
        for (const viewer of this.#viewers) this.#send(viewer, this.#latest);
        onFirst();
      }
    }
    throw new CameraUnreachable('The camera ended its stream');
  }

  /** Ends the upstream unless a frame comes within `ms`. */
  #wait(ms: number, reason: string): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#controller.abort(new CameraUnreachable(reason)), ms);
  }

  /** Writes a frame unless the viewer is still behind on the last one; a slow viewer skips frames. */
  #send(viewer: PassThrough, part: Buffer): void {
    if (!viewer.writableNeedDrain) viewer.write(part);
  }

  get ended(): boolean {
    return this.#ended;
  }

  add(): Viewer {
    if (this.#linger !== null) clearTimeout(this.#linger);
    this.#linger = null;
    const viewer = new PassThrough();
    this.#viewers.add(viewer);
    if (this.#latest !== null) this.#send(viewer, this.#latest);
    let stopped = false;
    return {
      stream: viewer,
      stop: () => {
        if (stopped) return;
        stopped = true;
        this.#viewers.delete(viewer);
        viewer.end();
        if (this.#viewers.size === 0 && !this.#ended) {
          this.#linger = setTimeout(() => this.end(), this.#timeouts.lingerMs);
        }
      },
    };
  }

  /**
   * Closes the upstream and breaks off every viewer's stream, so a viewer that reads the stream sees
   * it end and asks again. An image element that plays the stream gives no such sign: it keeps the
   * last frame.
   */
  end(): void {
    if (this.#ended) return;
    this.#ended = true;
    if (this.#timer !== null) clearTimeout(this.#timer);
    if (this.#linger !== null) clearTimeout(this.#linger);
    this.#controller.abort(new CameraUnreachable('The stream closed'));
    for (const viewer of this.#viewers) viewer.destroy();
    this.#viewers.clear();
    this.#onEnd();
  }
}

/**
 * Relays camera pictures, so a browser that cannot reach a printer still sees its cameras (spec
 * 4.9.6). A snapshot is kept a second, and requests that come while one is on its way wait for it.
 * A stream has one upstream connection per URL, shared by every viewer.
 */
export class CameraProxy {
  readonly #clock: Clock;
  readonly #fetch: typeof fetch;
  readonly #timeouts: CameraProxyTimeouts;
  readonly #snapshots = new Map<string, Snapshot>();
  readonly #upstreams = new Map<string, Upstream>();

  constructor(deps: {
    clock: Clock;
    fetch?: typeof fetch;
    timeouts?: Partial<CameraProxyTimeouts>;
  }) {
    this.#clock = deps.clock;
    this.#fetch = deps.fetch ?? fetch;
    this.#timeouts = { ...DEFAULT_TIMEOUTS, ...deps.timeouts };
  }

  /** One current picture from `url`; throws `CameraUnreachable` when the camera cannot give one. */
  snapshot(url: string): Promise<Picture> {
    const now = this.#clock.now().getTime();
    const kept = this.#snapshots.get(url);
    if (kept?.pending) return kept.pending;
    if (kept?.picture && now - kept.at < this.#timeouts.snapshotCacheMs) {
      return Promise.resolve(kept.picture);
    }
    const pending = this.#fetchPicture(url).then(
      (picture) => {
        this.#snapshots.set(url, { at: this.#clock.now().getTime(), picture, pending: null });
        return picture;
      },
      (error: unknown) => {
        this.#snapshots.delete(url);
        throw unreachable(error);
      },
    );
    this.#snapshots.set(url, { at: now, picture: null, pending });
    return pending;
  }

  async #fetchPicture(url: string): Promise<Picture> {
    const signal = AbortSignal.timeout(this.#timeouts.answerMs);
    const response = await this.#fetch(url, { signal });
    if (!response.ok) throw new CameraUnreachable(`The camera answered ${response.status}`);
    const type = response.headers.get('content-type') ?? '';
    if (!type.toLowerCase().startsWith('image/') || response.body === null) {
      await response.body?.cancel();
      throw new CameraUnreachable('The camera did not answer a picture');
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > MAX_PICTURE_BYTES) {
        throw new CameraUnreachable(`The camera sent a picture over ${MAX_PICTURE_BYTES} bytes`);
      }
      chunks.push(Buffer.from(chunk));
    }
    return { type, body: Buffer.concat(chunks) };
  }

  /**
   * Starts watching the stream at `url`. Resolves once the camera sent a frame; throws
   * `CameraUnreachable` when it does not in time or does not send MJPEG.
   */
  async watch(url: string): Promise<Viewer> {
    let upstream = this.#upstreams.get(url);
    if (upstream === undefined || upstream.ended) {
      const created: Upstream = new Upstream(url, {
        fetch: this.#fetch,
        timeouts: this.#timeouts,
        onEnd: () => {
          if (this.#upstreams.get(url) === created) this.#upstreams.delete(url);
        },
      });
      upstream = created;
      this.#upstreams.set(url, upstream);
    }
    const viewer = upstream.add();
    try {
      await upstream.ready;
    } catch (error) {
      viewer.stop();
      throw error;
    }
    return viewer;
  }

  /** Ends every stream and forgets every snapshot; for a server that shuts down. */
  close(): void {
    for (const upstream of [...this.#upstreams.values()]) upstream.end();
    this.#upstreams.clear();
    this.#snapshots.clear();
  }
}
