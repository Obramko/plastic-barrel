import { createHash } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
import { Readable } from 'node:stream';
import {
  type AdapterEvent,
  type CheckedDeletePath,
  type CheckedUploadPath,
  classifyMeshUpdate,
  FARM_CONFIG_INCLUDE,
  farmConfigFile,
  PRINTER_QUIRKS,
  type PrinterAdapter,
  PrinterFileError,
  type PrinterSnapshot,
  PrinterUploadError,
  StartRefused,
  StartUnclear,
} from '@plastic-barrel/core';
import { MoonrakerSim, type SimSpoolman } from '@plastic-barrel/moonraker-sim';
import { afterEach, describe, expect, it } from 'vitest';
import { createMoonrakerAdapter, READ_ONLY_HTTP_PATHS, READ_ONLY_METHODS } from './adapter.ts';
import { WriteRefusedError } from './write-guard.ts';

const FAST = {
  backoffInitialMs: 20,
  backoffMaxMs: 80,
  pollMs: 20,
  requestTimeoutMs: 2000,
  uploadIdleMs: 1000,
  livenessMs: 1000,
  printStartTimeoutMs: 100,
  spoolRetryMs: 20,
};

let sim: MoonrakerSim | undefined;
let adapter: PrinterAdapter | undefined;

afterEach(async () => {
  await adapter?.stop();
  await sim?.stop();
  adapter = undefined;
  sim = undefined;
});

interface Harness {
  sim: MoonrakerSim;
  events: AdapterEvent[];
  latest(): PrinterSnapshot | undefined;
  waitFor(
    predicate: (snapshot: PrinterSnapshot) => boolean,
    what: string,
  ): Promise<PrinterSnapshot>;
}

async function connect(
  apiKey = 'cat-key',
  configure?: (sim: MoonrakerSim) => void,
  spoolman?: SimSpoolman,
  history = true,
): Promise<Harness> {
  sim = await MoonrakerSim.start({
    apiKey: 'cat-key',
    ...(spoolman === undefined ? {} : { spoolman }),
    ...(history ? {} : { history: false }),
  });
  configure?.(sim);
  const events: AdapterEvent[] = [];
  adapter = createMoonrakerAdapter(
    { baseUrl: sim.url, apiKey },
    { version: '0.0.0-test', ...FAST },
  );
  adapter.subscribe((event) => events.push(event));
  adapter.start();
  const latest = () => {
    const snapshots = events.filter((e) => e.type === 'snapshot');
    const last = snapshots.at(-1);
    return last?.type === 'snapshot' ? last.snapshot : undefined;
  };
  const waitFor = async (predicate: (s: PrinterSnapshot) => boolean, what: string) => {
    for (let i = 0; i < 200; i++) {
      const snapshot = latest();
      if (snapshot !== undefined && predicate(snapshot)) return snapshot;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`Timed out waiting for ${what}; last snapshot: ${JSON.stringify(latest())}`);
  };
  return { sim, events, latest, waitFor };
}

const online = (s: PrinterSnapshot) => s.connection === 'online' && s.klippy === 'ready';

