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
});
