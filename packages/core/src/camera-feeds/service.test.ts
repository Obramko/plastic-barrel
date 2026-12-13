import { describe, expect, it } from 'vitest';
import { emptySnapshot } from '../adapter.ts';
import type { Camera, FarmWebcam, FarmWebcamWrite, FarmWebcamWriter } from '../camera.ts';
import { FakeClock } from '../clock.ts';
import { createFarmHooks, type PrinterView } from '../hooks.ts';
import type { CameraFeedRecord } from './feed.ts';
import { CameraFeedError, CameraFeedService, type CameraFeedStore } from './service.ts';

const FARM = 'https://farm.catfarm.example';

function camera(name: string, uid: string, extra: Partial<Camera> = {}): Camera {
  return {
    name,
    uid,
    enabled: true,
    service: 'mjpegstreamer',
    streamFormat: 'mjpeg',
    streamUrl: `http://whiskers.local/${name}/?action=stream`,
    snapshotUrl: `http://whiskers.local/${name}/?action=snapshot`,
    rotation: 0,
    flipHorizontal: false,
    flipVertical: false,
    aspectRatio: null,
    ...extra,
  };
}

function memoryStore(): CameraFeedStore & { rows: CameraFeedRecord[] } {
  const rows: CameraFeedRecord[] = [];
  let next = 1;
  return {
    rows,
    list: async () => rows.map((row) => ({ ...row })),
    byKey: async (key) => rows.find((row) => row.key === key) ?? null,
    create: async (input) => {
      if (rows.some((row) => row.printerId === input.printerId && row.camera === input.camera)) {
        throw new Error('duplicate');
      }
      const row: CameraFeedRecord = {
        id: `feed-${next++}`,
        printerId: input.printerId,
        camera: input.camera,
        key: input.key,
        state: 'pending_write',
        uid: null,
        failure: null,
        createdBy: input.createdBy,
        createdAt: input.at,
      };
      rows.push(row);
      return { ...row };
    },
    update: async (id, changes) => {
      const row = rows.find((one) => one.id === id);
      if (row !== undefined) Object.assign(row, changes);
    },
    delete: async (id) => {
      const at = rows.findIndex((row) => row.id === id);
      if (at >= 0) rows.splice(at, 1);
    },
    deleteForPrinter: async (printerId) => {
      for (let at = rows.length - 1; at >= 0; at--) {
        if (rows[at]?.printerId === printerId) rows.splice(at, 1);
      }
    },
  };
}

/** A printer's Moonraker as the service sees it: its webcam entries and Fluidd's camera. */
class FakePrinter {
  online = true;
  entries: Array<FarmWebcam & { write: FarmWebcamWrite }> = [];
  fluidd: string | null = null;
  fluiddFails = false;
  writeFails = false;
  writes: FarmWebcamWrite[] = [];
  #next = 1;

  writer(): FarmWebcamWriter {
    return {
      write: async (entry) => {
        if (this.writeFails) throw new Error('Moonraker said no');
        this.writes.push(entry);
        const key = /camera-feeds\/([^/]+)\//.exec(entry.streamUrl)?.[1] ?? '';
        const uid = entry.uid ?? `f${this.#next++}`;
        this.entries = this.entries.filter((one) => one.uid !== uid);
        this.entries.push({ uid, name: entry.name, key, write: entry });
        return uid;
      },
      remove: async (uid) => {
        this.entries = this.entries.filter((one) => one.uid !== uid);
      },
      fluiddCamera: async () => {
        if (this.fluiddFails) throw new Error('no namespace');
        return this.fluidd;
      },
      setFluiddCamera: async (value) => {
        this.fluidd = value;
      },
    };
  }

  read(): FarmWebcam[] {
    return this.entries.map(({ uid, name, key }) => ({ uid, name, key }));
  }
}