describe('Moonraker adapter', () => {
  it('connects, reports state and capabilities with its own user agent', async () => {
    const { sim, events, waitFor } = await connect();
    const snapshot = await waitFor(online, 'online');
    expect(snapshot.heaters.map((h) => h.id)).toContain('heater_bed');
    expect(
      events.some((e) => e.type === 'capabilities' && e.capabilities.has('heater_power')),
    ).toBe(true);
    expect(sim.userAgents[0]).toMatch(/^plastic-barrel\//);
  });

  it('follows status updates', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(online, 'online');
    sim.setFileMetadata('cat-wand-handle.gcode', { estimated_time: 3600 });
    sim.setStatus({
      print_stats: { state: 'printing', filename: 'cat-wand-handle.gcode', print_duration: 60 },
      virtual_sdcard: { progress: 0.1 },
    });
    const snapshot = await waitFor((s) => s.job.estimatedTotalS === 3600, 'metadata');
    expect(snapshot.job).toMatchObject({ state: 'printing', progress: 0.1 });
  });

  it('says whether the file of the job has a thumbnail, with the time of the file', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(online, 'online');
    sim.setFileMetadata('laser-mouse.gcode', {
      estimated_time: 5400,
      modified: 1794700000.5,
      thumbnails: [
        { width: 300, height: 300, size: 30000, relative_path: '.thumbs/laser-mouse-300x300.png' },
      ],
    });
    sim.setStatus({
      print_stats: { state: 'printing', filename: 'laser-mouse.gcode', print_duration: 60 },
    });
    const snapshot = await waitFor((s) => s.job.estimatedTotalS === 5400, 'metadata');
    expect(snapshot.job.thumbnail).toEqual({ modifiedS: 1794700000.5 });

    // A file the slicer left without pictures has none.
    sim.setFileMetadata('scratching-post.gcode', { estimated_time: 900, modified: 1794700100 });
    sim.setStatus({ print_stats: { filename: 'scratching-post.gcode' } });
    const plain = await waitFor((s) => s.job.estimatedTotalS === 900, 'the second file');
    expect(plain.job.thumbnail).toBeNull();
  });

  it('reports how far the printer reaches, and reads it again after Klipper restarts', async () => {
    const { sim, waitFor } = await connect();
    const snapshot = await waitFor(online, 'online');
    expect(snapshot.axisLimits).toEqual({ minX: 0, minY: 0, maxX: 220, maxY: 220 });
    sim.setKlippy('disconnected');
    await waitFor((s) => s.axisLimits === null, 'the limits gone with Klipper');
    sim.setStatus({ toolhead: { axis_maximum: [230, 230, 250, 0] } });
    sim.setKlippy('ready');
    await waitFor((s) => s.axisLimits?.maxX === 230, 'the wider limits');
  });

  it('stops retrying after a wrong API key', async () => {
    const { sim, waitFor } = await connect('dog-key');
    await waitFor((s) => s.connection === 'auth_failed', 'auth_failed');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(sim.received.filter((r) => r.method === 'server.connection.identify')).toHaveLength(1);
  });

  it('re-subscribes after Klipper restarts', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(online, 'online');
    sim.setKlippy('disconnected');
    await waitFor((s) => s.klippy === 'disconnected', 'klippy disconnected');
    sim.setKlippy('ready');
    await waitFor(online, 'ready again');
    sim.setStatus({ heater_bed: { target: 60 } });
    await waitFor((s) => s.heaters.some((h) => h.id === 'heater_bed' && h.target === 60), 'update');
    expect(sim.received.filter((r) => r.method === 'printer.objects.subscribe')).toHaveLength(2);
  });

  it('keeps the job through a Moonraker restart', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(online, 'online');
    sim.setStatus({ print_stats: { state: 'printing', filename: 'cat-wand-handle.gcode' } });
    await waitFor((s) => s.job.state === 'printing', 'printing');
    sim.dropConnections();
    const lost = await waitFor((s) => s.connection === 'unreachable', 'unreachable');
    expect(lost.job.state).toBe('printing');
    const back = await waitFor(online, 'reconnected');
    expect(back.job.state).toBe('printing');
  });

  it('tells its debug log each step of the connection, never the API key', async () => {
    sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
    const heard: Array<[string, Record<string, unknown>]> = [];
    adapter = createMoonrakerAdapter(
      { baseUrl: sim.url, apiKey: 'cat-key' },
      { version: '0.0.0-test', ...FAST, onDebug: (msg, fields) => heard.push([msg, fields]) },
    );
    const events: AdapterEvent[] = [];
    adapter.subscribe((event) => events.push(event));
    adapter.start();
    await until('online', () => events.some((e) => e.type === 'snapshot' && online(e.snapshot)));
    sim.dropConnections();
    await until(
      'a retry after the drop',
      () => heard.filter(([msg]) => msg === 'Connecting').length >= 2,
    );
    const messages = heard.map(([msg]) => msg);
    expect(messages.slice(0, 3)).toEqual(['Connecting', 'Identified', 'Klippy ready']);
    expect(messages).toContain('Socket lost');
    const lost = heard.find(([msg]) => msg === 'Socket lost');
    expect(lost?.[1]).toMatchObject({ retryInMs: expect.any(Number) });
    expect(JSON.stringify(heard)).not.toContain('cat-key');
  });

  it('reports the webcams on connect, on a change and again after a reconnect', async () => {
    const whisker = { name: 'Whisker cam', stream_url: '/webcam/?action=stream' };
    const { sim, events, waitFor } = await connect('cat-key', (sim) => sim.setWebcams([whisker]));
    const cameras = async (count: number) => {
      for (let i = 0; i < 200; i++) {
        const sent = events.flatMap((e) => (e.type === 'cameras' ? [e.cameras] : []));
        if (sent.length >= count) return sent;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`Timed out waiting for ${count} camera lists`);
    };
    await waitFor(online, 'online');
    expect((await cameras(1))[0]).toEqual([
      expect.objectContaining({
        name: 'Whisker cam',
        streamFormat: 'mjpeg',
        streamUrl: `${sim.url}/webcam/?action=stream`,
        snapshotUrl: null,
      }),
    ]);
    sim.setWebcams([whisker, { name: 'Nozzle cam', service: 'webrtc-go2rtc', stream_url: '/n' }]);
    expect((await cameras(2))[1]?.map((camera) => camera.name)).toEqual([
      'Whisker cam',
      'Nozzle cam',
    ]);
    sim.dropConnections();
    await waitFor((s) => s.connection === 'unreachable', 'unreachable');
    await waitFor(online, 'reconnected');
    expect(await cameras(3)).toHaveLength(3);
  });

  describe('bed mesh', () => {
    const MESH = [
      [0.1, 0.2, 0.3],
      [0.2, 0.3, 0.4],
      [0.3, 0.4, 0.5],
    ];
    const PROFILE = [
      [-0.1, -0.2],
      [-0.2, -0.3],
    ];

    const capabilitiesOf = (events: AdapterEvent[]): string[] => {
      const event = events.find((e) => e.type === 'capabilities');
      return event?.type === 'capabilities' ? [...event.capabilities].sort() : [];
    };
    const meshEvents = (events: AdapterEvent[]) =>
      events.flatMap((e) => (e.type === 'bed_mesh' ? [e.reading] : []));
    const subscribedObjects = (sim: MoonrakerSim): Record<string, unknown> => {
      const subscribe = sim.received.find((r) => r.method === 'printer.objects.subscribe');
      return (subscribe?.params as { objects: Record<string, unknown> } | undefined)?.objects ?? {};
    };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
    const until = async (condition: () => boolean, what: string, tries = 200) => {
      for (let i = 0; i < tries && !condition(); i++) await new Promise((r) => setTimeout(r, 10));
      if (!condition()) throw new Error(`Timed out waiting for ${what}`);
    };

    it('reports a bed mesh and a probe as capabilities', async () => {
      const { events, waitFor } = await connect();
      await waitFor(online, 'online');
      expect(capabilitiesOf(events)).toContain('bed_mesh');
      expect(capabilitiesOf(events)).toContain('bed_probe');
    });

    it('reports a bed mesh without a probe', async () => {
      const { events, waitFor } = await connect('cat-key', (s) => s.withoutProbe());
      await waitFor(online, 'online');
      expect(capabilitiesOf(events)).toContain('bed_mesh');
      expect(capabilitiesOf(events)).not.toContain('bed_probe');
    });

    it('reports neither without a bed mesh and a probe', async () => {
      const { events, waitFor } = await connect('cat-key', (s) => {
        s.withoutProbe();
        s.withoutBedMesh();
      });
      await waitFor(online, 'online');
      const capabilities = capabilitiesOf(events);
      expect(capabilities).not.toContain('bed_mesh');
      expect(capabilities).not.toContain('bed_probe');
    });

    it('subscribes to the stepper enable state and follows it', async () => {
      const { sim, waitFor } = await connect();
      const ready = await waitFor(online, 'online');
      expect(subscribedObjects(sim).stepper_enable).toEqual(['steppers']);
      expect(ready.steppersEnabled).toBe(false);
      sim.setSteppersEnabled(true);
      await waitFor((s) => s.steppersEnabled === true, 'steppers on');
    });

    it('reports no stepper state when Klipper lists no stepper_enable', async () => {
      const { sim, waitFor } = await connect('cat-key', (s) => s.withoutStepperEnable());
      const ready = await waitFor(online, 'online');
      expect('stepper_enable' in subscribedObjects(sim)).toBe(false);
      expect(ready.steppersEnabled).toBeNull();
    });

    it('the adapter reports excluded objects in the job', async () => {
      const { sim, waitFor } = await connect();
      const ready = await waitFor(online, 'online');
      expect(subscribedObjects(sim).exclude_object).toEqual(['excluded_objects']);
      expect(ready.job.excludedObjects).toEqual([]);
      sim.files.put(
        'wand.gcode',
        new TextEncoder().encode('EXCLUDE_OBJECT_DEFINE NAME=handle_1 CENTER=1,1\n'),
      );
      sim.startPrint('wand.gcode');
      await waitFor((s) => s.job.state === 'printing', 'printing');
      sim.excludeObject('handle_1');
      const job = await waitFor((s) => s.job.excludedObjects?.length === 1, 'the exclusion');
      expect(job.job.excludedObjects).toEqual(['HANDLE_1']);
    });

    it('reports no excluded objects when Klipper lists no exclude_object', async () => {
      const { sim, waitFor } = await connect('cat-key', (s) => s.withoutExcludeObject());
      const ready = await waitFor(online, 'online');
      expect('exclude_object' in subscribedObjects(sim)).toBe(false);
      expect(ready.job.excludedObjects).toBeNull();
    });

    it('subscribes to the probed matrix only', async () => {
      const { sim, waitFor } = await connect();
      await waitFor(online, 'online');
      const objects = subscribedObjects(sim);
      expect(objects.bed_mesh).toEqual(['probed_matrix']);
    });

    it('does not subscribe to a bed mesh the printer does not have', async () => {
      const { sim, waitFor } = await connect('cat-key', (s) => s.withoutBedMesh());
      await waitFor(online, 'online');
      const objects = subscribedObjects(sim);
      expect('bed_mesh' in objects).toBe(false);
    });

    it('sends no event for the matrix it finds, also after a reconnect', async () => {
      const { sim, events, waitFor } = await connect();
      await waitFor(online, 'online');
      await settle();
      sim.dropConnections();
      await waitFor((s) => s.connection === 'unreachable', 'unreachable');
      await waitFor(online, 'reconnected');
      sim.setKlippy('disconnected');
      await waitFor((s) => s.klippy === 'disconnected', 'klippy disconnected');
      sim.setKlippy('ready');
      await waitFor(online, 'ready again');
      await settle();
      expect(sim.received.filter((r) => r.method === 'printer.objects.subscribe').length).toBe(3);
      expect(meshEvents(events)).toEqual([]);
    });

    it('sends one event for a mesh a print start probes, with the area and the profiles', async () => {
      const { sim, events, waitFor } = await connect('cat-key', (s) => {
        s.setSavedProfile('plastic_barrel', PROFILE);
      });
      await waitFor(online, 'online');
      sim.probeOnPrintStart(MESH);
      sim.setStatus({ print_stats: { state: 'printing', filename: 'cat-wand-handle.gcode' } });
      await until(() => meshEvents(events).length > 0, 'a bed mesh event');
      await settle();
      const [reading, ...more] = meshEvents(events);
      expect(more).toEqual([]);
      expect(reading?.matrix).toEqual(MESH);
      expect(reading?.min).toEqual([20, 20]);
      expect(reading?.max).toEqual([220, 220]);
      expect(reading?.profileName).toBe('default');
      expect(Object.keys(reading?.savedProfiles ?? {}).sort()).toEqual([
        'default',
        'plastic_barrel',
      ]);
      expect(reading?.savedProfiles.plastic_barrel).toEqual(PROFILE);
      const queries = sim.received.filter((r) => r.method === 'printer.objects.query');
      const last = queries.at(-1)?.params as { objects: Record<string, unknown> };
      expect(last.objects).toEqual({
        bed_mesh: ['mesh_min', 'mesh_max', 'profile_name', 'profiles'],
      });
    });

    it('judges a print-start mesh against the profiles saved before it, as on Klipper', async () => {
      const A = [
        [0.05, 0.06],
        [0.06, 0.07],
      ];
      const { sim, events, waitFor } = await connect('cat-key', (s) => {
        s.setSavedProfile('default', A);
      });
      await waitFor(online, 'online');
      // Klipper saves the new mesh into `default` at once, so the profiles read afterwards hold it.
      sim.probeOnPrintStart(MESH);
      sim.setStatus({ print_stats: { state: 'printing', filename: 'cat-wand-handle.gcode' } });
      await until(() => meshEvents(events).length === 1, 'the probe event');
      const [probed] = meshEvents(events);
      expect(probed?.matrix).toEqual(MESH);
      expect(probed?.savedProfiles.default).toEqual(A);
      expect(
        probed && classifyMeshUpdate(probed, { previousQuick: null, ownRunActive: false }),
      ).toEqual({ record: true });
      // `bedMesh()` still answers with the profiles as they are now.
      expect((await adapter?.bedMesh())?.savedProfiles.default).toEqual(MESH);

      // Loading `default` again reports the mesh that was saved: no new quick mesh.
      sim.clearBedMesh();
      sim.loadProfile('default');
      await until(() => meshEvents(events).length === 3, 'the load events');
      const loaded = meshEvents(events)[2];
      expect(loaded?.matrix).toEqual(MESH);
      expect(loaded?.savedProfiles.default).toEqual(MESH);
      expect(
        loaded && classifyMeshUpdate(loaded, { previousQuick: null, ownRunActive: false }),
      ).toEqual({ record: false, reason: 'saved_profile' });
      expect(
        loaded && classifyMeshUpdate(loaded, { previousQuick: MESH, ownRunActive: false }),
      ).toEqual({ record: false, reason: 'same_as_previous' });
    });

    it('judges a mesh probed right after connecting against the profiles before it', async () => {
      const A = [
        [0.05, 0.06],
        [0.06, 0.07],
      ];
      const { events } = await connect('cat-key', (s) => {
        s.setSavedProfile('default', A);
        s.probeOnPrintStart(MESH);
        s.queueStatusAfterSubscribe({
          print_stats: { state: 'printing', filename: 'cat-wand-handle.gcode' },
        });
      });
      await until(() => meshEvents(events).length === 1, 'the probe event');
      expect(meshEvents(events)[0]?.matrix).toEqual(MESH);
      expect(meshEvents(events)[0]?.savedProfiles.default).toEqual(A);
    });

    it('reads the saved profiles again after a reconnect', async () => {
      const A = [
        [0.05, 0.06],
        [0.06, 0.07],
      ];
      const { sim, events, waitFor } = await connect('cat-key', (s) => {
        s.setSavedProfile('default', A);
      });
      await waitFor(online, 'online');
      sim.dropConnections();
      await waitFor((s) => s.connection === 'unreachable', 'unreachable');
      await waitFor(online, 'reconnected');
      await settle();
      sim.probeOnPrintStart(MESH);
      sim.setStatus({ print_stats: { state: 'printing', filename: 'cat-wand-handle.gcode' } });
      await until(() => meshEvents(events).length === 1, 'the probe event');
      expect(meshEvents(events)[0]?.savedProfiles.default).toEqual(A);
    });

    it('sends an event when a profile is loaded, and one when the mesh is cleared', async () => {
      const { sim, events, waitFor } = await connect('cat-key', (s) => {
        s.setSavedProfile('plastic_barrel', PROFILE);
      });
      await waitFor(online, 'online');
      sim.loadProfile('plastic_barrel');
      await until(() => meshEvents(events).length === 1, 'the profile event');
      expect(meshEvents(events)[0]).toMatchObject({
        matrix: PROFILE,
        profileName: 'plastic_barrel',
      });
      sim.clearBedMesh();
      await until(() => meshEvents(events).length === 2, 'the clear event');
      expect(meshEvents(events)[1]).toMatchObject({ matrix: [], profileName: null });
    });

    it('still sends the mesh when the extra fields cannot be read', async () => {
      const { sim, events, waitFor } = await connect();
      await waitFor(online, 'online');
      sim.ignore('printer.objects.query');
      sim.loadProfile('default');
      sim.probeOnPrintStart(MESH);
      sim.setStatus({ print_stats: { state: 'printing', filename: 'cat-wand-handle.gcode' } });
      // The details query waits out the request timeout before the mesh goes out without them.
      await until(() => meshEvents(events).length > 0, 'a bed mesh event', 400);
      expect(meshEvents(events)[0]).toEqual({
        matrix: MESH,
        min: null,
        max: null,
        profileName: null,
        // Read when the connection started, before the queries stopped being answered.
        savedProfiles: expect.objectContaining({ default: expect.any(Array) }),
      });
    }, 8000);

    it('reads the current mesh and the saved profiles on demand', async () => {
      const { sim, waitFor } = await connect('cat-key', (s) => {
        s.setSavedProfile('plastic_barrel', PROFILE);
      });
      await waitFor(online, 'online');
      const reading = await adapter?.bedMesh();
      expect(reading).toMatchObject({
        min: [20, 20],
        max: [220, 220],
        profileName: 'default',
      });
      expect(reading?.matrix.length).toBe(5);
      expect(reading?.savedProfiles.plastic_barrel).toEqual(PROFILE);
      sim.loadProfile('plastic_barrel');
      expect(await adapter?.bedMesh()).toMatchObject({
        matrix: PROFILE,
        profileName: 'plastic_barrel',
      });
    });

    it('answers null when the printer has no bed mesh', async () => {
      const { waitFor } = await connect('cat-key', (s) => s.withoutBedMesh());
      await waitFor(online, 'online');
      expect(await adapter?.bedMesh()).toBeNull();
    });
  });

  it('forwards console lines', async () => {
    const { sim, events, waitFor } = await connect();
    await waitFor(online, 'online');
    sim.emitConsole('// purr');
    for (let i = 0; i < 100 && !events.some((e) => e.type === 'console'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(events).toContainEqual({ type: 'console', line: '// purr' });
  });

  it('only ever sends read-only methods', async () => {
    const { sim, events, waitFor } = await connect();
    await waitFor(online, 'online');
    sim.setKlippy('shutdown', 'Purr');
    await waitFor((s) => s.klippy === 'shutdown', 'shutdown');
    sim.setKlippy('disconnected');
    sim.setKlippy('ready');
    await waitFor(online, 'ready again');
    for (let i = 0; i < 100; i++) {
      if (events.filter((e) => e.type === 'temperature_history').length >= 2) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const sent = new Set(sim.received.map((r) => r.method));
    for (const method of sent) expect(READ_ONLY_METHODS).toContain(method);
    for (const method of [
      'server.temperature_store',
      'machine.proc_stats',
      'printer.info',
      'machine.system_info',
      'server.files.get_directory',
    ]) {
      expect(sent).toContain(method);
    }
    // Files are read over HTTP only when someone asks for one.
    expect(sim.httpRequests).toEqual([]);
  });

  it('passes raw incoming messages to an optional tap', async () => {
    sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
    const raw: string[] = [];
    adapter = createMoonrakerAdapter(
      { baseUrl: sim.url, apiKey: 'cat-key' },
      { version: '0.0.0-test', ...FAST, onRawMessage: (text) => raw.push(text) },
    );
    adapter.start();
    for (let i = 0; i < 200 && !raw.some((t) => t.includes('"status"')); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(raw.some((t) => t.includes('connection_id'))).toBe(true);
  });

  it('gives up a handshake that never completes and reports unreachable', async () => {
    const sockets: Socket[] = [];
    const silent: Server = createServer((socket) => sockets.push(socket));
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const { port } = silent.address() as { port: number };
    const events: AdapterEvent[] = [];
    adapter = createMoonrakerAdapter(
      { baseUrl: `http://127.0.0.1:${port}`, apiKey: null },
      { version: '0.0.0-test', ...FAST, requestTimeoutMs: 100 },
    );
    adapter.subscribe((event) => events.push(event));
    adapter.start();
    for (let i = 0; i < 100 && !events.some((e) => e.type === 'snapshot'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await adapter.stop();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => silent.close(() => resolve()));
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'snapshot',
        snapshot: expect.objectContaining({ connection: 'unreachable' }),
      }),
    );
  });

  it('reports auth_failed when Moonraker rejects calls after identify', async () => {
    sim = await MoonrakerSim.start({ apiKey: 'cat-key', lenientIdentify: true });
    const events: AdapterEvent[] = [];
    adapter = createMoonrakerAdapter(
      { baseUrl: sim.url, apiKey: 'dog-key' },
      { version: 't', ...FAST },
    );
    adapter.subscribe((event) => events.push(event));
    adapter.start();
    const failed = () =>
      events.some((e) => e.type === 'snapshot' && e.snapshot.connection === 'auth_failed');
    for (let i = 0; i < 100 && !failed(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(failed()).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    expect(sim.received.filter((r) => r.method === 'server.connection.identify')).toHaveLength(1);
  });

  it('reconnects when a request never gets an answer', async () => {
    sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
    sim.ignore('server.info');
    const events: AdapterEvent[] = [];
    adapter = createMoonrakerAdapter(
      { baseUrl: sim.url, apiKey: 'cat-key' },
      { version: 't', ...FAST, requestTimeoutMs: 50 },
    );
    adapter.subscribe((event) => events.push(event));
    adapter.start();
    const identifies = () =>
      sim?.received.filter((r) => r.method === 'server.connection.identify').length ?? 0;
    for (let i = 0; i < 100 && identifies() < 2; i++) await new Promise((r) => setTimeout(r, 10));
    expect(identifies()).toBeGreaterThanOrEqual(2);
    sim.unignore('server.info');
    const ready = () =>
      events.some(
        (e) =>
          e.type === 'snapshot' &&
          e.snapshot.connection === 'online' &&
          e.snapshot.klippy === 'ready',
      );
    for (let i = 0; i < 200 && !ready(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(ready()).toBe(true);
  });

  it('notices a dead link through the liveness check', async () => {
    const { sim, waitFor } = await connect('cat-key');
    await waitFor(online, 'online');
    await adapter?.stop();
    const events: AdapterEvent[] = [];
    adapter = createMoonrakerAdapter(
      { baseUrl: sim.url, apiKey: 'cat-key' },
      { version: 't', ...FAST, livenessMs: 30, requestTimeoutMs: 60 },
    );
    adapter.subscribe((event) => events.push(event));
    adapter.start();
    const last = () => events.filter((e) => e.type === 'snapshot').at(-1);
    for (let i = 0; i < 100; i++) {
      const event = last();
      if (event?.type === 'snapshot' && event.snapshot.klippy === 'ready') break;
      await new Promise((r) => setTimeout(r, 10));
    }
    sim.freeze();
    const unreachable = () =>
      events.some((e) => e.type === 'snapshot' && e.snapshot.connection === 'unreachable');
    for (let i = 0; i < 100 && !unreachable(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(unreachable()).toBe(true);
  });

  it('keeps delivering events when a listener throws', async () => {
    sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
    const events: AdapterEvent[] = [];
    adapter = createMoonrakerAdapter(
      { baseUrl: sim.url, apiKey: 'cat-key' },
      { version: 't', ...FAST },
    );
    adapter.subscribe(() => {
      throw new Error('broken listener');
    });
    adapter.subscribe((event) => events.push(event));
    adapter.start();
    for (let i = 0; i < 100 && !events.some((e) => e.type === 'capabilities'); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(events.some((e) => e.type === 'capabilities')).toBe(true);
  });

  it('keeps a status change that arrives before the subscribe reply', async () => {
    const { waitFor } = await connect('cat-key', (s) =>
      s.queueStatusOnSubscribe({ print_stats: { state: 'complete' } }),
    );
    await waitFor(online, 'online');
    const snapshot = await waitFor((s) => s.job.state === 'complete', 'complete kept');
    expect(snapshot.job.state).toBe('complete');
  });

  it('reports temperature sensors and what they measure', async () => {
    const { waitFor } = await connect('cat-key', (s) =>
      s.setStatus({
        'temperature_sensor mcu_temp': { temperature: 41.5 },
        configfile: {
          settings: {
            heater_bed: { max_power: 1 },
            extruder: { max_power: 1 },
            'temperature_sensor mcu_temp': { sensor_type: 'temperature_mcu' },
          },
        },
      }),
    );
    const snapshot = await waitFor((s) => online(s) && s.sensors.length > 0, 'sensors');
    expect(snapshot.sensors).toEqual([
      { id: 'temperature_sensor mcu_temp', kind: 'mcu', temperature: 41.5 },
    ]);
  });

  it('reports the filament sensor and follows a runout', async () => {
    const { sim, waitFor } = await connect();
    const loaded = await waitFor((s) => online(s) && s.filamentSensors.length > 0, 'sensor');
    expect(loaded.filamentSensors).toEqual([
      { name: 'runout', kind: 'switch', enabled: true, filamentDetected: true },
    ]);
    sim.setFilament(false);
    await waitFor((s) => s.filamentSensors[0]?.filamentDetected === false, 'runout');
    sim.setFilamentSensorEnabled(false);
    await waitFor((s) => s.filamentSensors[0]?.enabled === false, 'sensor off');
  });

  /** A print of Murka's wand handle that runs out, on a printer whose PAUSE macro turns the sensor off. */
  async function runOutBehindPauseMacro() {
    const harness = await connect('cat-key', (s) => s.setPauseMacroDisablesSensor(true));
    const { sim, waitFor } = harness;
    await waitFor((s) => online(s) && s.filamentSensors.length > 0, 'sensor');
    sim.setStatus({ print_stats: { state: 'printing', filename: 'murka-wand-handle.gcode' } });
    await waitFor((s) => s.job.state === 'printing', 'printing');
    sim.setFilament(false);
    const off = await waitFor((s) => s.filamentSensors[0]?.enabled === false, 'sensor off');
    return { ...harness, off };
  }

  it('reports a runout pause after the PAUSE macro turns the sensor off', async () => {
    const { off } = await runOutBehindPauseMacro();
    expect(off.job.state).toBe('paused');
    expect(off.job.pauseCause).toBe('runout');
  });

  it('does not call a pause with the sensor turned off a runout', async () => {
    const { sim, waitFor } = await connect();
    await waitFor((s) => online(s) && s.filamentSensors.length > 0, 'sensor');
    sim.setStatus({ print_stats: { state: 'printing', filename: 'murka-wand-handle.gcode' } });
    sim.setFilamentSensorEnabled(false);
    sim.setStatus({ print_stats: { state: 'paused' } });
    const paused = await waitFor(
      (s) => s.job.state === 'paused' && s.filamentSensors[0]?.enabled === false,
      'paused',
    );
    expect(paused.job.pauseCause).toBeNull();
    sim.setFilament(false);
    const empty = await waitFor((s) => s.filamentSensors[0]?.filamentDetected === false, 'empty');
    expect(empty.job.pauseCause).toBeNull();
  });

  it('keeps the runout until the print resumes', async () => {
    const { sim, waitFor } = await runOutBehindPauseMacro();
    sim.setFilament(true);
    const loaded = await waitFor((s) => s.filamentSensors[0]?.filamentDetected === true, 'loaded');
    expect(loaded.job.state).toBe('paused');
    expect(loaded.job.pauseCause).toBe('runout');
    sim.setStatus({ print_stats: { state: 'printing' } });
    const resumed = await waitFor((s) => s.job.state === 'printing', 'resumed');
    expect(resumed.job.pauseCause).toBeNull();
  });

  it('still finds a runout that happened while the connection was down', async () => {
    const { sim, waitFor } = await connect('cat-key', (s) => s.setPauseMacroDisablesSensor(true));
    await waitFor((s) => online(s) && s.filamentSensors.length > 0, 'sensor');
    sim.setStatus({ print_stats: { state: 'printing', filename: 'murka-wand-handle.gcode' } });
    await waitFor((s) => s.job.state === 'printing', 'printing');
    sim.dropConnections();
    sim.setFilament(false);
    await waitFor((s) => s.connection === 'unreachable', 'unreachable');
    const back = await waitFor((s) => online(s) && s.job.state === 'paused', 'reconnected');
    expect(back.filamentSensors[0]?.enabled).toBe(false);
    expect(back.job.pauseCause).toBe('runout');
  });

  it('drops a runout that a resume ended while the connection was down', async () => {
    const { sim, waitFor } = await runOutBehindPauseMacro();
    sim.dropConnections();
    // While the manager is away a person loads a spool, resumes, and later pauses by hand.
    sim.setFilament(true);
    sim.setFilamentSensorEnabled(true);
    sim.setStatus({ print_stats: { state: 'printing', print_duration: 900 } });
    sim.setStatus({ print_stats: { state: 'paused' } });
    sim.setFilamentSensorEnabled(false);
    await waitFor((s) => s.connection === 'unreachable', 'unreachable');
    const back = await waitFor(
      (s) => online(s) && s.job.printDurationS === 900,
      'reconnected after the resume',
    );
    expect(back.job.state).toBe('paused');
    expect(back.job.pauseCause).toBeNull();
  });

  it('does not call a pause in a reprint of the same file a runout after a reconnect', async () => {
    const { sim, waitFor } = await connect();
    await waitFor((s) => online(s) && s.filamentSensors.length > 0, 'sensor');
    const file = 'barsik-laser-mouse.gcode';
    sim.setStatus({ print_stats: { state: 'printing', filename: file, print_duration: 3000 } });
    await waitFor((s) => s.job.printDurationS === 3000, 'printing');
    sim.dropConnections();
    // While the manager is away the print ends and starts again; a person turns a faulty sensor
    // off, it reads no filament, and the person pauses the new print.
    sim.setStatus({ print_stats: { state: 'complete' } });
    sim.setStatus({ print_stats: { state: 'printing', print_duration: 0 } });
    sim.setFilamentSensorEnabled(false);
    sim.setFilament(false);
    sim.setStatus({ print_stats: { state: 'paused', print_duration: 60 } });
    await waitFor((s) => s.connection === 'unreachable', 'unreachable');
    const back = await waitFor((s) => online(s) && s.job.state === 'paused', 'reconnected');
    expect(back.job.pauseCause).toBeNull();
  });

  it('sends the temperatures the printer kept after it connects', async () => {
    const { sim, events, waitFor } = await connect('cat-key', (s) =>
      s.setTemperatureStore({
        heater_bed: { temperatures: [20, 21, 22], targets: [60, 60, 60], powers: [1, 1, 1] },
      }),
    );
    await waitFor(online, 'online');
    for (let i = 0; i < 100 && !events.some((e) => e.type === 'temperature_history'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(sim.received.filter((r) => r.method === 'server.temperature_store')).toEqual([
      { method: 'server.temperature_store', params: { include_monitors: false } },
    ]);
    expect(events.find((e) => e.type === 'temperature_history')).toEqual({
      type: 'temperature_history',
      intervalS: 1,
      series: [
        {
          id: 'heater_bed',
          kind: 'bed',
          temperatures: [20, 21, 22],
          targets: [60, 60, 60],
          powers: [1, 1, 1],
        },
      ],
    });
  });

  it('stays connected when the printer has no temperature store', async () => {
    const { sim, events, waitFor } = await connect('cat-key', (s) => s.setTemperatureStore(null));
    await waitFor(online, 'online');
    for (let i = 0; i < 100; i++) {
      if (sim.received.some((r) => r.method === 'server.temperature_store')) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sim.received.some((r) => r.method === 'server.temperature_store')).toBe(true);
    expect(events.some((e) => e.type === 'temperature_history')).toBe(false);
    expect(sim.received.filter((r) => r.method === 'server.connection.identify')).toHaveLength(1);
  });

  it('reports the host from proc_stats and follows its notifications', async () => {
    const { sim, waitFor } = await connect();
    const first = await waitFor((s) => online(s) && s.health.host !== null, 'host');
    expect(sim.received.some((r) => r.method === 'machine.proc_stats')).toBe(true);
    expect(first.health.host).toEqual({
      cpuTemperature: 45.2,
      throttled: [],
      throttledSinceBoot: [],
      bootedAtS: 1_793_070_000,
    });
    sim.setHost({ cpuTemp: 82.04 });
    await waitFor((s) => s.health.host?.cpuTemperature === 82, 'hot host');
    sim.setHost({ throttledBits: 0x50005 });
    const throttled = await waitFor((s) => s.health.host?.throttled.length === 2, 'throttled');
    expect(throttled.health.host).toEqual({
      cpuTemperature: 82,
      throttled: ['under_voltage', 'throttled'],
      throttledSinceBoot: ['under_voltage', 'throttled'],
      bootedAtS: 1_793_070_000,
    });
  });

  it('reports stepper driver faults and Moonraker warnings', async () => {
    const { sim, waitFor } = await connect('cat-key', (s) =>
      s.setWarnings(['Unparsed config option "purr" in section [server]']),
    );
    const first = await waitFor(online, 'online');
    expect(first.health.softwareWarnings).toEqual([
      'Unparsed config option "purr" in section [server]',
    ]);
    expect(first.health.drivers).toEqual([{ id: 'stepper_x', temperature: null, faults: [] }]);
    sim.setDriverStatus('stepper_x', { otpw: 1, cs_actual: 16 });
    const hot = await waitFor((s) => s.health.drivers[0]?.faults.length === 1, 'driver fault');
    expect(hot.health.drivers[0]?.faults).toEqual(['overheating']);
  });

  it('reports a Klipper shutdown with its reason', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(online, 'online');
    sim.setKlippy('shutdown', "MCU 'mcu' shutdown: Timer too close");
    const down = await waitFor((s) => s.klippy === 'shutdown', 'shutdown');
    expect(down.stateMessage).toBe("MCU 'mcu' shutdown: Timer too close");
    for (let i = 0; i < 100 && !sim.received.some((r) => r.method === 'printer.info'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(sim.received.some((r) => r.method === 'printer.info')).toBe(true);
  });

  it('gives the reason with every shutdown snapshot, even before printer.info answers', async () => {
    const { sim, events, waitFor } = await connect();
    await waitFor(online, 'online');
    // The webhooks status update arrives while the adapter still waits for printer.info.
    sim.setKlippy('shutdown', 'Heater extruder not heating at expected rate');
    await waitFor((s) => s.klippy === 'shutdown', 'shutdown');
    await new Promise((resolve) => setTimeout(resolve, 50));
    const down = events.flatMap((e) =>
      e.type === 'snapshot' && e.snapshot.klippy === 'shutdown' ? [e.snapshot.stateMessage] : [],
    );
    expect(down.length).toBeGreaterThan(0);
    for (const message of down)
      expect(message).toBe('Heater extruder not heating at expected rate');
  });

  it('falls back to printer.info for the reason when no status update brings it', async () => {
    const { sim, waitFor } = await connect('cat-key', (s) =>
      s.setKlippy('error', 'mcu: Unable to connect'),
    );
    const down = await waitFor((s) => s.klippy === 'error', 'error');
    expect(down.stateMessage).toBe('mcu: Unable to connect');
    expect(sim.received.some((r) => r.method === 'printer.info')).toBe(true);
  });
});

describe('Moonraker adapter host health', () => {
  it('reads the host while Klipper is down, as after a brown-out reboot', async () => {
    const { sim, waitFor } = await connect('cat-key', (s) => {
      s.setKlippy('shutdown', 'Lost communication with MCU');
      s.setHost({ throttledBits: 0x50000, bootedAtS: 1_793_080_000 });
    });
    const down = await waitFor(
      (s) => s.connection === 'online' && s.klippy === 'shutdown' && s.health.host !== null,
      'host while shut down',
    );
    expect(down.health.host?.throttledSinceBoot).toEqual(['under_voltage', 'throttled']);
    expect(down.health.host?.bootedAtS).toBe(1_793_080_000);
    expect(sim.received.some((r) => r.method === 'machine.proc_stats')).toBe(true);
  });

  it('keeps a host notification newer than a slow proc_stats answer', async () => {
    const { sim, events, waitFor } = await connect('cat-key', (s) =>
      s.delay('machine.proc_stats', 150),
    );
    await waitFor((s) => online(s) && s.health.host !== null, 'online with host');
    // The proc_stats call made when Klipper became ready is still on its way.
    sim.setHost({ cpuTemp: 82 });
    await waitFor((s) => s.health.host?.cpuTemperature === 82, 'hot host');
    await new Promise((resolve) => setTimeout(resolve, 300));
    const last = events.filter((e) => e.type === 'snapshot').at(-1);
    expect(last?.type === 'snapshot' && last.snapshot.health.host?.cpuTemperature).toBe(82);
  });

  it('does not carry the host over a reconnect', async () => {
    const { sim, events, waitFor } = await connect('cat-key', (s) =>
      s.setHost({ throttledBits: 0x50005 }),
    );
    await waitFor((s) => online(s) && s.health.host?.throttled.length === 2, 'throttled');
    sim.dropConnections();
    const lost = await waitFor((s) => s.connection === 'unreachable', 'unreachable');
    expect(lost.health.host).toBeNull();
    const lostAt = events.length;
    // While the manager is away the host reboots with a healthy supply.
    sim.setHost({ throttledBits: 0 });
    await waitFor(online, 'reconnected');
    const after = events
      .slice(lostAt)
      .flatMap((e) => (e.type === 'snapshot' && e.snapshot.connection === 'online' ? [e] : []));
    expect(after.length).toBeGreaterThan(0);
    for (const event of after) {
      expect(event.snapshot.health.host?.throttledSinceBoot ?? []).toEqual([]);
    }
  });
});

async function until(what: string, condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function problemOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'none';
  } catch (error) {
    return error instanceof PrinterFileError ? error.problem : String(error);
  }
}

describe('Moonraker adapter host details and config files', () => {
  it('reports the host in detail and follows its live stats', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(online, 'online');
    await until(
      'host details',
      () => adapter?.hostInfo().disk !== null && adapter?.hostInfo().hostname !== null,
    );
    expect(adapter?.hostInfo()).toEqual({
      hostname: 'mittens',
      distribution: 'Debian GNU/Linux 12 (bookworm)',
      versions: { klipper: 'v0.12.0-sim', moonraker: 'v0.9.3-sim' },
      cpu: {
        model: 'Cat board 4 Rev 1.0',
        cores: 4,
        usagePercent: 12.5,
        coreUsagePercent: [12.5, 12.5, 12.5, 12.5],
        temperature: 45.2,
      },
      memory: { totalKb: 3_884_836, usedKb: 884_836, availableKb: 3_000_000 },
      disk: { totalBytes: 31_000_000_000, usedBytes: 6_200_000_000, freeBytes: 24_800_000_000 },
      network: [
        {
          name: 'wlan0',
          addresses: ['192.0.2.31', '2001:db8::31'],
          rxBytes: 123_456,
          txBytes: 654_321,
          bytesPerSecond: 2048.5,
        },
      ],
      uptimeS: 3600,
    });
    sim.setHost({ cpuUsage: 61 });
    await until('new CPU usage', () => adapter?.hostInfo().cpu.usagePercent === 61);
  });

  it('lists the config files and reads one only when asked', async () => {
    const { sim, waitFor } = await connect('cat-key', (s) =>
      s.setConfigFiles({ 'printer.cfg': '[printer]\nkinematics: corexy\n', 'macros/purr.cfg': '' }),
    );
    await waitFor(online, 'online');
    expect(await adapter?.configFiles()).toEqual([
      { path: 'macros/purr.cfg', sizeBytes: 0, modifiedAt: new Date(1_793_000_000_000) },
      { path: 'printer.cfg', sizeBytes: 29, modifiedAt: new Date(1_793_000_000_000) },
    ]);
    expect(await adapter?.readConfigFile('printer.cfg', 1024)).toBe(
      '[printer]\nkinematics: corexy\n',
    );
    expect(sim.httpRequests).toEqual(['GET /server/files/config/printer.cfg']);
    expect(sim.received.filter((r) => r.method === 'server.files.list')).toHaveLength(2);
  });

  it('tells its trail: the newest job, the Klipper count and the config files it reads', async () => {
    const { sim, waitFor } = await connect('cat-key', (s) =>
      s.setConfigFiles({ 'printer.cfg': '[printer]\n', 'moonraker.conf': '' }),
    );
    await waitFor(online, 'online');
    const first = await adapter?.trail?.();
    expect(first).toMatchObject({ lastJobId: '', klipperSent: null });
    expect(first?.config).toMatch(/^[0-9a-f]{16}$/);
    // The farm's own file and files Klipper does not read leave it as it was.
    sim.setConfigFiles({
      'printer.cfg': '[printer]\n',
      'moonraker.conf': '[server]\n',
      'plastic-barrel.cfg': '',
    });
    expect((await adapter?.trail?.())?.config).toBe(first?.config);
    sim.setConfigFiles({ 'printer.cfg': '[printer]\n', 'macros/purr.cfg': '' });
    expect((await adapter?.trail?.())?.config).not.toBe(first?.config);
  });

  it('reads no file it does not list, nor one larger than asked', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(online, 'online');
    const read = (path: string, max: number) =>
      problemOf(adapter?.readConfigFile(path, max) ?? Promise.resolve());
    expect(await read('dog.cfg', 1024)).toBe('not_found');
    expect(await read('../moonraker.conf', 1024)).toBe('not_found');
    expect(await read('printer.cfg', 5)).toBe('too_large');
    expect(sim.httpRequests).toEqual([]);
    expect(READ_ONLY_HTTP_PATHS).toEqual([
      '/server/files/config/',
      '/server/files/gcodes/',
      '/server/files/logs/klippy.log',
    ]);
  });

  it('says a file is unavailable when its body stops arriving after the headers', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(online, 'online');
    sim.setConfigFileStalling('printer.cfg', true);
    const read = adapter?.readConfigFile('printer.cfg', 1024) ?? Promise.resolve();
    await expect(read).rejects.toBeInstanceOf(PrinterFileError);
    expect(await problemOf(read)).toBe('unavailable');
  });

  it('says a file is too large when it grew past the limit after the listing', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(online, 'online');
    sim.setConfigFileGrown('printer.cfg', 'x'.repeat(2048));
    expect(await problemOf(adapter?.readConfigFile('printer.cfg', 1024) ?? Promise.resolve())).toBe(
      'too_large',
    );
  });

  describe('the end of the log', () => {
    const LOG = 'the first line\nthe second line\nmew\n';
    const logEnd = (max: number, signal = new AbortController().signal) =>
      adapter?.logEnd?.(max, signal) ?? Promise.reject(new Error('no log'));

    it('asks for the last bytes and drops the line they cut', async () => {
      const { sim, waitFor } = await connect('cat-key', (s) => s.setLog(LOG));
      await waitFor(online, 'online');
      expect(await logEnd(15)).toBe('mew\n');
      expect(sim.httpRequests).toEqual(['GET /server/files/logs/klippy.log']);
      expect(sim.logRanges).toEqual(['bytes=-15']);
    });

    it('takes a log that is shorter whole', async () => {
      const { waitFor } = await connect('cat-key', (s) => s.setLog(LOG));
      await waitFor(online, 'online');
      expect(await logEnd(1024)).toBe(LOG);
    });

    it('takes the whole log of a printer that knows no ranges, unless it is too long', async () => {
      const { waitFor } = await connect('cat-key', (s) => s.setLog(LOG, { ranges: false }));
      await waitFor(online, 'online');
      expect(await logEnd(1024)).toBe(LOG);
      expect(await problemOf(logEnd(15))).toBe('too_large');
    });

    it('says when there is no log and when nobody waits any more', async () => {
      const { waitFor } = await connect();
      await waitFor(online, 'online');
      expect(await problemOf(logEnd(15))).toBe('not_found');
      expect(await problemOf(logEnd(15, AbortSignal.abort()))).toBe('unavailable');
    });
  });

  it('says the files are unavailable while the printer cannot be asked', async () => {
    const { waitFor } = await connect();
    await waitFor(online, 'online');
    await adapter?.stop();
    expect(await problemOf(adapter?.configFiles() ?? Promise.resolve())).toBe('unavailable');
  });

  describe('Spoolman', () => {
    const SPOOLMAN: SimSpoolman = {
      spools: [
        { id: 7, material: 'PLA', colourHex: 'FF8800', remainingG: 640, initialG: 1000 },
        { id: 8, material: 'PLA', colourHex: 'FF8800', remainingG: 910, initialG: 1000 },
      ],
      activeId: 7,
    };

    const spoolEvents = (events: AdapterEvent[]) =>
      events.flatMap((e) => (e.type === 'spool' ? [e.spool] : []));

    async function until(condition: () => boolean, what: string): Promise<void> {
      for (let i = 0; i < 200; i++) {
        if (condition()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`Timed out waiting for ${what}`);
    }

    it('the active spool arrives with material, colour, remaining and initial weight', async () => {
      const { sim, events, waitFor } = await connect('cat-key', undefined, SPOOLMAN);
      await waitFor(online, 'online');
      await until(() => spoolEvents(events).length > 0, 'a spool');
      expect(spoolEvents(events)).toEqual([
        {
          id: '7',
          filamentId: '1',
          material: 'PLA',
          colour: 'FF8800',
          remainingG: 640,
          initialG: 1000,
          filamentName: null,
          vendor: null,
          multiColourHexes: null,
          multiColourKind: null,
          comment: null,
        },
      ]);
      expect(sim.received.map((r) => r.method)).toContain('server.spoolman.get_spool_id');
      expect(sim.received.filter((r) => r.method === 'server.spoolman.proxy')).toEqual([
        {
          method: 'server.spoolman.proxy',
          params: { use_v2_response: true, request_method: 'GET', path: '/v1/spool/7' },
        },
      ]);
    });

    it('follows the active spool when it is set elsewhere', async () => {
      const { sim, events, waitFor } = await connect('cat-key', undefined, SPOOLMAN);
      await waitFor(online, 'online');
      await until(() => spoolEvents(events).length === 1, 'the first spool');
      sim.setActiveSpool(8);
      await until(() => spoolEvents(events).length === 2, 'the second spool');
      expect(spoolEvents(events)[1]).toMatchObject({ id: '8', remainingG: 910 });
    });

    it('0 g with filament present is unknown remaining', async () => {
      const { events, waitFor } = await connect(
        'cat-key',
        (s) => s.setSpoolRemaining(7, 0),
        SPOOLMAN,
      );
      await waitFor((s) => online(s) && s.filamentSensors.length > 0, 'sensor');
      await until(() => spoolEvents(events).length > 0, 'a spool');
      expect(spoolEvents(events)[0]).toMatchObject({ id: '7', remainingG: null, initialG: 1000 });
    });

    it('0 g with the sensor seeing nothing is 0 g', async () => {
      const { events, waitFor } = await connect(
        'cat-key',
        (s) => {
          s.setSpoolRemaining(7, 0);
          s.setFilament(false);
        },
        SPOOLMAN,
      );
      await waitFor(online, 'online');
      await until(() => spoolEvents(events).length > 0, 'a spool');
      expect(spoolEvents(events)[0]).toMatchObject({ remainingG: 0 });
    });

    it('Spoolman down keeps the last spool', async () => {
      const { sim, events, waitFor } = await connect('cat-key', undefined, SPOOLMAN);
      await waitFor(online, 'online');
      await until(() => spoolEvents(events).length === 1, 'the first spool');
      sim.setSpoolmanDown(true);
      const before = sim.received.length;
      sim.setActiveSpool(8);
      await until(
        () => sim.received.slice(before).some((r) => r.method === 'server.spoolman.get_spool_id'),
        'a failed read',
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(spoolEvents(events)).toHaveLength(1);
      sim.setSpoolmanDown(false);
      sim.setActiveSpool(7);
      await until(() => spoolEvents(events).length === 2, 'the spool again');
      expect(spoolEvents(events)[1]).toMatchObject({ id: '7' });
    });

    it('reads the spool again when the first read fails, as after a restart', async () => {
      const { sim, events, waitFor } = await connect(
        'cat-key',
        (s) => s.setSpoolmanDown(true),
        SPOOLMAN,
      );
      await waitFor(online, 'online');
      await until(
        () => sim.received.some((r) => r.method === 'server.spoolman.get_spool_id'),
        'a failed read',
      );
      expect(spoolEvents(events)).toEqual([]);
      sim.setSpoolmanDown(false);
      await until(() => spoolEvents(events).length > 0, 'the spool on a later read');
      expect(spoolEvents(events)).toMatchObject([{ id: '7' }]);
    });

    it('takes the spool a later read finds, set while Spoolman was down', async () => {
      const { sim, events, waitFor } = await connect(
        'cat-key',
        (s) => s.setSpoolmanDown(true),
        SPOOLMAN,
      );
      await waitFor(online, 'online');
      const reads = () =>
        sim.received.filter((r) => r.method === 'server.spoolman.get_spool_id').length;
      await until(() => reads() > 0, 'a failed read');
      const before = reads();
      // The read the change sets off fails too: only a later one can find spool 8.
      sim.setActiveSpool(8);
      await until(() => reads() > before, 'another failed read');
      sim.setSpoolmanDown(false);
      await until(() => spoolEvents(events).length > 0, 'the spool on a later read');
      expect(spoolEvents(events)).toMatchObject([{ id: '8' }]);
    });

    it('reports no spool when a later read finds none', async () => {
      const { sim, events, waitFor } = await connect('cat-key', (s) => s.setSpoolmanDown(true), {
        ...SPOOLMAN,
        activeId: null,
      });
      await waitFor(online, 'online');
      sim.setSpoolmanDown(false);
      await until(() => spoolEvents(events).length > 0, 'the answer on a later read');
      expect(spoolEvents(events)).toEqual([null]);
    });

    it('setSpool sends post_spool_id and nothing else', async () => {
      const { sim, events, waitFor } = await connect('cat-key', undefined, SPOOLMAN);
      await waitFor(online, 'online');
      await until(() => spoolEvents(events).length === 1, 'the first spool');
      const before = sim.received.length;
      await adapter?.setSpool?.('8');
      await until(() => spoolEvents(events).length === 2, 'the second spool');
      const methods = sim.received.slice(before).map((r) => r.method);
      expect(methods[0]).toBe('server.spoolman.post_spool_id');
      expect(sim.received[before]?.params).toEqual({ spool_id: 8 });
      expect(methods.filter((m) => m !== 'server.spoolman.post_spool_id')).toEqual([
        'server.spoolman.get_spool_id',
        'server.spoolman.proxy',
      ]);
      expect(spoolEvents(events)[1]).toMatchObject({ id: '8' });
    });

    it('lists the spools of the active spool’s filament, archived ones left out', async () => {
      const { sim, events, waitFor } = await connect('cat-key', undefined, {
        spools: [
          ...SPOOLMAN.spools,
          { id: 9, material: 'PLA', colourHex: 'FF8800', remainingG: 1000, initialG: 1000 },
          {
            id: 10,
            material: 'PLA',
            colourHex: 'FF8800',
            remainingG: 1000,
            initialG: 1000,
            archived: true,
          },
          {
            id: 11,
            filamentId: 2,
            material: 'PETG',
            colourHex: '000000',
            remainingG: 1000,
            initialG: 1000,
          },
        ],
        activeId: 7,
      });
      await waitFor(online, 'online');
      await until(() => spoolEvents(events).length === 1, 'the first spool');
      const before = sim.received.length;
      const spools = await adapter?.sameFilamentSpools?.('7');
      expect(spools?.map((spool) => [spool.id, spool.remainingG, spool.unused])).toEqual([
        ['7', 640, false],
        ['8', 910, false],
        ['9', 1000, true],
      ]);
      // Other calls, such as the temperature backfill, may land in between under load.
      const spoolman = sim.received
        .slice(before)
        .filter((r) => r.method.startsWith('server.spoolman.'));
      expect(spoolman).toEqual([
        {
          method: 'server.spoolman.proxy',
          params: { use_v2_response: true, request_method: 'GET', path: '/v1/spool/7' },
        },
        {
          method: 'server.spoolman.proxy',
          params: {
            use_v2_response: true,
            request_method: 'GET',
            path: '/v1/spool',
            query: 'filament.id=1&allow_archived=false',
          },
        },
      ]);
    });

    it('listing spools while Spoolman is down rejects', async () => {
      const { sim, waitFor } = await connect('cat-key', undefined, SPOOLMAN);
      await waitFor(online, 'online');
      sim.setSpoolmanDown(true);
      await expect(adapter?.sameFilamentSpools?.('7')).rejects.toThrow();
    });

    it('setSpool refuses an id that is not a positive whole number', async () => {
      const { sim, events, waitFor } = await connect('cat-key', undefined, SPOOLMAN);
      await waitFor(online, 'online');
      await until(() => spoolEvents(events).length === 1, 'the first spool');
      for (const bad of ['', '0', '-1', '7.5', '7; DROP', 'cat', ' 7']) {
        await expect(adapter?.setSpool?.(bad)).rejects.toThrow();
      }
      expect(sim.received.some((r) => r.method === 'server.spoolman.post_spool_id')).toBe(false);
    });

    describe('the spools of the tools', () => {
      const toolEvents = (events: AdapterEvent[]) =>
        events.flatMap((e) => (e.type === 'tool_spools' ? [e.spools] : []));
      const connectWith = async (tools: Parameters<MoonrakerSim['giveTools']>[0]) => {
        const harness = await connect('cat-key', (s) => s.giveTools(tools), SPOOLMAN);
        await harness.waitFor(online, 'online');
        await until(() => toolEvents(harness.events).length > 0, 'the tool spools');
        return harness;
      };

      it('come with the connection, from the macro or else from the saved value', async () => {
        const { events } = await connectWith([
          { spoolId: 7, savedId: 7 },
          { spoolId: null, savedId: 8 },
        ]);
        expect(toolEvents(events)).toEqual([{ 0: '7', 1: '8' }]);
      });

      it('come again when somebody sets one at the printer', async () => {
        const { sim, events } = await connectWith([{ spoolId: 7 }, { spoolId: null }]);
        sim.setStatus({ 'gcode_macro T1': { spool_id: 8 } });
        await until(() => toolEvents(events).length === 2, 'the change');
        expect(toolEvents(events)[1]).toEqual({ 0: '7', 1: '8' });
      });

      it('takes a spool off the macro and off the saved value', async () => {
        const { sim, events } = await connectWith([
          { spoolId: null, savedId: 7 },
          { spoolId: 8, savedId: 8 },
        ]);
        expect(await adapter?.setToolSpool?.(0, null)).toEqual({ 0: null, 1: '8' });
        expect(sim.toolSpool(0)).toEqual({ macro: null, saved: null });
        expect(sim.toolSpool(1)).toEqual({ macro: 8, saved: 8 });
        await until(() => toolEvents(events).length === 2, 'the change');
        expect(toolEvents(events)[1]).toEqual({ 0: null, 1: '8' });
      });

      it('puts a spool on a tool', async () => {
        const { sim } = await connectWith([{ spoolId: null }, { spoolId: null }]);
        expect(await adapter?.setToolSpool?.(1, '8')).toEqual({ 0: null, 1: '8' });
        expect(sim.toolSpool(1)).toEqual({ macro: 8, saved: null });
        await expect(adapter?.setToolSpool?.(1, '8; M112')).rejects.toThrow();
        await expect(adapter?.setToolSpool?.(2, '8')).rejects.toThrow('no tool 2');
      });

      it('sends nothing to a macro that has no place for a spool', async () => {
        const { sim } = await connectWith([{ spoolId: 7 }, {}]);
        const before = sim.sentScripts.length;
        expect(await adapter?.setToolSpool?.(1, '8')).toEqual({ 0: '7', 1: null });
        expect(sim.sentScripts).toHaveLength(before);
      });
    });

    it('a printer without Spoolman sends no spool', async () => {
      const { sim, events, waitFor } = await connect();
      await waitFor(online, 'online');
      await until(() => events.some((e) => e.type === 'temperature_history'), 'the history');
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(spoolEvents(events)).toEqual([]);
      expect(sim.received.some((r) => r.method.startsWith('server.spoolman.'))).toBe(false);
    });
  });
});

describe('the gcode files of a printer', () => {
  const WAND = new TextEncoder().encode('; a wand handle\nG28\n');
  const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  const once = (bytes: Uint8Array) => () => Readable.from([bytes]);
  const toPrinter = (path: string, bytes: Uint8Array = WAND) => ({
    path: path as CheckedUploadPath,
    open: once(bytes),
    sizeBytes: bytes.byteLength,
    sha256: sha256(bytes),
  });

  it('a directory read lists files with size and time', async () => {
    const h = await connect('cat-key', (s) => {
      s.files.put('farm/wand.gcode', WAND, 1_800_000_000);
      s.files.put('farm/deep/other.gcode', WAND);
    });
    await h.waitFor(online, 'online');
    expect(await adapter?.gcodeDirectory?.('farm')).toEqual([
      {
        path: 'farm/wand.gcode',
        sizeBytes: WAND.byteLength,
        modifiedAt: new Date(1_800_000_000_000),
      },
    ]);
    expect(await adapter?.gcodeDirectory?.('none')).toEqual([]);
  });

  it('an upload streams to the simulator and returns the entry it then lists', async () => {
    const h = await connect();
    await h.waitFor(online, 'online');
    const entry = await adapter?.uploadGcode?.(toPrinter('farm/Cat Café/wand v3.gcode'));
    expect(h.sim.files.get('farm/Cat Café/wand v3.gcode')).toEqual(WAND);
    expect(h.sim.files.uploads).toEqual([
      {
        path: 'farm/Cat Café/wand v3.gcode',
        sizeBytes: WAND.byteLength,
        checksum: sha256(WAND),
        contentLength: expect.any(Number),
      },
    ]);
    expect(entry).toMatchObject({
      path: 'farm/Cat Café/wand v3.gcode',
      sizeBytes: WAND.byteLength,
    });
    expect(await adapter?.gcodeDirectory?.('farm/Cat Café')).toEqual([entry]);
  });

  it('an upload the printer answered stands when its folder cannot be listed', async () => {
    const h = await connect();
    await h.waitFor(online, 'online');
    h.sim.fail('server.files.get_directory', 'The printer went away');
    const entry = await adapter?.uploadGcode?.(toPrinter('farm/wand.gcode'));
    expect(entry).toMatchObject({ path: 'farm/wand.gcode', sizeBytes: WAND.byteLength });
    expect(entry?.modifiedAt).toBeInstanceOf(Date);
  });

  it('a move the printer answered stands when its folder cannot be listed', async () => {
    const h = await connect('cat-key', (s) => s.files.put('wand.gcode', WAND, 1_800_000_000));
    await h.waitFor(online, 'online');
    h.sim.fail('server.files.get_directory', 'The printer went away');
    const entry = await adapter?.moveGcode?.(
      'wand.gcode',
      'farm/wand.gcode' as CheckedUploadPath,
      new Set(['wand.gcode']),
    );
    expect(entry).toEqual({
      path: 'farm/wand.gcode',
      sizeBytes: WAND.byteLength,
      modifiedAt: new Date(1_800_000_000_000),
    });
  });

  it('an upload that stalls gives up and closes its file', async () => {
    const h = await connect();
    await h.waitFor(online, 'online');
    const chunk = new Uint8Array(1024 * 1024);
    const source = Readable.from(
      (async function* () {
        for (let i = 0; i < 64; i++) yield chunk;
      })(),
    );
    const release = h.sim.files.holdUploads();
    await expect(
      adapter?.uploadGcode?.({
        path: 'stuck.gcode' as CheckedUploadPath,
        open: () => source,
        sizeBytes: 64 * chunk.byteLength,
        sha256: 'a'.repeat(64),
      }),
    ).rejects.toMatchObject({ code: 'unavailable' });
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(source.destroyed).toBe(true);
  });

  it('an upload stopped halfway leaves no file on the printer', async () => {
    const h = await connect();
    await h.waitFor(online, 'online');
    const chunk = new Uint8Array(256 * 1024).fill(0x3b);
    const stop = new AbortController();
    let sent = 0;
    const source = (async function* () {
      for (let i = 0; i < 16; i++) {
        if (i === 8) stop.abort(new Error('The cat stopped the upload'));
        yield chunk;
        sent += 1;
      }
    })();
    await expect(
      adapter?.uploadGcode?.({
        path: 'farm/half wand.gcode' as CheckedUploadPath,
        open: () => source,
        sizeBytes: 16 * chunk.byteLength,
        sha256: 'a'.repeat(64),
        signal: stop.signal,
      }),
    ).rejects.toMatchObject({ code: 'unavailable' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sent).toBeGreaterThan(0);
    expect(h.sim.files.uploads).toEqual([]);
    expect(h.sim.files.get('farm/half wand.gcode')).toBeNull();
    expect(await adapter?.gcodeDirectory?.('farm')).toEqual([]);
  });

  it('a 403 from the printer is in_use', async () => {
    const h = await connect('cat-key', (s) => {
      s.files.put('wand.gcode', WAND);
      s.files.inUse = 'wand.gcode';
    });
    await h.waitFor(online, 'online');
    await expect(adapter?.uploadGcode?.(toPrinter('wand.gcode'))).rejects.toMatchObject({
      code: 'in_use',
    });
  });

  it('a 422 is checksum', async () => {
    const h = await connect();
    await h.waitFor(online, 'online');
    h.sim.files.failChecksumOnce();
    await expect(adapter?.uploadGcode?.(toPrinter('wand.gcode'))).rejects.toBeInstanceOf(
      PrinterUploadError,
    );
    expect(h.sim.files.get('wand.gcode')).toBeNull();
    h.sim.files.failChecksumOnce();
    await expect(adapter?.uploadGcode?.(toPrinter('wand.gcode'))).rejects.toMatchObject({
      code: 'checksum',
    });
  });

  it('a file the printer stored at another size than was sent is checksum', async () => {
    const h = await connect();
    await h.waitFor(online, 'online');
    h.sim.files.garbleNextUpload();
    await expect(adapter?.uploadGcode?.(toPrinter('wand.gcode'))).rejects.toMatchObject({
      code: 'checksum',
    });
  });

  it('a printer that cannot be reached is unavailable', async () => {
    const h = await connect();
    await h.waitFor(online, 'online');
    await h.sim.stop();
    await expect(adapter?.uploadGcode?.(toPrinter('wand.gcode'))).rejects.toMatchObject({
      code: 'unavailable',
    });
  });

  it('the upload body is never buffered whole', async () => {
    const h = await connect();
    await h.waitFor(online, 'online');
    const chunk = new Uint8Array(1024 * 1024);
    const sizeBytes = 64 * chunk.byteLength;
    let produced = 0;
    const open = () =>
      Readable.from(
        (async function* () {
          for (let i = 0; i < 64; i++) {
            produced += chunk.byteLength;
            yield chunk;
          }
        })(),
      );
    const hash = createHash('sha256');
    for (let i = 0; i < 64; i++) hash.update(chunk);
    const release = h.sim.files.holdUploads();
    const sent = adapter?.uploadGcode?.({
      path: 'big.gcode' as CheckedUploadPath,
      open,
      sizeBytes,
      sha256: hash.digest('hex'),
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    // The printer reads nothing, so only what the sockets hold may have left the file.
    expect(produced).toBeLessThan(sizeBytes / 2);
    release();
    await expect(sent).resolves.toMatchObject({ path: 'big.gcode', sizeBytes });
    expect(h.sim.files.uploads[0]?.contentLength).toBeGreaterThan(sizeBytes);
  });

  it('a path with # and % uploads to that exact name', async () => {
    const h = await connect();
    await h.waitFor(online, 'online');
    const path = 'Котики/Laser mouse #2 "ears" 50%.gcode';
    const entry = await adapter?.uploadGcode?.(toPrinter(path));
    expect(entry?.path).toBe(path);
    expect(h.sim.files.get(path)).toEqual(WAND);
  });

  it('a folder lists its subfolders and files with what the printer knows of them', async () => {
    const h = await connect('cat-key', (s) => {
      s.files.put('farm/wand.gcode', WAND, 1_800_000_000);
      s.files.setMetadata('farm/wand.gcode', {
        estimated_time: 8045,
        slicer: 'OrcaSlicer',
        nozzle_diameter: 0.4,
        first_layer_bed_temp: 60,
        thumbnails: [
          { width: 32, height: 32, relative_path: '.thumbs/wand-32x32.png' },
          { width: 300, height: 300, relative_path: '.thumbs/wand-300x300.png' },
        ],
      });
      s.files.put('farm/.thumbs/wand-300x300.png', WAND);
      s.files.put('farm/Cat Café/near.gcode', WAND);
    });
    await h.waitFor(online, 'online');
    expect(await adapter?.gcodeFolder?.('farm')).toEqual({
      folders: ['Cat Café'],
      files: [
        {
          path: 'farm/wand.gcode',
          sizeBytes: WAND.byteLength,
          modifiedAt: new Date(1_800_000_000_000),
          estimatedTimeS: 8045,
          slicer: 'OrcaSlicer',
          nozzleMm: 0.4,
          bedTempC: 60,
          thumbnailPath: 'farm/.thumbs/wand-300x300.png',
        },
      ],
    });
    expect(await adapter?.gcodeFolder?.('none')).toEqual({ folders: [], files: [] });
  });

  it('a download streams without holding the file', async () => {
    const h = await connect('cat-key', (s) =>
      s.files.put('big.gcode', new Uint8Array(1024 * 1024)),
    );
    await h.waitFor(online, 'online');
    const release = h.sim.files.holdDownloads();
    const body = await adapter?.downloadGcode?.('big.gcode');
    const reader = body?.[Symbol.asyncIterator]();
    const first = await reader?.next();
    expect(first?.value?.byteLength).toBeLessThan(1024 * 1024);
    release();
    await reader?.return?.();
  });

  it('a file the printer no longer has is not_found', async () => {
    const h = await connect();
    await h.waitFor(online, 'online');
    await expect(adapter?.downloadGcode?.('gone #1.gcode')).rejects.toMatchObject({
      problem: 'not_found',
    });
  });

  it('moves a recorded file and answers the entry the printer gives', async () => {
    const h = await connect('cat-key', (s) => s.files.put('wand.gcode', WAND, 1_800_000_000));
    await h.waitFor(online, 'online');
    const entry = await adapter?.moveGcode?.(
      'wand.gcode',
      'farm/Cat Café/wand.gcode' as CheckedUploadPath,
      new Set(['wand.gcode']),
    );
    expect(entry).toEqual({
      path: 'farm/Cat Café/wand.gcode',
      sizeBytes: WAND.byteLength,
      modifiedAt: new Date(1_800_000_000_000),
    });
    expect(h.sim.files.get('wand.gcode')).toBeNull();
    expect(h.sim.received.at(-1)).toMatchObject({
      method: 'server.files.move',
      params: { source: 'gcodes/wand.gcode', dest: 'gcodes/farm/Cat Café/wand.gcode' },
    });
  });

  it('a file in use is not moved', async () => {
    const h = await connect('cat-key', (s) => {
      s.files.put('wand.gcode', WAND);
      s.files.inUse = 'wand.gcode';
    });
    await h.waitFor(online, 'online');
    await expect(
      adapter?.moveGcode?.('wand.gcode', 'a.gcode' as CheckedUploadPath, new Set(['wand.gcode'])),
    ).rejects.toMatchObject({ code: 'in_use' });
    expect(h.sim.files.get('wand.gcode')).toEqual(WAND);
  });
});

describe('deleting a recorded file', () => {
  const WAND = new TextEncoder().encode('G4 P1\n');

  it('deletes a file the manager recorded', async () => {
    const h = await connect('cat-key', (s) => s.files.put('Cleared.gcode', WAND));
    await h.waitFor(online, 'online');
    await adapter?.deleteGcode?.('Cleared.gcode', new Set(['Cleared.gcode']));
    expect(h.sim.files.get('Cleared.gcode')).toBeNull();
    expect(h.sim.received.at(-1)).toMatchObject({
      method: 'server.files.delete_file',
      params: { path: 'gcodes/Cleared.gcode' },
    });
  });

  it('refuses a file the manager never recorded, and leaves it', async () => {
    const h = await connect('cat-key', (s) => s.files.put('wand.gcode', WAND));
    await h.waitFor(online, 'online');
    await expect(
      adapter?.deleteGcode?.('wand.gcode', new Set(['Cleared.gcode'])),
    ).rejects.toThrow();
    expect(h.sim.files.get('wand.gcode')).toEqual(WAND);
  });

  it('a file in use is not deleted', async () => {
    const h = await connect('cat-key', (s) => {
      s.files.put('Cleared.gcode', WAND);
      s.files.inUse = 'Cleared.gcode';
    });
    await h.waitFor(online, 'online');
    await expect(
      adapter?.deleteGcode?.('Cleared.gcode', new Set(['Cleared.gcode'])),
    ).rejects.toMatchObject({ code: 'in_use' });
  });

  it('a file that is gone already counts as deleted', async () => {
    const h = await connect();
    await h.waitFor(online, 'online');
    await expect(
      adapter?.deleteGcode?.('Cleared.gcode', new Set(['Cleared.gcode'])),
    ).resolves.toBeUndefined();
  });
});

describe('the storage of print files', () => {
  const WAND = new TextEncoder().encode('G4 P1\n');

  it('lists every file under gcodes with the disk that holds them', async () => {
    const h = await connect('cat-key', (s) => {
      s.files.setDiskSize(10_000, 4_000);
      s.files.put('Cat Café/Wand handles x4 v1.gcode', WAND, 1_793_000_000);
      s.files.put('scratching post.gcode', WAND, 1_793_000_100);
    });
    await h.waitFor(online, 'online');
    expect(await adapter?.gcodeStorage?.()).toEqual({
      files: [
        {
          path: 'Cat Café/Wand handles x4 v1.gcode',
          sizeBytes: WAND.byteLength,
          modifiedAt: new Date(1_793_000_000_000),
        },
        {
          path: 'scratching post.gcode',
          sizeBytes: WAND.byteLength,
          modifiedAt: new Date(1_793_000_100_000),
        },
      ],
      disk: {
        totalBytes: 10_000,
        usedBytes: 4_000 + 2 * WAND.byteLength,
        freeBytes: 6_000 - 2 * WAND.byteLength,
      },
    });
  });

  it('deletes a file the clean-up checked, even one the manager never recorded', async () => {
    const h = await connect('cat-key', (s) => s.files.put('scratching post.gcode', WAND));
    await h.waitFor(online, 'online');
    await adapter?.cleanUpGcode?.('scratching post.gcode' as CheckedDeletePath);
    expect(h.sim.files.get('scratching post.gcode')).toBeNull();
    expect(h.sim.received.at(-1)).toMatchObject({
      method: 'server.files.delete_file',
      params: { path: 'gcodes/scratching post.gcode' },
    });
  });

  it('refuses a clean-up of anything but a print file', async () => {
    const h = await connect('cat-key', (s) => s.files.put('notes.txt', WAND));
    await h.waitFor(online, 'online');
    await expect(adapter?.cleanUpGcode?.('notes.txt' as CheckedDeletePath)).rejects.toThrow(
      WriteRefusedError,
    );
    expect(h.sim.files.get('notes.txt')).toEqual(WAND);
  });

  it('a file in use is not cleaned up', async () => {
    const h = await connect('cat-key', (s) => {
      s.files.put('wand.gcode', WAND);
      s.files.inUse = 'wand.gcode';
    });
    await h.waitFor(online, 'online');
    await expect(adapter?.cleanUpGcode?.('wand.gcode' as CheckedDeletePath)).rejects.toMatchObject({
      code: 'in_use',
    });
  });
});

describe('the job history', () => {
  it('lastJob answers the newest job with its filename', async () => {
    const { sim, waitFor } = await connect();
    await waitFor((snapshot) => snapshot.connection === 'online', 'online');
    sim.files.put('wand.gcode', new Uint8Array(1));
    sim.startPrint('wand.gcode');
    expect(await adapter?.lastJob?.()).toEqual({ jobId: '000001', filename: 'wand.gcode' });
  });

  it('lastJob answers null without any job', async () => {
    const { waitFor } = await connect();
    await waitFor((snapshot) => snapshot.connection === 'online', 'online');
    expect(await adapter?.lastJob?.()).toBeNull();
  });
});

describe('jobsSince', () => {
  const at = (seconds: number) => new Date(seconds * 1000);

  it('the adapter pages through 120 jobs', async () => {
    const { sim, waitFor } = await connect('cat-key', (printer) => {
      for (let i = 0; i < 120; i++) {
        printer.addHistoryJob({
          filename: `Wand handle ${i}.gcode`,
          status: 'completed',
          startedAt: at(10_000 + i * 10),
          endedAt: at(10_005 + i * 10),
          printedS: 4,
          filamentMm: 120.5,
          spoolIds: [41],
        });
      }
    });
    await waitFor((snapshot) => snapshot.connection === 'online', 'online');
    const jobs = await adapter?.jobsSince?.(at(10_000 + 5 * 10 - 1));
    expect(jobs).toHaveLength(115);
    expect(jobs?.[0]).toEqual({
      jobId: '000006',
      filename: 'Wand handle 5.gcode',
      status: 'completed',
      startedAt: at(10_050),
      endedAt: at(10_055),
      printDurationS: 4,
      filamentMm: 120.5,
      spoolIds: ['41'],
    });
    expect(jobs?.at(-1)?.filename).toBe('Wand handle 119.gcode');
    const asked = sim.received.filter((r) => r.method === 'server.history.list');
    expect(asked.map((r) => (r.params as { start: number }).start)).toEqual([0, 50, 100]);
    expect(asked[0]?.params).toMatchObject({ since: 10_049, order: 'asc', limit: 50 });
  });

  it('a page of exactly 50 jobs is followed by one more request', async () => {
    const { sim, waitFor } = await connect('cat-key', (printer) => {
      for (let i = 0; i < 50; i++) {
        printer.addHistoryJob({
          filename: 'Laser mouse.gcode',
          status: 'completed',
          startedAt: at(10_000 + i),
          endedAt: at(10_001 + i),
        });
      }
    });
    await waitFor((snapshot) => snapshot.connection === 'online', 'online');
    expect(await adapter?.jobsSince?.(at(0))).toHaveLength(50);
    expect(sim.received.filter((r) => r.method === 'server.history.list')).toHaveLength(2);
  });

  it('passes every status through and a running job has no end', async () => {
    const { waitFor } = await connect('cat-key', (printer) => {
      for (const status of ['interrupted', 'klippy_shutdown', 'in_progress'] as const) {
        printer.addHistoryJob({
          filename: 'Scratching post.gcode',
          status,
          startedAt: at(10_000),
          endedAt: status === 'in_progress' ? null : at(10_100),
        });
      }
    });
    await waitFor((snapshot) => snapshot.connection === 'online', 'online');
    const jobs = await adapter?.jobsSince?.(at(0));
    expect(jobs?.map((job) => job.status)).toEqual([
      'interrupted',
      'klippy_shutdown',
      'in_progress',
    ]);
    expect(jobs?.map((job) => job.endedAt)).toEqual([at(10_100), at(10_100), null]);
  });

  it('leaves out a job that began at the very time asked', async () => {
    const { waitFor } = await connect('cat-key', (printer) => {
      printer.addHistoryJob({
        filename: 'Laser mouse.gcode',
        status: 'completed',
        startedAt: at(10_000),
        endedAt: at(10_100),
      });
    });
    await waitFor((snapshot) => snapshot.connection === 'online', 'online');
    expect(await adapter?.jobsSince?.(at(10_000))).toEqual([]);
    expect(await adapter?.jobsSince?.(new Date(9_999_999))).toHaveLength(1);
  });

  it('answers an empty list when nothing began since', async () => {
    const { waitFor } = await connect();
    await waitFor((snapshot) => snapshot.connection === 'online', 'online');
    expect(await adapter?.jobsSince?.(at(0))).toEqual([]);
  });

  it('a printer without history answers null', async () => {
    const { sim: printer, waitFor } = await connect('cat-key', undefined, undefined, false);
    await waitFor((snapshot) => snapshot.connection === 'online', 'online');
    expect(await adapter?.jobsSince?.(at(0))).toBeNull();
    expect(printer.received.some((r) => r.method === 'server.history.list')).toBe(false);
  });
});

describe('print writes', () => {
  const PATH = 'Laser mouse #2 "ears" 50%.gcode';

  it('sets a target on every bed, by the name Klipper knows it by', async () => {
    const { sim, waitFor } = await connect('cat-key', (printer) => {
      printer.setObjects([
        'webhooks',
        'print_stats',
        'virtual_sdcard',
        'display_status',
        'heater_bed',
        'heater_generic heater_bed_2',
        'extruder',
        'configfile',
      ]);
      printer.setStatus({
        'heater_generic heater_bed_2': { temperature: 22, target: 0, power: 0 },
        configfile: {
          settings: {
            heater_bed: { max_temp: 110 },
            'heater_generic heater_bed_2': { max_temp: 100 },
          },
        },
      });
    });
    await waitFor((snapshot) => snapshot.klippy === 'ready', 'ready');
    await adapter?.setBedTargets?.([
      { heater: 'heater_bed', targetC: 60 },
      { heater: 'heater_generic heater_bed_2', targetC: 60 },
    ]);
    expect(sim.sentScripts).toEqual([
      'SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=60',
      'SET_HEATER_TEMPERATURE HEATER=heater_bed_2 TARGET=60',
    ]);
  });

  it('heatersOff sends TURN_OFF_HEATERS', async () => {
    const { sim, waitFor } = await connect();
    await waitFor((snapshot) => snapshot.klippy === 'ready', 'ready');
    await adapter?.heatersOff?.();
    expect(sim.sentScripts).toEqual(['TURN_OFF_HEATERS']);
  });

  it('an emergency stop is a call of its own and shuts Klipper down at once', async () => {
    const { sim, waitFor } = await connect();
    await waitFor((snapshot) => snapshot.klippy === 'ready', 'ready');
    sim.files.put(PATH, new Uint8Array(1));
    sim.startPrint(PATH);
    await adapter?.emergencyStop?.();
    expect(sim.received.map(({ method }) => method)).toContain('printer.emergency_stop');
    expect(sim.sentScripts).toEqual([]);
    await waitFor((snapshot) => snapshot.klippy === 'shutdown', 'the shutdown');
  });

  it('an emergency stop the printer refuses rejects', async () => {
    const { sim, waitFor } = await connect();
    await waitFor((snapshot) => snapshot.klippy === 'ready', 'ready');
    sim.setKlippy('disconnected');
    await expect(adapter?.emergencyStop?.()).rejects.toThrow();
  });

  it('a firmware restart brings a shut-down Klipper back', async () => {
    const { sim, waitFor } = await connect();
    await waitFor((snapshot) => snapshot.klippy === 'ready', 'ready');
    await adapter?.emergencyStop?.();
    await waitFor((snapshot) => snapshot.klippy === 'shutdown', 'the shutdown');
    await adapter?.restart?.('firmware');
    expect(sim.received.map(({ method }) => method)).toContain('printer.firmware_restart');
    expect(sim.sentScripts).toEqual([]);
    await waitFor((snapshot) => snapshot.klippy === 'disconnected', 'Klipper gone');
    sim.tick(60);
    await waitFor((snapshot) => snapshot.klippy === 'ready', 'ready again');
  });

  it('a Klipper restart is a call of its own', async () => {
    const { sim, waitFor } = await connect();
    await waitFor((snapshot) => snapshot.klippy === 'ready', 'ready');
    sim.setKlippy('error', 'Option in the wrong section');
    await waitFor((snapshot) => snapshot.klippy === 'error', 'the error');
    await adapter?.restart?.('klipper');
    expect(sim.received.map(({ method }) => method)).toContain('printer.restart');
  });

  it('a restart of a Klipper that runs is refused and never sent', async () => {
    const { sim, waitFor } = await connect();
    await waitFor((snapshot) => snapshot.klippy === 'ready', 'ready');
    await expect(adapter?.restart?.('firmware')).rejects.toThrow(WriteRefusedError);
    expect(sim.received.map(({ method }) => method)).not.toContain('printer.firmware_restart');
  });

  it('a firmware restart a person allowed to interrupt goes to a Klipper that runs', async () => {
    const { sim, waitFor } = await connect();
    await waitFor((snapshot) => snapshot.klippy === 'ready', 'ready');
    await adapter?.restart?.('firmware', { interrupt: true });
    expect(sim.received.map(({ method }) => method)).toContain('printer.firmware_restart');
  });

  it('a restart asked for once the printer is free goes to an idle Klipper that runs', async () => {
    const { sim, waitFor } = await connect();
    await waitFor((snapshot) => snapshot.klippy === 'ready', 'ready');
    await adapter?.restart?.('klipper', { free: true });
    expect(sim.received.map(({ method }) => method)).toContain('printer.restart');
  });

  it('a restart asked for once the printer is free never ends a print', async () => {
    const { sim, waitFor } = await connect();
    await waitFor((snapshot) => snapshot.klippy === 'ready', 'ready');
    sim.files.put(PATH, new Uint8Array(1));
    sim.startPrint(PATH);
    await waitFor((snapshot) => snapshot.job.state === 'printing', 'printing');
    await expect(adapter?.restart?.('firmware', { free: true })).rejects.toThrow(WriteRefusedError);
    expect(sim.received.map(({ method }) => method)).not.toContain('printer.firmware_restart');
  });

  it('a restart the printer refuses rejects', async () => {
    const { sim, waitFor } = await connect();
    await waitFor((snapshot) => snapshot.klippy === 'ready', 'ready');
    sim.setKlippy('shutdown', 'Lost communication with MCU');
    await waitFor((snapshot) => snapshot.klippy === 'shutdown', 'the shutdown');
    sim.fail('printer.firmware_restart', 'Klipper said no');
    await expect(adapter?.restart?.('firmware')).rejects.toThrow();
  });

  it('starts a recorded path exactly as it is written', async () => {
    const { sim, waitFor } = await connect();
    await waitFor((snapshot) => snapshot.klippy === 'ready', 'ready');
    sim.files.put(PATH, new Uint8Array(1));
    await adapter?.startPrint?.(PATH, new Set([PATH]));
    expect(sim.printStarts).toEqual([PATH]);
    await waitFor((snapshot) => snapshot.job.filename === PATH, 'the job');
  });

  it('a path the guard does not know never reaches the printer', async () => {
    const { sim, waitFor } = await connect();
    await waitFor((snapshot) => snapshot.klippy === 'ready', 'ready');
    await expect(adapter?.startPrint?.(PATH, new Set())).rejects.toBeInstanceOf(StartRefused);
    expect(sim.printStarts).toEqual([]);
  });

  it('a refused start rejects with StartRefused', async () => {
    const { sim, waitFor } = await connect();
    await waitFor((snapshot) => snapshot.klippy === 'ready', 'ready');
    await expect(adapter?.startPrint?.(PATH, new Set([PATH]))).rejects.toBeInstanceOf(StartRefused);
    expect(sim.printStarts).toEqual([PATH]);
  });

  it('no answer rejects with StartUnclear', async () => {
    const { sim, waitFor } = await connect();
    await waitFor((snapshot) => snapshot.klippy === 'ready', 'ready');
    sim.files.put(PATH, new Uint8Array(1));
    sim.failNextPrintStart('silent');
    await expect(adapter?.startPrint?.(PATH, new Set([PATH]))).rejects.toBeInstanceOf(StartUnclear);
  });

  it('a socket lost after the start was sent rejects with StartUnclear', async () => {
    const { sim, waitFor } = await connect();
    await waitFor((snapshot) => snapshot.klippy === 'ready', 'ready');
    sim.files.put(PATH, new Uint8Array(1));
    sim.failNextPrintStart('silent');
    const start = adapter?.startPrint?.(PATH, new Set([PATH]));
    const answer = expect(start).rejects.toBeInstanceOf(StartUnclear);
    sim.dropConnections();
    await answer;
  });

  it('a printer that is not connected refuses, as nothing was sent', async () => {
    const { sim, waitFor } = await connect();
    await waitFor((snapshot) => snapshot.klippy === 'ready', 'ready');
    await sim.stop();
    await waitFor((snapshot) => snapshot.connection !== 'online', 'gone');
    await expect(adapter?.startPrint?.(PATH, new Set([PATH]))).rejects.toBeInstanceOf(StartRefused);
  });
});

describe('printer control', () => {
  const PATH = 'cat-wand-handle.gcode';
  const ready = (snapshot: PrinterSnapshot) => snapshot.klippy === 'ready';

  it('pauses and cancels a print by their calls', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(ready, 'ready');
    sim.files.put(PATH, new Uint8Array(1));
    sim.startPrint(PATH);
    await waitFor((snapshot) => snapshot.job.state === 'printing', 'printing');
    await adapter?.pausePrint?.();
    await waitFor((snapshot) => snapshot.job.state === 'paused', 'paused');
    await adapter?.cancelPrint?.();
    await waitFor((snapshot) => snapshot.job.state === 'cancelled', 'cancelled');
    expect(sim.received.map(({ method }) => method)).toEqual(
      expect.arrayContaining(['printer.print.pause', 'printer.print.cancel']),
    );
  });

  it('sets one heater target by the name Klipper knows it by', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(ready, 'ready');
    await adapter?.setHeaterTarget?.('extruder', 215);
    expect(sim.sentScripts).toEqual(['SET_HEATER_TEMPERATURE HEATER=extruder TARGET=215']);
    await expect(adapter?.setHeaterTarget?.('extruder', 400)).rejects.toThrow(WriteRefusedError);
  });

  it('heats a printer that overrides SET_HEATER_TEMPERATURE with a macro of the same name', async () => {
    const { sim, waitFor } = await connect('cat-key', (printer) =>
      printer.addMacros({ SET_HEATER_TEMPERATURE: {}, SET_LED: {} }),
    );
    await waitFor(ready, 'ready');
    await adapter?.setBedTargets?.([{ heater: 'heater_bed', targetC: 60 }]);
    await adapter?.setHeaterTarget?.('extruder', 215);
    expect(sim.sentScripts).toEqual([
      'SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=60',
      'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=215',
    ]);
    await expect(adapter?.setHeaterTarget?.('extruder', 400)).rejects.toThrow(WriteRefusedError);
  });

  it('homes, moves an axis in a saved G-code state and switches the motors off', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(ready, 'ready');
    await adapter?.home?.();
    await adapter?.move?.('Z', 10);
    await adapter?.move?.('X', -50);
    expect(sim.toolhead.position.slice(0, 3)).toEqual([170, 220, 10]);
    expect(sim.sentScripts).toContain('G1 Z10 F600');
    expect(sim.sentScripts.slice(-2)).toEqual(['RESTORE_GCODE_STATE NAME=pb_move', 'M400']);
    await adapter?.motorsOff?.();
    expect(sim.toolhead.homedAxes).toBe('');
  });

  it('a move settles once Klipper is through with it', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(ready, 'ready');
    await adapter?.home?.();
    sim.beginLongCommand();
    let settled = false;
    const move = adapter?.move?.('X', -10).then(() => {
      settled = true;
    });
    await expect.poll(() => sim.received.at(-1)?.method).toBe('printer.gcode.script');
    expect(settled).toBe(false);
    sim.finishLongCommand();
    await move;
    expect(sim.sentScripts.at(-1)).toBe('M400');
  });

  it("a move Klipper refuses rejects with Klipper's answer", async () => {
    const { waitFor } = await connect();
    await waitFor(ready, 'ready');
    await expect(adapter?.move?.('X', 10)).rejects.toThrow('Must home axis first');
  });

  it('a move off the step list never reaches the printer', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(ready, 'ready');
    await expect(adapter?.move?.('X', 7)).rejects.toThrow(WriteRefusedError);
    expect(sim.sentScripts).toEqual([]);
  });

  it('forces an axis motor by motor, and leaves it not homed', async () => {
    const { sim, waitFor } = await connect('cat-key', (printer) =>
      printer.addMotion({
        kinematics: 'corexy',
        steppers: ['stepper_x', 'stepper_y', 'stepper_z', 'stepper_z1', 'stepper_z2'],
        forceMove: true,
      }),
    );
    await waitFor(ready, 'ready');
    expect(adapter?.forceMoveOffer?.()).toEqual({ enabled: true });
    await adapter?.forceMove?.('Z', -10);
    expect(sim.sentScripts.at(-1)).toBe('M400');
    await adapter?.forceMove?.('Y', -1);
    expect(sim.forcedMm).toEqual({
      stepper_z: -10,
      stepper_z1: -10,
      stepper_z2: -10,
      stepper_x: -1,
      stepper_y: 1,
    });
    expect(sim.toolhead.homedAxes).toBe('');
  });

  it('homes a homed printer again after a forced move, once', async () => {
    const { sim, waitFor } = await connect('cat-key', (printer) =>
      printer.addMotion({ kinematics: 'cartesian', forceMove: true }),
    );
    await waitFor(ready, 'ready');
    await adapter?.home?.();
    await adapter?.forceMove?.('Z', 10);
    await adapter?.home?.();
    await adapter?.home?.();
    expect(sim.sentScripts.filter((script) => script === 'G28')).toHaveLength(2);
    await adapter?.forceMove?.('Z', 10);
    await adapter?.runBedStep?.({ kind: 'home' });
    expect(sim.sentScripts.filter((script) => script === 'G28')).toHaveLength(3);
    // Typed at the console it leaves the axes as wrong.
    await adapter?.sendConsole?.('force_move STEPPER=stepper_z DISTANCE=1 VELOCITY=5');
    await adapter?.home?.();
    expect(sim.sentScripts.filter((script) => script === 'G28')).toHaveLength(4);
  });

  it('sends no forced move to a Klipper that has it switched off', async () => {
    const { sim, waitFor } = await connect('cat-key', (printer) =>
      printer.addMotion({ kinematics: 'cartesian', forceMove: 'off' }),
    );
    await waitFor(ready, 'ready');
    expect(adapter?.forceMoveOffer?.()).toEqual({ enabled: false });
    await expect(adapter?.forceMove?.('Z', 10)).rejects.toThrow(WriteRefusedError);
    expect(sim.sentScripts).toEqual([]);
  });

  it('has no forced moves on a printer with a round bed', async () => {
    const { waitFor } = await connect('cat-key', (printer) =>
      printer.addMotion({
        kinematics: 'delta',
        steppers: ['stepper_a', 'stepper_b', 'stepper_c'],
        forceMove: true,
      }),
    );
    await waitFor(ready, 'ready');
    expect(adapter?.forceMoveOffer?.()).toBeNull();
  });

  it('sends a line of the console and reads what every program sent and Klipper said', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(ready, 'ready');
    sim.noteCommand('G28');
    await adapter?.sendConsole?.('M118 meow');
    await expect(adapter?.sendConsole?.('G1 X10')).rejects.toThrow('Must home axis first');
    const lines = (await adapter?.consoleLines?.(500)) ?? [];
    expect(lines.map(({ kind, text }) => [kind, text])).toEqual([
      ['command', 'G28'],
      ['command', 'M118 meow'],
      ['response', 'echo: meow'],
      ['command', 'G1 X10'],
      ['response', expect.stringMatching(/^!! Must home axis first/)],
    ]);
    expect((await adapter?.consoleLines?.(1))?.map((line) => line.kind)).toEqual(['response']);
    expect((await adapter?.consoleCommands?.())?.find(({ name }) => name === 'STATUS')).toEqual({
      name: 'STATUS',
      help: 'Report the printer status',
    });
  });

  it('reads the heater targets a console command changed', async () => {
    const { waitFor } = await connect();
    await waitFor(ready, 'ready');
    await adapter?.sendConsole?.('M140 S60');
    expect(await adapter?.heaterTargets?.()).toMatchObject({ heater_bed: 60, extruder: 0 });
  });

  it('sends anything a person typed as one script, while a print runs too', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(ready, 'ready');
    sim.files.put('wand.gcode', new Uint8Array(1));
    sim.startPrint('wand.gcode');
    await waitFor((s) => s.job.state === 'printing', 'printing');
    await adapter?.sendConsole?.('M117 cats\nPURR\nSDCARD_PRINT_FILE FILENAME=wand.gcode');
    expect(sim.sentScripts).toEqual(['M117 cats', 'PURR', 'SDCARD_PRINT_FILE FILENAME=wand.gcode']);
    expect((await adapter?.consoleLines?.(500))?.[0]).toMatchObject({
      kind: 'command',
      text: 'M117 cats\nPURR\nSDCARD_PRINT_FILE FILENAME=wand.gcode',
    });
  });

  it('feeds filament through a hot nozzle, and passes on that a cold one refuses', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(ready, 'ready');
    await expect(adapter?.feedFilament?.()).rejects.toThrow('Extrude below minimum temp');
    sim.setStatus({ extruder: { temperature: 220 } });
    await adapter?.feedFilament?.();
    expect(sim.fedMm).toBe(50);
  });

  it('babysteps the Z offset and reads it back', async () => {
    const { waitFor } = await connect();
    await waitFor(ready, 'ready');
    await adapter?.babystep?.(-0.05);
    await adapter?.babystep?.(-0.025);
    expect(await adapter?.zOffset?.()).toBeCloseTo(-0.075);
  });

  it('reads the objects of the print and excludes one by its name', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(ready, 'ready');
    sim.files.put(
      'wand.gcode',
      new TextEncoder().encode(
        [
          'EXCLUDE_OBJECT_DEFINE NAME=handle_1 CENTER=70,80 POLYGON=[[60,70],[80,70],[80,90],[60,90]]',
          "EXCLUDE_OBJECT_DEFINE NAME='feather clip 2' CENTER=100,80",
        ].join('\n'),
      ),
    );
    sim.startPrint('wand.gcode');
    sim.setCurrentObject('handle_1');
    await adapter?.excludeObject?.('FEATHER CLIP 2');
    expect(sim.sentScripts.at(-1)).toBe('EXCLUDE_OBJECT NAME="FEATHER CLIP 2"');
    expect(await adapter?.printObjects?.()).toEqual({
      objects: [
        {
          name: 'HANDLE_1',
          center: [70, 80],
          polygon: [
            [60, 70],
            [80, 70],
            [80, 90],
            [60, 90],
          ],
        },
        { name: 'FEATHER CLIP 2', center: [100, 80], polygon: null },
      ],
      excluded: ['FEATHER CLIP 2'],
      current: 'HANDLE_1',
    });
  });

  it('reads no objects from a printer without exclude_object', async () => {
    const { waitFor } = await connect('cat-key', (s) => s.withoutExcludeObject());
    await waitFor(ready, 'ready');
    expect(await adapter?.printObjects?.()).toBeNull();
  });

  it('applies the offset and saves the config, which restarts Klipper', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(ready, 'ready');
    await adapter?.babystep?.(0.05);
    expect(await adapter?.savePending?.()).toBe(false);
    await adapter?.applyZOffset?.('probe');
    expect(await adapter?.savePending?.()).toBe(true);
    await adapter?.saveConfig?.();
    expect(sim.sentScripts.slice(-2)).toEqual(['Z_OFFSET_APPLY_PROBE', 'SAVE_CONFIG']);
    await waitFor((snapshot) => snapshot.klippy !== 'ready', 'the restart');
  });

  it('reads where the toolhead is and the sections a save would write', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(ready, 'ready');
    expect(await adapter?.controlReadings?.()).toEqual({
      position: null,
      homedAxes: '',
      saveSections: [],
    });
    await adapter?.home?.();
    await adapter?.move?.('Z', 10);
    sim.setSavePending(true);
    expect(await adapter?.controlReadings?.()).toEqual({
      position: { X: 220, Y: 220, Z: 10 },
      homedAxes: 'xyz',
      saveSections: ['probe'],
    });
  });

  it('refuses to save the config while a print runs', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(ready, 'ready');
    sim.files.put(PATH, new Uint8Array(1));
    sim.startPrint(PATH);
    await waitFor((snapshot) => snapshot.job.state === 'printing', 'printing');
    await expect(adapter?.saveConfig?.()).rejects.toThrow(WriteRefusedError);
    expect(sim.sentScripts).toEqual([]);
  });

  it('levels the gantry and probes a bed mesh', async () => {
    const { sim, waitFor } = await connect('cat-key', (printer) => printer.addLevelling('z_tilt'));
    await waitFor(ready, 'ready');
    expect(adapter?.controlObjects?.()).toEqual({
      levelling: 'Z_TILT_ADJUST',
      tools: 1,
      autoFans: [],
    });
    await adapter?.home?.();
    await adapter?.level?.('Z_TILT_ADJUST');
    await adapter?.bedMeshCalibrate?.();
    expect(sim.sentScripts.slice(-2)).toEqual(['Z_TILT_ADJUST', 'BED_MESH_CALIBRATE']);
  });

  it('runs the steps of a controlled bed measurement and leaves the mesh and the config as it found them', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(ready, 'ready');
    sim.setSavedProfile('cat_bed', [
      [0.1, 0.1],
      [0.2, 0.2],
    ]);
    sim.loadProfile('cat_bed');
    sim.nextProbe([
      [0.01, 0.02],
      [0.03, 0.05],
    ]);
    const run = adapter?.runBedStep?.bind(adapter);
    await run?.({ kind: 'home' });
    await run?.({ kind: 'heat', heaters: [{ id: 'heater_bed', targetC: 60 }] });
    await run?.({ kind: 'park', x: 110, y: 110, z: 10 });
    // Homed already: a plain homing keeps the position, the late one homes again (bed level 5.3).
    await run?.({ kind: 'home' });
    await run?.({ kind: 'home', always: true });
    await run?.({
      kind: 'probe',
      lines: ['BED_MESH_CALIBRATE PROFILE=plastic_barrel ADAPTIVE=1'],
    });
    const measured = await adapter?.bedMesh();
    expect(measured?.matrix).toEqual([
      [0.01, 0.02],
      [0.03, 0.05],
    ]);
    // An adaptive mesh over the whole mesh area is saved into no profile.
    expect(measured?.profileName).toMatch(/^adaptive-/);
    await run?.({ kind: 'restore', profile: 'cat_bed' });
    await run?.({ kind: 'off', heaterIds: ['heater_bed'] });
    const after = await adapter?.bedMesh();
    expect(after?.profileName).toBe('cat_bed');
    expect(Object.keys(after?.savedProfiles ?? {})).not.toContain('plastic_barrel');
    expect(await adapter?.savePending?.()).toBe(false);
    expect((await adapter?.controlReadings?.())?.saveSections).toEqual([]);
    expect(sim.sentScripts).toEqual([
      'G28',
      'SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=60',
      'SAVE_GCODE_STATE NAME=pb_park',
      'G90',
      'G1 Z10 F600',
      'G1 X110 Y110 F6000',
      'RESTORE_GCODE_STATE NAME=pb_park',
      'G28',
      'EXCLUDE_OBJECT_DEFINE RESET=1',
      'EXCLUDE_OBJECT_DEFINE NAME=PLASTIC_BARREL_BED POLYGON=[[20,20],[220,20],[220,220],[20,220]]',
      'BED_MESH_CALIBRATE PROFILE=plastic_barrel ADAPTIVE=1',
      'EXCLUDE_OBJECT_DEFINE RESET=1',
      'BED_MESH_PROFILE LOAD=cat_bed',
      'SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=0',
      'M84',
    ]);
  });

  it('measures into the farm profile and removes it on a printer without exclude_object', async () => {
    const { sim, waitFor } = await connect('cat-key', (printer) => printer.withoutExcludeObject());
    await waitFor(ready, 'ready');
    const run = adapter?.runBedStep?.bind(adapter);
    await run?.({ kind: 'home' });
    await run?.({
      kind: 'probe',
      lines: ['BED_MESH_CALIBRATE PROFILE=plastic_barrel ADAPTIVE=1'],
    });
    expect((await adapter?.bedMesh())?.profileName).toBe('plastic_barrel');
    await run?.({ kind: 'restore', profile: 'default' });
    expect(sim.sentScripts).toEqual([
      'G28',
      'BED_MESH_CALIBRATE PROFILE=plastic_barrel ADAPTIVE=1',
      'BED_MESH_PROFILE REMOVE=plastic_barrel',
      'BED_MESH_PROFILE LOAD=default',
    ]);
    // Klipper keeps the removed profile as a pending item: nothing the farm can send takes it back.
    expect((await adapter?.controlReadings?.())?.saveSections).toEqual(['bed_mesh plastic_barrel']);
  });

  it('clears the mesh after a measurement when no profile was active, and refuses unsafe steps', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(ready, 'ready');
    const run = adapter?.runBedStep?.bind(adapter);
    await run?.({ kind: 'restore', profile: null });
    expect(sim.sentScripts).toEqual(['EXCLUDE_OBJECT_DEFINE RESET=1', 'BED_MESH_CLEAR']);
    await expect(run?.({ kind: 'probe', lines: ['SAVE_CONFIG'] })).rejects.toThrow(
      WriteRefusedError,
    );
    await expect(run?.({ kind: 'probe', lines: ['BED_MESH_CALIBRATE'] })).rejects.toThrow(
      WriteRefusedError,
    );
    await expect(
      run?.({ kind: 'heat', heaters: [{ id: 'heater_whiskers', targetC: 60 }] }),
    ).rejects.toThrow(WriteRefusedError);
    await expect(run?.({ kind: 'park', x: 999, y: 110, z: 10 })).rejects.toThrow(WriteRefusedError);
    await expect(run?.({ kind: 'restore', profile: 'whiskers' })).rejects.toThrow(
      WriteRefusedError,
    );
    expect(sim.sentScripts).toHaveLength(2);
  });

  it('measures the bed screws and reads the screws and the result', async () => {
    const { sim, waitFor } = await connect('cat-key', (printer) => {
      printer.addScrewsTilt();
      printer.setScrewProbeMs(1);
    });
    await waitFor(ready, 'ready');
    expect(adapter?.screwsTiltConfig?.()).toEqual({
      screws: [
        { id: 'screw1', x: 30, y: 30 },
        { id: 'screw2', x: 190, y: 30 },
        { id: 'screw3', x: 190, y: 190 },
        { id: 'screw4', x: 30, y: 190 },
      ],
      thread: 'CW-M3',
    });
    expect(await adapter?.screwsTiltResults?.()).toEqual([]);
    await adapter?.home?.();
    await adapter?.screwsTilt?.();
    expect(sim.sentScripts.at(-1)).toBe('SCREWS_TILT_CALCULATE');
    expect(await adapter?.screwsTiltResults?.()).toEqual([
      { id: 'screw1', z: 2.36, sign: 'CW', adjust: '00:00', base: true },
      { id: 'screw2', z: 2.43, sign: 'CCW', adjust: '00:08', base: false },
      { id: 'screw3', z: 2.29, sign: 'CW', adjust: '00:08', base: false },
      { id: 'screw4', z: 2.37, sign: 'CCW', adjust: '00:01', base: false },
    ]);
  });

  it('has no bed screws without the section', async () => {
    const { waitFor } = await connect();
    await waitFor(ready, 'ready');
    expect(adapter?.screwsTiltConfig?.()).toBeNull();
  });

  it('homes again on request even when every axis is homed', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(ready, 'ready');
    await adapter?.home?.();
    await adapter?.home?.();
    expect(sim.sentScripts).toEqual(['G28']);
    await adapter?.home?.({ always: true });
    expect(sim.sentScripts).toEqual(['G28', 'G28']);
  });

  it("lists the printer's macros with their descriptions", async () => {
    const { waitFor } = await connect('cat-key', (printer) =>
      printer.addMacros({
        PURR_CLEAN_NOZZLE: { description: 'Wipes the nozzle on the brush' },
        LOAD_FILAMENT: {},
      }),
    );
    await waitFor(ready, 'ready');
    expect(await adapter?.macros?.()).toEqual(
      expect.arrayContaining([
        { name: 'PURR_CLEAN_NOZZLE', description: 'Wipes the nozzle on the brush' },
        { name: 'LOAD_FILAMENT', description: null },
      ]),
    );
  });

  it('runs a bound macro with its temperature, and an allowed macro by its bare name', async () => {
    const { sim, waitFor } = await connect('cat-key', (printer) =>
      printer.addMacros({ FILAMENT_IN: {}, PURR_CLEAN_NOZZLE: {} }),
    );
    await waitFor(ready, 'ready');
    await adapter?.runBoundMacro?.({
      macro: 'FILAMENT_IN',
      tempParam: 'EXTRUDER_TEMP',
      tempC: 220,
      toolParam: 'TOOL',
      tool: 0,
    });
    await adapter?.runMacro?.('PURR_CLEAN_NOZZLE');
    expect(sim.macroRuns).toEqual(['FILAMENT_IN EXTRUDER_TEMP=220 TOOL=0', 'PURR_CLEAN_NOZZLE']);
    await expect(
      adapter?.runBoundMacro?.({ macro: 'FILAMENT_IN', tempParam: 'EXTRUDER_TEMP', tempC: 400 }),
    ).rejects.toThrow(WriteRefusedError);
    await expect(adapter?.runMacro?.('HISS')).rejects.toThrow(WriteRefusedError);
  });
});

