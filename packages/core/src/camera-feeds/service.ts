import {
  CAMERA_FEED_PATH,
  type Camera,
  type FarmWebcam,
  type FarmWebcamWrite,
  type FarmWebcamWriter,
} from '../camera.ts';
import type { Clock } from '../clock.ts';
import { callSafely, type FarmHooks, type PrinterView } from '../hooks.ts';
import type { CameraFeedRecord } from './feed.ts';
import { fluiddAfterAdd, fluiddAfterRemove } from './fluidd.ts';
import { type CameraFeedStatus, feedStatus } from './status.ts';

/** What the service keeps its feeds in. */
export interface CameraFeedStore {
  list(): Promise<CameraFeedRecord[]>;
  byKey(key: string): Promise<CameraFeedRecord | null>;
  create(input: {
    printerId: string;
    camera: string;
    key: string;
    createdBy: string | null;
    at: Date;
  }): Promise<CameraFeedRecord>;
  update(
    id: string,
    changes: Partial<Pick<CameraFeedRecord, 'key' | 'state' | 'uid' | 'failure'>>,
  ): Promise<void>;
  delete(id: string): Promise<void>;
  deleteForPrinter(printerId: string): Promise<void>;
}

/** What the service needs of the farm. */
export interface CameraFeedFarm {
  views(): PrinterView[];
  farmWebcams(printerId: string): FarmWebcam[] | null;
  farmWebcamWriter(printerId: string): FarmWebcamWriter | null;
}

export interface CameraFeedServiceDeps {
  store: CameraFeedStore;
  farm: CameraFeedFarm;
  hooks: FarmHooks;
  clock: Clock;
  /** The farm's public address without a trailing slash; null when none is set. */
  publicUrl(): Promise<string | null>;
  /** A new key that cannot be guessed: 32 random bytes as base64url. */
  newKey(): string;
  onError?: (error: unknown) => void;
}

/** One camera of a printer in the list of cameras for other apps. */
export interface CameraFeedRow {
  printerId: string;
  printerName: string;
  camera: string;
  status: CameraFeedStatus;
  /** Why the last write failed, for `failed`; null otherwise. */
  failure: string | null;
}

/** A farm entry on a printer whose key this farm does not hold (spec, section 7). */
export interface LeftoverWebcam {
  printerId: string;
  printerName: string;
  uid: string;
  name: string;
}

/** Why a feed could not be turned on, or a leftover removed. */
export class CameraFeedError extends Error {
  readonly code:
    | 'printer_not_found'
    | 'camera_not_found'
    | 'not_mjpeg'
    | 'public_url_missing'
    | 'webcam_not_found'
    | 'printer_offline';