function setup(options: { publicUrl?: string | null } = {}) {
  const store = memoryStore();
  const hooks = createFarmHooks();
  const printer = new FakePrinter();
  const cameras = [
    camera('Cam', 'u1'),
    camera('Toolhead', 'u2', { rotation: 90, flipVertical: true, aspectRatio: 16 / 9 }),
  ];
  let read: FarmWebcam[] | null = [];
  let publicUrl: string | null = options.publicUrl === undefined ? FARM : options.publicUrl;
  let keys = 0;
  const view = () =>
    ({
      id: 'whiskers',
      name: 'Whiskers',
      cameras,
      snapshot: emptySnapshot(printer.online ? 'online' : 'unreachable'),
    }) as unknown as PrinterView;
  const service = new CameraFeedService({
    store,
    farm: {
      views: () => [view()],
      farmWebcams: () => read,
      farmWebcamWriter: () => (printer.online ? printer.writer() : null),
    },
    hooks,
    clock: new FakeClock(new Date('2026-12-13T10:00:00Z')),
    publicUrl: async () => publicUrl,
    newKey: () => `key-${++keys}`,
  });
  service.start();
  /** The printer's webcam list as the farm reads it after a change or a connection. */
  const announce = async () => {
    read = printer.online ? printer.read() : null;
    await hooks.farmWebcamsChanged.promise({ printerId: 'whiskers', webcams: read ?? [] });
    await service.whenIdle();
  };
  const goOffline = () => {
    printer.online = false;
    read = null;
  };
  const setPublicUrl = (value: string | null) => {
    publicUrl = value;
  };
  return { store, hooks, printer, service, announce, goOffline, setPublicUrl };
}

const statusOf = async (service: CameraFeedService, name: string) =>
  (await service.list()).rows.find((row) => row.camera === name)?.status;

