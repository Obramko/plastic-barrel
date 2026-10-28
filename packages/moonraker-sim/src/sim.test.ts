import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { MoonrakerSim } from './sim.ts';

interface RpcError {
  code: number;
  message: string;
}

/** A minimal JSON-RPC client for exercising the simulator. */
class TestClient {
  readonly notifications: Array<{ method: string; params: unknown[] }> = [];
  #nextId = 1;
  #pending = new Map<number, (message: { result?: unknown; error?: RpcError }) => void>();

  readonly #socket: WebSocket;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.on('message', (data) => {
      const message = JSON.parse(String(data));
      if (typeof message.id === 'number') {
        this.#pending.get(message.id)?.(message);
        this.#pending.delete(message.id);
      } else {
        this.notifications.push(message);
      }
    });
  }

  static open(sim: MoonrakerSim): Promise<TestClient> {
    const socket = new WebSocket(`${sim.url.replace('http', 'ws')}/websocket`, {
      headers: { 'User-Agent': 'test-client/1' },
    });
    return new Promise((resolve, reject) => {
      socket.once('open', () => resolve(new TestClient(socket)));
      socket.once('error', reject);
    });
  }

  call(method: string, params: unknown = {}): Promise<{ result?: unknown; error?: RpcError }> {
    const id = this.#nextId++;
    return new Promise((resolve) => {
      this.#pending.set(id, resolve);
      this.#socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  /** Resolves after the simulator has processed everything sent before. */
  async flush(): Promise<void> {
    await this.call('server.info');
  }

  close(): void {
    this.#socket.close();
  }
}

let sim: MoonrakerSim | undefined;
const clients: TestClient[] = [];

async function setup(apiKey = 'cat-key'): Promise<{ sim: MoonrakerSim; client: TestClient }> {
  sim = await MoonrakerSim.start({ apiKey });
  const client = await TestClient.open(sim);
  clients.push(client);
  return { sim, client };
}

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  await sim?.stop();
  sim = undefined;
});

