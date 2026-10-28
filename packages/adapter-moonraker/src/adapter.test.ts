import { createServer, type Server, type Socket } from 'node:net';
import {
  type AdapterEvent,
  type PrinterAdapter,
  PrinterFileError,
  type PrinterSnapshot,
} from '@plastic-barrel/core';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterEach, describe, expect, it } from 'vitest';
import { createMoonrakerAdapter, READ_ONLY_HTTP_PATHS, READ_ONLY_METHODS } from './adapter.ts';

const FAST = {
  backoffInitialMs: 20,
  backoffMaxMs: 80,
  pollMs: 20,
  requestTimeoutMs: 2000,
  livenessMs: 1000,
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
): Promise<Harness> {
  sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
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
      { name: 'runout', enabled: true, filamentDetected: true },
    ]);
    sim.setFilament(false);
    await waitFor((s) => s.filamentSensors[0]?.filamentDetected === false, 'runout');
    sim.setFilamentSensorEnabled(false);
    await waitFor((s) => s.filamentSensors[0]?.enabled === false, 'sensor off');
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

  it('reads no file it does not list, nor one larger than asked', async () => {
    const { sim, waitFor } = await connect();
    await waitFor(online, 'online');
    const read = (path: string, max: number) =>
      problemOf(adapter?.readConfigFile(path, max) ?? Promise.resolve());
    expect(await read('dog.cfg', 1024)).toBe('not_found');
    expect(await read('../moonraker.conf', 1024)).toBe('not_found');
    expect(await read('printer.cfg', 5)).toBe('too_large');
    expect(sim.httpRequests).toEqual([]);
    expect(READ_ONLY_HTTP_PATHS).toEqual(['/server/files/config/']);
  });

  it('says the files are unavailable while the printer cannot be asked', async () => {
    const { waitFor } = await connect();
    await waitFor(online, 'online');
    await adapter?.stop();
    expect(await problemOf(adapter?.configFiles() ?? Promise.resolve())).toBe('unavailable');
  });
});