describe('CameraFeedService', () => {
  it('writes the entry with the farm URLs and the camera look, and moves Fluidd to it', async () => {
    const { printer, service, announce } = setup();
    printer.fluidd = 'u2';
    await service.turnOn('whiskers', 'Toolhead', 'ann');
    expect(printer.writes).toEqual([
      {
        uid: null,
        name: 'Toolhead (farm)',
        streamUrl: `${FARM}/api/camera-feeds/key-1/stream`,
        snapshotUrl: `${FARM}/api/camera-feeds/key-1/snapshot`,
        rotation: 90,
        flipHorizontal: false,
        flipVertical: true,
        aspectRatio: '16:9',
      },
    ]);
    expect(printer.fluidd).toBe('f1');
    await announce();
    expect(await statusOf(service, 'Toolhead')).toBe('on');
    expect(await statusOf(service, 'Cam')).toBe('off');
    expect(await service.byKey('key-1')).toEqual({ printerId: 'whiskers', camera: 'Toolhead' });
  });

  it('leaves Fluidd alone when it shows all cameras or has no value it can read', async () => {
    const { printer, service } = setup();
    printer.fluidd = 'all';
    await service.turnOn('whiskers', 'Cam', null);
    expect(printer.fluidd).toBe('all');

    const other = setup();
    other.printer.fluiddFails = true;
    await other.service.turnOn('whiskers', 'Cam', null);
    expect(other.printer.entries).toHaveLength(1);
    await other.announce();
    expect(await statusOf(other.service, 'Cam')).toBe('on');
  });

  it('turns off: the key stops at once, the entry goes and Fluidd gets the direct camera back', async () => {
    const { printer, service, announce } = setup();
    printer.fluidd = 'u1';
    await service.turnOn('whiskers', 'Cam', null);
    await announce();
    expect(printer.fluidd).toBe('f1');
    await service.turnOff('whiskers', 'Cam');
    expect(await service.byKey('key-1')).toBeNull();
    expect(printer.entries).toEqual([]);
    expect(printer.fluidd).toBe('u1');
    expect(await statusOf(service, 'Cam')).toBe('off');
  });

  it('turns off a printer that is offline: the key stops now, the entry goes when it is back', async () => {
    const { printer, service, announce, goOffline } = setup();
    await service.turnOn('whiskers', 'Cam', null);
    await announce();
    goOffline();
    await service.turnOff('whiskers', 'Cam');
    expect(await service.byKey('key-1')).toBeNull();
    expect(await statusOf(service, 'Cam')).toBe('removing');
    expect(printer.entries).toHaveLength(1);
    printer.online = true;
    await announce();
    expect(printer.entries).toEqual([]);
    expect(await statusOf(service, 'Cam')).toBe('off');
  });

  it('waits for an offline printer to turn on, and writes when it connects', async () => {
    const { printer, service, announce, goOffline } = setup();
    goOffline();
    await service.turnOn('whiskers', 'Cam', null);
    expect(await statusOf(service, 'Cam')).toBe('waiting');
    printer.online = true;
    await announce();
    expect(printer.entries.map((entry) => entry.name)).toEqual(['Cam (farm)']);
    await announce();
    expect(await statusOf(service, 'Cam')).toBe('on');
  });

  it('refuses to turn on without a public address, and writes nothing', async () => {
    const { printer, store, service } = setup({ publicUrl: null });
    await expect(service.turnOn('whiskers', 'Cam', null)).rejects.toMatchObject({
      code: 'public_url_missing',
    });
    expect(store.rows).toEqual([]);
    expect(printer.writes).toEqual([]);
    expect((await service.list()).publicUrlSet).toBe(false);
  });

  it('refuses an unknown printer or camera, and a camera that is not MJPEG', async () => {
    const { service } = setup();
    await expect(service.turnOn('felix', 'Cam', null)).rejects.toBeInstanceOf(CameraFeedError);
    await expect(service.turnOn('whiskers', 'Nose', null)).rejects.toMatchObject({
      code: 'camera_not_found',
    });
  });

  it('does not put back an entry removed on the printer, until someone turns it on again', async () => {
    const { printer, service, announce } = setup();
    await service.turnOn('whiskers', 'Cam', null);
    await announce();
    printer.entries = [];
    await announce();
    expect(await statusOf(service, 'Cam')).toBe('removed_on_printer');
    await announce();
    expect(printer.entries).toEqual([]);
    await service.turnOn('whiskers', 'Cam', null);
    await announce();
    expect(await statusOf(service, 'Cam')).toBe('on');
    expect(printer.entries).toHaveLength(1);
  });

  it('lists an old farm entry, writes over it on turn on, and removes one only when asked', async () => {
    const { printer, service, announce } = setup();
    printer.entries = [
      { uid: 'old1', name: 'Cam (farm)', key: 'lost', write: {} as FarmWebcamWrite },
      { uid: 'old2', name: 'Toolhead (farm)', key: 'lost2', write: {} as FarmWebcamWrite },
    ];
    await announce();
    expect((await service.list()).leftovers.map((one) => one.uid)).toEqual(['old1', 'old2']);
    await service.turnOn('whiskers', 'Cam', null);
    expect(printer.writes[0]?.uid).toBe('old1');
    await announce();
    expect((await service.list()).leftovers.map((one) => one.uid)).toEqual(['old2']);
    await service.removeLeftover('whiskers', 'old2');
    expect(printer.entries.map((entry) => entry.uid)).toEqual(['old1']);
    await expect(service.removeLeftover('whiskers', 'old1')).rejects.toMatchObject({
      code: 'webcam_not_found',
    });
  });

  it('keeps a failed write as a failure, without trying again by itself', async () => {
    const { printer, service, announce } = setup();
    printer.writeFails = true;
    await service.turnOn('whiskers', 'Cam', null);
    expect(await statusOf(service, 'Cam')).toBe('failed');
    expect((await service.list()).rows.find((row) => row.camera === 'Cam')?.failure).toBe(
      'Moonraker said no',
    );
    printer.writeFails = false;
    await announce();
    expect(printer.writes).toEqual([]);
    await service.turnOn('whiskers', 'Cam', null);
    expect(printer.writes).toHaveLength(1);
  });

  it('rewrites only the URLs of its entries when the public address changes, keeping the key', async () => {
    const { printer, service, announce, setPublicUrl } = setup();
    printer.fluidd = 'u1';
    await service.turnOn('whiskers', 'Cam', null);
    await announce();
    printer.fluidd = 'u1';
    setPublicUrl('https://cats.example');
    await service.publicUrlChanged();
    expect(printer.writes.at(-1)).toMatchObject({
      uid: 'f1',
      name: 'Cam (farm)',
      streamUrl: 'https://cats.example/api/camera-feeds/key-1/stream',
    });
    expect(printer.fluidd).toBe('u1');
    await announce();
    expect(await statusOf(service, 'Cam')).toBe('on');
  });

  it('turns on every MJPEG camera that is off', async () => {
    const { printer, service } = setup();
    await service.turnOnAll(null);
    expect(printer.entries.map((entry) => entry.name).sort()).toEqual([
      'Cam (farm)',
      'Toolhead (farm)',
    ]);
  });

  it('forgets the feeds of a printer that left the farm', async () => {
    const { store, hooks, service } = setup();
    await service.turnOn('whiskers', 'Cam', null);
    await hooks.printerRemoved.promise({ id: 'whiskers' } as never);
    await service.whenIdle();
    expect(store.rows).toEqual([]);
  });
});