describe('MoonrakerSim', () => {
  it('accepts the right API key and records the user agent', async () => {
    const { sim, client } = await setup();
    const reply = await client.call('server.connection.identify', {
      client_name: 'test',
      version: '1',
      type: 'other',
      url: 'x',
      api_key: 'cat-key',
    });
    expect(reply.error).toBeUndefined();
    expect(sim.userAgents).toEqual(['test-client/1']);
  });

  it('rejects a wrong API key with code 401 and refuses calls before identify', async () => {
    const { client } = await setup();
    expect((await client.call('server.info')).error?.code).toBe(401);
    const reply = await client.call('server.connection.identify', { api_key: 'dog-key' });
    expect(reply.error?.code).toBe(401);
  });

  it('returns the full requested state on subscribe', async () => {
    const { client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    const reply = await client.call('printer.objects.subscribe', {
      objects: { heater_bed: null, print_stats: ['state'] },
    });
    expect(reply.result).toMatchObject({
      status: {
        heater_bed: { temperature: 22, target: 0, power: 0 },
        print_stats: { state: 'standby' },
      },
    });
  });

  it('announces a shutdown, then sends the webhooks state with the reason', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    await client.call('printer.objects.subscribe', { objects: { webhooks: null } });
    sim.setKlippy('shutdown', 'Heater extruder not heating at expected rate');
    await client.flush();
    expect(client.notifications.map((n) => n.method)).toEqual([
      'notify_klippy_shutdown',
      'notify_status_update',
    ]);
    expect(client.notifications[1]?.params[0]).toEqual({
      webhooks: {
        state: 'shutdown',
        state_message: 'Heater extruder not heating at expected rate',
      },
    });
  });

  it('sends only changed fields and keeps the rest of the state', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    await client.call('printer.objects.subscribe', { objects: { heater_bed: null } });
    sim.setStatus({ heater_bed: { target: 60 } });
    await client.flush();
    const update = client.notifications.find((n) => n.method === 'notify_status_update');
    expect(update?.params[0]).toEqual({ heater_bed: { target: 60 } });
    const query = await client.call('printer.objects.query', { objects: { heater_bed: null } });
    expect(query.result).toMatchObject({ status: { heater_bed: { temperature: 22, target: 60 } } });
  });

  it('drops subscriptions when Klipper disconnects', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    await client.call('printer.objects.subscribe', { objects: { heater_bed: null } });
    sim.setKlippy('disconnected');
    sim.setKlippy('ready');
    sim.setStatus({ heater_bed: { target: 60 } });
    await client.flush();
    const methods = client.notifications.map((n) => n.method);
    expect(methods).toContain('notify_klippy_disconnected');
    expect(methods).toContain('notify_klippy_ready');
    expect(methods).not.toContain('notify_status_update');
  });

  it('broadcasts console lines', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    sim.emitConsole('// purr');
    await client.flush();
    expect(client.notifications).toContainEqual({
      jsonrpc: '2.0',
      method: 'notify_gcode_response',
      params: ['// purr'],
    });
  });

  it('rejects unknown methods with -32601', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    expect((await client.call('printer.print.start', { filename: 'x' })).error?.code).toBe(-32601);
    expect(sim.received.map((r) => r.method)).toEqual([
      'server.connection.identify',
      'printer.print.start',
    ]);
  });

  it('serves the temperature store, built from the live state unless set', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    sim.setStatus({ 'temperature_sensor mcu_temp': { temperature: 40 } });
    expect((await client.call('server.temperature_store')).result).toEqual({
      heater_bed: { temperatures: [22], targets: [0], powers: [0] },
      extruder: { temperatures: [22], targets: [0], powers: [0] },
      'temperature_sensor mcu_temp': { temperatures: [40] },
    });
    sim.setTemperatureStore({ extruder: { temperatures: [1, 2] } });
    expect((await client.call('server.temperature_store')).result).toEqual({
      extruder: { temperatures: [1, 2] },
    });
    sim.setTemperatureStore(null);
    expect((await client.call('server.temperature_store')).error?.code).toBe(404);
  });

  it('keeps sampling the temperature store while Klipper is down, repeating the last values', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    sim.setStatus({ heater_bed: { temperature: 250, target: 250, power: 0.8 } });
    sim.sampleTemperatures(2);
    sim.setKlippy('shutdown', 'Heater heater_bed not heating at expected rate');
    sim.sampleTemperatures(3);
    sim.setKlippy('ready');
    sim.setStatus({ heater_bed: { temperature: 40, target: 0, power: 0 } });
    sim.sampleTemperatures(1);
    const store = (await client.call('server.temperature_store')).result as Record<
      string,
      Record<string, unknown[]>
    >;
    expect(store.heater_bed).toEqual({
      temperatures: [250, 250, 250, 250, 250, 40],
      targets: [250, 250, 250, 250, 250, 0],
      powers: [0.8, 0.8, 0.8, 0.8, 0.8, 0],
    });
  });

  it('reports the host and its throttling, and Moonraker warnings', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    sim.setWarnings(['Moonraker purrs too loudly']);
    expect(((await client.call('server.info')).result as { warnings: string[] }).warnings).toEqual([
      'Moonraker purrs too loudly',
    ]);
    sim.setHost({ cpuTemp: 81, throttledBits: 0x10001 });
    await client.flush();
    expect(client.notifications.map((n) => n.method)).toEqual([
      'notify_proc_stat_update',
      'notify_cpu_throttled',
    ]);
    expect(client.notifications[1]?.params).toEqual([
      { bits: 0x10001, flags: ['Under-Voltage Detected', 'Previously Under-Volted'] },
    ]);
    expect((await client.call('machine.proc_stats')).result).toMatchObject({
      cpu_temp: 81,
      throttled_state: { bits: 0x10001 },
    });
  });

  it('tells about the host and the printer software', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    expect((await client.call('machine.system_info')).result).toMatchObject({
      system_info: {
        cpu_info: { cpu_count: 4, model: 'Cat board 4 Rev 1.0' },
        distribution: { name: 'Debian GNU/Linux 12 (bookworm)' },
        network: {
          wlan0: {
            ip_addresses: expect.arrayContaining([
              expect.objectContaining({ family: 'ipv4', address: '192.0.2.31' }),
            ]),
          },
        },
      },
    });
    expect((await client.call('printer.info')).result).toMatchObject({
      hostname: 'mittens',
      software_version: 'v0.12.0-sim',
    });
    expect(
      (await client.call('server.files.get_directory', { path: 'gcodes' })).result,
    ).toMatchObject({ disk_usage: { total: 31_000_000_000, used: 6_200_000_000 } });
    sim.setHost({ cpuUsage: 37.5 });
    expect((await client.call('machine.proc_stats')).result).toMatchObject({
      system_cpu_usage: { cpu: 37.5, cpu0: 37.5 },
      system_memory: { total: 3_884_836, used: 884_836 },
      network: { wlan0: { rx_bytes: 123_456, tx_bytes: 654_321 } },
    });
    await client.flush();
    expect(client.notifications.at(-1)?.params[0]).toMatchObject({
      system_cpu_usage: { cpu: 37.5 },
      moonraker_stats: { time: 1_793_073_600 },
    });
  });

  it('lists config files and serves them over HTTP to a client with the key', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    sim.setConfigFiles({ 'printer.cfg': '[printer]\nkinematics: corexy\n', 'macros/purr.cfg': '' });
    expect((await client.call('server.files.list', { root: 'config' })).result).toEqual([
      { path: 'macros/purr.cfg', modified: 1_793_000_000, size: 0, permissions: 'rw' },
      { path: 'printer.cfg', modified: 1_793_000_000, size: 29, permissions: 'rw' },
    ]);
    const file = await fetch(`${sim.url}/server/files/config/printer.cfg`, {
      headers: { 'X-Api-Key': 'cat-key' },
    });
    expect(file.status).toBe(200);
    expect(await file.text()).toBe('[printer]\nkinematics: corexy\n');
    expect((await fetch(`${sim.url}/server/files/config/printer.cfg`)).status).toBe(401);
    const missing = await fetch(`${sim.url}/server/files/config/dog.cfg`, {
      headers: { 'X-Api-Key': 'cat-key' },
    });
    expect(missing.status).toBe(404);
    expect(sim.httpRequests).toEqual([
      'GET /server/files/config/printer.cfg',
      'GET /server/files/config/printer.cfg',
      'GET /server/files/config/dog.cfg',
    ]);
  });

  it('serves file metadata', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    sim.setFileMetadata('cat-wand-handle.gcode', { estimated_time: 3600 });
    const reply = await client.call('server.files.metadata', { filename: 'cat-wand-handle.gcode' });
    expect(reply.result).toMatchObject({ estimated_time: 3600 });
    expect(
      (await client.call('server.files.metadata', { filename: 'missing.gcode' })).error?.code,
    ).toBe(404);
  });

  it('lists its webcams and tells clients when they change', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    expect((await client.call('server.webcams.list')).result).toEqual({ webcams: [] });
    const whisker = {
      name: 'Whisker cam',
      service: 'mjpegstreamer',
      stream_url: '/webcam/?action=stream',
    };
    sim.setWebcams([whisker]);
    await client.flush();
    expect(client.notifications).toContainEqual({
      jsonrpc: '2.0',
      method: 'notify_webcams_changed',
      params: [{ webcams: [expect.objectContaining({ name: 'Whisker cam', enabled: true })] }],
    });
    expect((await client.call('server.webcams.list')).result).toEqual({
      webcams: [expect.objectContaining({ ...whisker, rotation: 0, aspect_ratio: '4:3' })],
    });
  });

  it('serves a camera snapshot and an MJPEG stream without the API key', async () => {
    const { sim } = await setup();
    const snapshot = await fetch(`${sim.url}/webcam/?action=snapshot`);
    expect(snapshot.status).toBe(200);
    expect(snapshot.headers.get('content-type')).toBe('image/jpeg');
    const bytes = new Uint8Array(await snapshot.arrayBuffer());
    expect([bytes[0], bytes[1]]).toEqual([0xff, 0xd8]);

    const stream = await fetch(`${sim.url}/webcam/?action=stream`);
    expect(stream.headers.get('content-type')).toMatch(/^multipart\/x-mixed-replace;\s*boundary=/);
    const reader = stream.body?.getReader();
    let text = '';
    while (reader !== undefined && (text.match(/Content-Type: image\/jpeg/g) ?? []).length < 2) {
      const { value, done } = await reader.read();
      if (done) break;
      text += Buffer.from(value).toString('latin1');
    }
    await reader?.cancel();
    expect((text.match(/Content-Type: image\/jpeg/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect((await fetch(`${sim.url}/webcam/?action=nothing`)).status).toBe(404);
  });

  it('has a runout sensor; running out pauses a print, unless the sensor is off', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    const sensor = 'filament_switch_sensor runout';
    const reply = await client.call('printer.objects.subscribe', {
      objects: { [sensor]: null, print_stats: ['state'] },
    });
    expect(reply.result).toMatchObject({
      status: { [sensor]: { filament_detected: true, enabled: true } },
    });

    sim.setStatus({ print_stats: { state: 'printing' } });
    sim.setFilament(false);
    await client.flush();
    const query = await client.call('printer.objects.query', {
      objects: { [sensor]: null, print_stats: ['state'] },
    });
    expect(query.result).toMatchObject({
      status: { [sensor]: { filament_detected: false }, print_stats: { state: 'paused' } },
    });

    sim.setFilament(true);
    sim.setStatus({ print_stats: { state: 'printing' } });
    sim.setFilamentSensorEnabled(false);
    sim.setFilament(false);
    const after = await client.call('printer.objects.query', {
      objects: { [sensor]: null, print_stats: ['state'] },
    });
    expect(after.result).toMatchObject({
      status: {
        [sensor]: { filament_detected: false, enabled: false },
        print_stats: { state: 'printing' },
      },
    });
  });
});