describe('fans', () => {
  it('lists the fans a person may set with their speed, and sets them', async () => {
    const { sim, waitFor } = await connect('cat-key', (printer) =>
      printer.addFans({ part: true, generic: ['exhaust'] }),
    );
    await waitFor((snapshot) => snapshot.klippy === 'ready', 'ready');
    expect(await adapter?.fans?.()).toEqual([
      { id: 'fan', kind: 'part', speedPct: 0 },
      { id: 'fan_generic exhaust', kind: 'generic', speedPct: 0 },
    ]);
    await adapter?.setFanSpeed?.('fan', 40);
    await adapter?.setFanSpeed?.('fan_generic exhaust', 100);
    expect(sim.sentScripts).toEqual(['M106 S102', 'SET_FAN_SPEED FAN=exhaust SPEED=1']);
    expect(await adapter?.fans?.()).toEqual([
      { id: 'fan', kind: 'part', speedPct: 40 },
      { id: 'fan_generic exhaust', kind: 'generic', speedPct: 100 },
    ]);
    await expect(adapter?.setFanSpeed?.('heater_fan hotend', 50)).rejects.toThrow(
      WriteRefusedError,
    );
  });

  it('names the fans Klipper runs by itself, which are not set', async () => {
    const { waitFor } = await connect('cat-key', (printer) =>
      printer.addFans({ part: true, auto: ['heater_fan hotend', 'controller_fan board'] }),
    );
    await waitFor((snapshot) => snapshot.klippy === 'ready', 'ready');
    expect(adapter?.controlObjects?.().autoFans).toEqual([
      'heater_fan hotend',
      'controller_fan board',
    ]);
    expect((await adapter?.fans?.())?.map((fan) => fan.id)).toEqual(['fan']);
  });

  it('a printer without fans to set lists none', async () => {
    const { waitFor } = await connect();
    await waitFor((snapshot) => snapshot.klippy === 'ready', 'ready');
    expect(await adapter?.fans?.()).toEqual([]);
  });
});