  constructor(code: CameraFeedError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

const TAP = 'camera-feeds';

/** The name of the farm's entry for a camera. */
export function farmWebcamName(camera: string): string {
  return `${camera} (farm)`;
}

/** Common ratios as `W:H`, which the printer software takes; another ratio is left out. */
const RATIOS: ReadonlyArray<[number, number]> = [
  [16, 9],
  [4, 3],
  [3, 2],
  [1, 1],
  [21, 9],
  [9, 16],
  [3, 4],
];

function ratioText(ratio: number | null): string | null {
  if (ratio === null) return null;
  const found = RATIOS.find(([w, h]) => Math.abs(w / h - ratio) < 0.01);
  return found === undefined ? null : `${found[0]}:${found[1]}`;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The cameras that Fluidd, Mobileraker and other apps watch through the farm (cameras in other apps
 * spec and ADR 0023). It keeps one feed per printer and camera, writes the farm's webcam entry onto
 * the printer and removes it, swaps the camera Fluidd shows between a camera and its twin, and
 * finishes on connect what waited for an offline printer. Work on one printer runs one at a time.
 */
export class CameraFeedService {
  readonly #deps: CameraFeedServiceDeps;
  readonly #queues = new Map<string, Promise<void>>();
  /** What the list shows of each printer, to tell clients only when it changed. */
  readonly #seen = new Map<string, string>();

  constructor(deps: CameraFeedServiceDeps) {
    this.#deps = deps;
  }

  start(): void {
    const { hooks } = this.#deps;
    hooks.farmWebcamsChanged.tapPromise(TAP, async ({ printerId }) => {
      await this.#serial(printerId, () => this.#sync(printerId));
      await this.#changed(printerId);
    });
    hooks.printerUpdated.tapPromise(TAP, async (view) => {
      const seen = `${view.snapshot.connection}|${view.cameras
        .map((camera) => `${camera.name}:${camera.enabled}:${camera.streamFormat}`)
        .join(',')}`;
      if (this.#seen.get(view.id) === seen) return;
      this.#seen.set(view.id, seen);
      await this.#changed(view.id);
    });
    hooks.printerRemoved.tapPromise(TAP, async ({ id }) => {
      this.#seen.delete(id);
      await this.#serial(id, () => this.#deps.store.deleteForPrinter(id));
      await this.#changed(id);
    });
  }

  /** Resolves once the work queued so far is done; for tests. */
  async whenIdle(): Promise<void> {
    await Promise.all([...this.#queues.values()]);
  }

  async list(): Promise<{
    rows: CameraFeedRow[];
    leftovers: LeftoverWebcam[];
    publicUrlSet: boolean;
  }> {
    const feeds = await this.#deps.store.list();
    const keys = new Set(feeds.flatMap((feed) => (feed.key === null ? [] : [feed.key])));
    const rows: CameraFeedRow[] = [];
    const leftovers: LeftoverWebcam[] = [];
    for (const view of this.#deps.farm.views()) {
      const entries = this.#deps.farm.farmWebcams(view.id);
      const mine = feeds.filter((feed) => feed.printerId === view.id);
      const cameras = view.cameras.filter((camera) => camera.enabled);
      const row = (camera: Camera | null, name: string, feed: CameraFeedRecord | null) => {
        const status = feedStatus({ camera, feed, entries });
        rows.push({
          printerId: view.id,
          printerName: view.name,
          camera: name,
          status,
          failure: status === 'failed' ? (feed?.failure ?? null) : null,
        });
      };
      for (const camera of cameras) {
        row(camera, camera.name, mine.find((feed) => feed.camera === camera.name) ?? null);
      }
      for (const feed of mine) {
        if (!cameras.some((camera) => camera.name === feed.camera)) row(null, feed.camera, feed);
      }
      for (const entry of entries ?? []) {
        if (entry.uid !== null && !keys.has(entry.key)) {
          leftovers.push({
            printerId: view.id,
            printerName: view.name,
            uid: entry.uid,
            name: entry.name,
          });
        }
      }
    }
    return { rows, leftovers, publicUrlSet: (await this.#deps.publicUrl()) !== null };
  }

  /**
   * Lets other apps watch a camera: a feed with a key, written onto the printer now or when it
   * connects. A feed that failed, waits to be removed or was removed on the printer is written again.
   */
  async turnOn(printerId: string, cameraName: string, by: string | null): Promise<CameraFeedRow> {
    const view = this.#view(printerId);
    const camera = view.cameras.find((one) => one.name === cameraName && one.enabled);
    if (camera === undefined) throw new CameraFeedError('camera_not_found', 'Camera not found');
    if (camera.streamFormat !== 'mjpeg') {
      throw new CameraFeedError('not_mjpeg', 'Only an MJPEG camera can be relayed');
    }
    if ((await this.#deps.publicUrl()) === null) {
      throw new CameraFeedError('public_url_missing', "The farm's public address is not set");
    }
    await this.#serial(printerId, async () => {
      const { store } = this.#deps;
      const feed = (await store.list()).find(
        (one) => one.printerId === printerId && one.camera === cameraName,
      );
      if (feed === undefined) {
        await store.create({
          printerId,
          camera: cameraName,
          key: this.#deps.newKey(),
          createdBy: by,
          at: this.#deps.clock.now(),
        });
      } else {
        await store.update(feed.id, {
          key: feed.key ?? this.#deps.newKey(),
          state: 'pending_write',
          failure: null,
        });
      }
      await this.#sync(printerId);
    });
    await this.#changed(printerId);
    const row = (await this.list()).rows.find(
      (one) => one.printerId === printerId && one.camera === cameraName,
    );
    if (row === undefined) throw new CameraFeedError('camera_not_found', 'Camera not found');
    return row;
  }

  /** Stops other apps watching a camera: the key ends now, the entry goes now or on connect. */
  async turnOff(printerId: string, cameraName: string): Promise<void> {
    await this.#serial(printerId, async () => {
      const feed = (await this.#deps.store.list()).find(
        (one) => one.printerId === printerId && one.camera === cameraName,
      );
      if (feed === undefined) return;
      await this.#deps.store.update(feed.id, { key: null, state: 'pending_remove', failure: null });
      await this.#sync(printerId);
    });
    await this.#changed(printerId);
  }

  /** Turns on every MJPEG camera of every printer that is off. */
  async turnOnAll(by: string | null): Promise<void> {
    if ((await this.#deps.publicUrl()) === null) {
      throw new CameraFeedError('public_url_missing', "The farm's public address is not set");
    }
    for (const row of (await this.list()).rows) {
      if (row.status === 'off') await this.turnOn(row.printerId, row.camera, by);
    }
  }

  /** Removes a farm entry whose key this farm does not hold; nothing else (spec, section 7). */
  async removeLeftover(printerId: string, uid: string): Promise<void> {
    this.#view(printerId);
    await this.#serial(printerId, async () => {
      const keys = new Set(
        (await this.#deps.store.list()).flatMap((feed) => (feed.key === null ? [] : [feed.key])),
      );
      const entry = this.#deps.farm.farmWebcams(printerId)?.find((one) => one.uid === uid);
      if (entry === undefined || keys.has(entry.key)) {
        throw new CameraFeedError('webcam_not_found', 'No old farm entry with this id');
      }
      const writer = this.#deps.farm.farmWebcamWriter(printerId);
      if (writer === null) throw new CameraFeedError('printer_offline', 'The printer is offline');
      await writer.remove(uid);
    });
    await this.#changed(printerId);
  }

  /** The camera a key lets its holder watch; null for a key nobody holds or one turned off. */
  async byKey(key: string): Promise<{ printerId: string; camera: string } | null> {
    const feed = await this.#deps.store.byKey(key);
    if (feed === null || feed.state === 'pending_remove') return null;
    return { printerId: feed.printerId, camera: feed.camera };
  }

  /**
   * The public address changed: every entry still on its printer, or on a printer that is offline,
   * is written again with the new address, now or when the printer connects.
   */
  async publicUrlChanged(): Promise<void> {
    const feeds = await this.#deps.store.list();
    const printers = new Set<string>();
    for (const feed of feeds) {
      if (feed.state !== 'written' || feed.failure !== null) continue;
      const entries = this.#deps.farm.farmWebcams(feed.printerId);
      if (entries !== null && !entries.some((entry) => entry.uid === feed.uid)) continue;
      await this.#deps.store.update(feed.id, { state: 'pending_write' });
      printers.add(feed.printerId);
    }
    for (const printerId of printers) {
      await this.#serial(printerId, () => this.#sync(printerId));
      await this.#changed(printerId);
    }
  }

  #view(printerId: string): PrinterView {
    const view = this.#deps.farm.views().find((one) => one.id === printerId);
    if (view === undefined) throw new CameraFeedError('printer_not_found', 'Printer not found');
    return view;
  }

  /** Does on the printer what its feeds wait for, while it is online and its entries were read. */
  async #sync(printerId: string): Promise<void> {
    const writer = this.#deps.farm.farmWebcamWriter(printerId);
    const entries = this.#deps.farm.farmWebcams(printerId);
    const view = this.#deps.farm.views().find((one) => one.id === printerId);
    if (writer === null || entries === null || view === undefined) return;
    const feeds = (await this.#deps.store.list()).filter((feed) => feed.printerId === printerId);
    const held = new Set(feeds.flatMap((feed) => (feed.key === null ? [] : [feed.key])));
    for (const feed of feeds) {
      try {
        if (feed.state === 'pending_remove') {
          await this.#remove(feed, view, entries, writer);
        } else if (feed.state === 'pending_write' && feed.failure === null) {
          await this.#write(feed, view, entries, held, writer);
        }
      } catch (error) {
        await this.#deps.store.update(feed.id, { failure: message(error) });
      }
    }
  }

  async #write(
    feed: CameraFeedRecord,
    view: PrinterView,
    entries: readonly FarmWebcam[],
    held: ReadonlySet<string>,
    writer: FarmWebcamWriter,
  ): Promise<void> {
    const camera = view.cameras.find((one) => one.name === feed.camera && one.enabled);
    const base = await this.#deps.publicUrl();
    if (
      camera === undefined ||
      camera.streamFormat !== 'mjpeg' ||
      base === null ||
      feed.key === null
    ) {
      return;
    }
    const name = farmWebcamName(feed.camera);
    // Its own entry when it is still there; else an old farm entry of the same name, written over.
    const own = entries.find((entry) => entry.uid !== null && entry.uid === feed.uid);
    const leftover = entries.find(
      (entry) => entry.uid !== null && entry.name === name && !held.has(entry.key),
    );
    const target = own ?? leftover ?? null;
    const url = `${base}${CAMERA_FEED_PATH}${feed.key}`;
    const entry: FarmWebcamWrite = {
      uid: target?.uid ?? null,
      // A rename a person made in Fluidd stays.
      name: own?.name ?? name,
      streamUrl: `${url}/stream`,
      snapshotUrl: `${url}/snapshot`,
      rotation: camera.rotation,
      flipHorizontal: camera.flipHorizontal,
      flipVertical: camera.flipVertical,
      aspectRatio: ratioText(camera.aspectRatio),
    };
    const uid = await writer.write(entry);
    await this.#deps.store.update(feed.id, { state: 'written', uid, failure: null });
    // Only a new entry moves Fluidd; a rewrite of the address keeps what a person picked.
    if (own !== undefined) return;
    try {
      const next = fluiddAfterAdd(await writer.fluiddCamera(), camera.uid ?? null, uid);
      if (next !== null) await writer.setFluiddCamera(next);
    } catch (error) {
      this.#deps.onError?.(error);
    }
  }

  async #remove(
    feed: CameraFeedRecord,
    view: PrinterView,
    entries: readonly FarmWebcam[],
    writer: FarmWebcamWriter,
  ): Promise<void> {
    const uid = feed.uid;
    if (uid !== null && entries.some((entry) => entry.uid === uid)) {
      let active: string | null = null;
      try {
        active = await writer.fluiddCamera();
      } catch (error) {
        this.#deps.onError?.(error);
      }
      await writer.remove(uid);
      const direct = view.cameras.find((one) => one.name === feed.camera)?.uid ?? null;
      const next = fluiddAfterRemove(active, uid, direct);
      if (next !== null) {
        await writer.setFluiddCamera(next).catch((error: unknown) => this.#deps.onError?.(error));
      }
    }
    await this.#deps.store.delete(feed.id);
  }

  async #serial<T>(printerId: string, work: () => Promise<T>): Promise<T> {
    const before = this.#queues.get(printerId) ?? Promise.resolve();
    const run = before.then(work, work);
    const done = run.then(
      () => undefined,
      () => undefined,
    );
    this.#queues.set(printerId, done);
    void done.then(() => {
      if (this.#queues.get(printerId) === done) this.#queues.delete(printerId);
    });
    return run;
  }

  async #changed(printerId: string): Promise<void> {
    await callSafely(this.#deps.hooks.cameraFeedsChanged, { printerId }, (error) =>
      this.#deps.onError?.(error),
    );
  }
}
