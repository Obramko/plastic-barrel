import { createServer, type Server, type Socket } from 'node:net';
import type { AdapterEvent, PrinterAdapter, PrinterSnapshot } from '@plastic-barrel/core';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterEach, describe, expect, it } from 'vitest';
import { createMoonrakerAdapter, READ_ONLY_METHODS } from './adapter.ts';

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
    const { sim, waitFor } = await connect();
    await waitFor(online, 'online');
    sim.setKlippy('disconnected');
    sim.setKlippy('ready');
    await waitFor(online, 'ready again');
    const sent = new Set(sim.received.map((r) => r.method));
    for (const method of sent) expect(READ_ONLY_METHODS).toContain(method);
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
});