describe('the farm’s config file', () => {
  const file = farmConfigFile({
    switchSensors: [{ name: 'runout', pauseOnRunout: true, runoutGcode: '' }],
    runoutExtraMm: 550,
  });

  it('finds a printer with stock sensors, no file and no include', async () => {
    const { waitFor } = await connect();
    await waitFor(online, 'online');
    expect(await adapter?.farmConfigFacts?.()).toEqual({
      switchSensors: [{ name: 'runout', pauseOnRunout: true, runoutGcode: '' }],
      loadedVersion: null,
      loadedLive: {},
      includeLine: false,
      fileText: null,
      config: {
        printer: { kinematics: 'corexy' },
        'filament_switch_sensor runout': { switch_pin: '^PG12', pause_on_runout: 'True' },
      },
    });
  });

  it('reads Klipper’s merged config with the farm’s file and the sections after it', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(online, 'online');
    const mittens = farmConfigFile({ switchSensors: [], runoutExtraMm: 0, quirks: PRINTER_QUIRKS });
    sim.setConfigFiles({
      'printer.cfg': `[printer]\nkinematics: corexy\n\n${FARM_CONFIG_INCLUDE}\n`,
      'plastic-barrel.cfg': mittens.text,
    });
    sim.setKlipperSections(
      { 'temperature_fan soc_fan': { pin: 'PB2', target_temp: '45' } },
      { fan_feedback: { print_delay_time: '5' } },
    );
    await adapter?.restart?.('klipper', { free: true });
    await waitFor((s) => s.klippy === 'disconnected', 'Klipper gone');
    sim.tick(60);
    await waitFor(online, 'ready again');
    const config = (await adapter?.farmConfigFacts?.())?.config;
    expect(config?.['temperature_fan soc_fan']).toEqual({ pin: 'PB2', target_temp: '30.0' });
    expect(config?.fan_feedback).toEqual({ print_delay_time: '5', current_delay_time: '1' });
    expect(config?.['multi_pin heater_fans']).toEqual({ pins: 'nozzle_mcu:PB5' });
  });

  it('writes the file, and after the include and a restart Klipper runs it', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(online, 'online');
    await adapter?.writeFarmConfig?.(file.text);
    expect((await adapter?.farmConfigFacts?.())?.fileText).toBe(file.text);
    sim.setConfigFiles({
      'printer.cfg': `[printer]\nkinematics: corexy\n\n${FARM_CONFIG_INCLUDE}\n`,
      'plastic-barrel.cfg': file.text,
    });
    expect((await adapter?.farmConfigFacts?.())?.includeLine).toBe(true);
    await adapter?.restart?.('klipper', { free: true });
    await waitFor((s) => s.klippy === 'disconnected', 'Klipper gone');
    sim.tick(60);
    await waitFor(online, 'ready again');
    expect(await adapter?.farmConfigFacts?.()).toEqual({
      switchSensors: [{ name: 'runout', pauseOnRunout: false, runoutGcode: '_PB_RUNOUT' }],
      loadedVersion: file.version,
      loadedLive: { '_PB_RUNOUT.extra_mm': 550 },
      includeLine: true,
      fileText: file.text,
      config: expect.any(Object),
    });
    await adapter?.setFarmVariable?.({ macro: '_PB_RUNOUT', variable: 'extra_mm', value: 500 });
    expect(sim.sentScripts).toContain(
      'SET_GCODE_VARIABLE MACRO=_PB_RUNOUT VARIABLE=extra_mm VALUE=500',
    );
    expect((await adapter?.farmConfigFacts?.())?.loadedLive).toEqual({
      '_PB_RUNOUT.extra_mm': 500,
    });
  });

  it('never writes another config file', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(online, 'online');
    await adapter?.writeFarmConfig?.(file.text);
    expect(sim.files.configUploads).toEqual(['plastic-barrel.cfg']);
    expect(sim.files.uploads).toEqual([]);
  });
});

describe('the farm webcam entries', () => {
  it('writes, reads back and removes its entry, and sets the camera Fluidd shows', async () => {
    const { sim, events, waitFor } = await connect('cat-key', (sim) =>
      sim.setWebcams([{ name: 'Cam', uid: 'u1', stream_url: '/webcam/?action=stream' }]),
    );
    await waitFor(online, 'online');
    const farm = adapter as Required<
      Pick<
        PrinterAdapter,
        'writeFarmWebcam' | 'deleteFarmWebcam' | 'fluiddCamera' | 'setFluiddCamera'
      >
    >;
    const lastFarm = () =>
      events.flatMap((e) => (e.type === 'cameras' ? [e.farmWebcams] : [])).at(-1) ?? [];
    const until = async (check: () => boolean) => {
      for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
      expect(check()).toBe(true);
    };
    const uid = await farm.writeFarmWebcam({
      uid: null,
      name: 'Cam (farm)',
      streamUrl: 'https://farm.catfarm.example/api/camera-feeds/k/stream',
      snapshotUrl: 'https://farm.catfarm.example/api/camera-feeds/k/snapshot',
      rotation: 90,
      flipHorizontal: false,
      flipVertical: true,
      aspectRatio: '16:9',
    });
    await until(() => lastFarm().some((entry) => entry.uid === uid));
    expect(lastFarm()).toEqual([{ uid, name: 'Cam (farm)', key: 'k' }]);
    expect(sim.webcams().find((webcam) => webcam.uid === uid)).toMatchObject({
      service: 'mjpegstreamer',
      rotation: 90,
      flip_vertical: true,
    });

    expect(await farm.fluiddCamera()).toBeNull();
    await farm.setFluiddCamera(uid);
    expect(await farm.fluiddCamera()).toBe(uid);
    expect(sim.databaseItem('fluidd', 'webcams.activeWebcam')).toBe(uid);

    await expect(farm.deleteFarmWebcam('u1')).rejects.toThrow();
    await farm.deleteFarmWebcam(uid);
    await until(() => lastFarm().length === 0);
    expect(sim.webcams().map((webcam) => webcam.name)).toEqual(['Cam']);
  });
});
