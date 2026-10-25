import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { KlippyState } from '@plastic-barrel/core';
import { type WebSocket, WebSocketServer } from 'ws';

type ObjectState = Record<string, Record<string, unknown>>;
type Subscription = Record<string, string[] | null>;

interface Connection {
  socket: WebSocket;
  identified: boolean;
  authorized: boolean;
  subscription: Subscription | null;
}

class RpcError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

/** Methods the simulator answers. Anything else gets JSON-RPC error -32601. */
const METHODS = new Set([
  'server.connection.identify',
  'server.info',
  'printer.info',
  'printer.objects.list',
  'printer.objects.query',
  'printer.objects.subscribe',
  'server.files.metadata',
  'server.webcams.list',
]);

function defaultObjects(): ObjectState {
  return {
    webhooks: { state: 'ready', state_message: 'Printer is ready' },
    print_stats: { state: 'standby', filename: '', print_duration: 0, total_duration: 0 },
    virtual_sdcard: { progress: 0, is_active: false, file_position: 0, file_size: 0 },
    display_status: { progress: 0, message: null },
    heater_bed: { temperature: 22, target: 0, power: 0 },
    extruder: { temperature: 22, target: 0, power: 0 },
    configfile: { settings: { heater_bed: { max_power: 1 }, extruder: { max_power: 1 } } },
  };
}

function pick(state: ObjectState, request: Subscription): ObjectState {
  const result: ObjectState = {};
  for (const [name, fields] of Object.entries(request)) {
    const object = state[name];
    if (object === undefined) continue;
    result[name] =
      fields === null
        ? { ...object }
        : Object.fromEntries(fields.filter((f) => f in object).map((f) => [f, object[f]]));
  }
  return result;
}

/**
 * A fake Moonraker for tests and development: JSON-RPC over WebSocket with the read-only subset the
 * adapter uses, plus controls to change Klipper state and push status updates.
 */
export class MoonrakerSim {
  readonly received: Array<{ method: string; params: unknown }> = [];
  readonly userAgents: string[] = [];
  #objects: ObjectState = defaultObjects();
  #objectNames: string[] | null = null;
  #klippy: KlippyState = 'ready';
  #stateMessage = 'Printer is ready';
  #metadata = new Map<string, Record<string, unknown>>();
  #connections = new Set<Connection>();
  #eventtime = 0;
  #ignored = new Set<string>();
  #frozen = false;
  #onSubscribe: ObjectState | null = null;
  #lenientIdentify = false;

  readonly #server: Server;
  readonly #wss: WebSocketServer;
  readonly #apiKey: string | null;

  private constructor(server: Server, wss: WebSocketServer, apiKey: string | null) {
    this.#server = server;
    this.#wss = wss;
    this.#apiKey = apiKey;
  }

  static async start(
    options: { apiKey?: string; port?: number; lenientIdentify?: boolean } = {},
  ): Promise<MoonrakerSim> {
    const server = createServer((_req, res) => {
      res.writeHead(404).end();
    });
    const wss = new WebSocketServer({ noServer: true });
    const sim = new MoonrakerSim(server, wss, options.apiKey ?? null);
    sim.#lenientIdentify = options.lenientIdentify ?? false;
    server.on('upgrade', (req, socket, head) => {
      if (req.url !== '/websocket') {
        socket.destroy();
        return;
      }
      sim.userAgents.push(req.headers['user-agent'] ?? '');
      wss.handleUpgrade(req, socket, head, (ws) => sim.#accept(ws));
    });
    await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
    return sim;
  }

  get url(): string {
    const { port } = this.#server.address() as AddressInfo;
    return `http://127.0.0.1:${port}`;
  }

  setKlippy(state: KlippyState, message?: string): void {
    this.#klippy = state;
    this.#stateMessage = message ?? (state === 'ready' ? 'Printer is ready' : `Klipper ${state}`);
    this.#objects.webhooks = { state, state_message: this.#stateMessage };
    if (state === 'disconnected') {
      for (const connection of this.#connections) connection.subscription = null;
      this.#broadcast('notify_klippy_disconnected', []);
    } else if (state === 'shutdown') {
      this.#broadcast('notify_klippy_shutdown', []);
    } else if (state === 'ready') {
      this.#broadcast('notify_klippy_ready', []);
    }
  }

  setStatus(patch: ObjectState): void {
    for (const [name, fields] of Object.entries(patch)) {
      this.#objects[name] = { ...(this.#objects[name] ?? {}), ...fields };
    }
    this.#eventtime += 0.25;
    for (const connection of this.#connections) {
      if (connection.subscription === null) continue;
      const changed: ObjectState = {};
      for (const [name, fields] of Object.entries(patch)) {
        if (!(name in connection.subscription)) continue;
        const wanted = connection.subscription[name] ?? null;
        const filtered = Object.fromEntries(
          Object.entries(fields).filter(([field]) => wanted === null || wanted.includes(field)),
        );
        if (Object.keys(filtered).length > 0) changed[name] = filtered;
      }
      if (Object.keys(changed).length > 0) {
        this.#send(connection, {
          method: 'notify_status_update',
          params: [changed, this.#eventtime],
        });
      }
    }
  }

  emitConsole(line: string): void {
    this.#broadcast('notify_gcode_response', [line]);
  }

  setObjects(names: string[]): void {
    this.#objectNames = names;
  }

  setFileMetadata(filename: string, metadata: Record<string, unknown>): void {
    this.#metadata.set(filename, { filename, ...metadata });
  }

  /** Stops answering one method, as an overloaded or wedged host would. */
  ignore(method: string): void {
    this.#ignored.add(method);
  }

  unignore(method: string): void {
    this.#ignored.delete(method);
  }

  /** Stops answering anything while keeping sockets open, like a half-open TCP link. */
  freeze(): void {
    this.#frozen = true;
  }

  /**
   * Sends this status change right before the next subscribe reply, which then still carries the old
   * state: the order a busy Moonraker can produce.
   */
  queueStatusOnSubscribe(patch: ObjectState): void {
    this.#onSubscribe = patch;
  }

  /** Closes every client connection, as a Moonraker restart would. */
  dropConnections(): void {
    for (const connection of this.#connections) connection.socket.terminate();
    this.#connections.clear();
  }

  async stop(): Promise<void> {
    this.dropConnections();
    await new Promise<void>((resolve) => this.#wss.close(() => resolve()));
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  #accept(socket: WebSocket): void {
    const connection: Connection = {
      socket,
      identified: false,
      authorized: false,
      subscription: null,
    };
    this.#connections.add(connection);
    socket.on('close', () => this.#connections.delete(connection));
    socket.on('message', (data) => {
      let request: { id?: number; method?: string; params?: unknown };
      try {
        request = JSON.parse(String(data));
      } catch {
        return;
      }
      const method = request.method ?? '';
      this.received.push({ method, params: request.params });
      if (this.#frozen || this.#ignored.has(method)) return;
      try {
        const result = this.#handle(
          connection,
          method,
          (request.params ?? {}) as Record<string, unknown>,
        );
        this.#send(connection, { id: request.id, result });
      } catch (error) {
        const { code, message } =
          error instanceof RpcError ? error : new RpcError(500, String(error));
        this.#send(connection, { id: request.id, error: { code, message } });
      }
    });
  }

  #handle(connection: Connection, method: string, params: Record<string, unknown>): unknown {
    if (!METHODS.has(method)) {
      throw new RpcError(-32601, `Method not found: ${method}`);
    }
    if (method === 'server.connection.identify') {
      const keyMatches = this.#apiKey === null || params.api_key === this.#apiKey;
      // Real Moonraker accepts identify without valid credentials and rejects later calls instead.
      if (!keyMatches && !this.#lenientIdentify) {
        throw new RpcError(401, 'Unauthorized');
      }
      connection.identified = true;
      connection.authorized = keyMatches;
      return { connection_id: 1 };
    }
    if (this.#apiKey !== null && !connection.authorized) {
      throw new RpcError(401, 'Unauthorized');
    }
    switch (method) {
      case 'server.info':
        return {
          klippy_connected: this.#klippy !== 'disconnected',
          klippy_state: this.#klippy,
          components: ['webcam', 'history', 'file_manager'],
          failed_components: [],
          moonraker_version: 'v0.9.3-sim',
          api_version: [1, 5, 0],
          api_version_string: '1.5.0',
        };
      case 'printer.info':
        return { state: this.#klippy, state_message: this.#stateMessage };
      case 'printer.objects.list':
        return { objects: this.#objectNames ?? Object.keys(this.#objects) };
      case 'printer.objects.query':
        return {
          eventtime: this.#eventtime,
          status: pick(this.#objects, this.#subscriptionParam(params)),
        };
      case 'printer.objects.subscribe': {
        if (this.#klippy !== 'ready') {
          throw new RpcError(503, 'Klippy Disconnected');
        }
        const subscription = this.#subscriptionParam(params);
        connection.subscription = subscription;
        const reply = { eventtime: this.#eventtime, status: pick(this.#objects, subscription) };
        if (this.#onSubscribe !== null) {
          const patch = this.#onSubscribe;
          this.#onSubscribe = null;
          this.setStatus(patch);
        }
        return reply;
      }
      case 'server.files.metadata': {
        const metadata = this.#metadata.get(String(params.filename));
        if (metadata === undefined) throw new RpcError(404, 'Metadata not available');
        return metadata;
      }
      case 'server.webcams.list':
        return { webcams: [] };
      default:
        throw new RpcError(-32601, `Method not found: ${method}`);
    }
  }

  #subscriptionParam(params: Record<string, unknown>): Subscription {
    return (params.objects ?? {}) as Subscription;
  }

  #broadcast(method: string, params: unknown[]): void {
    for (const connection of this.#connections) {
      if (connection.identified || this.#apiKey === null)
        this.#send(connection, { method, params });
    }
  }

  #send(connection: Connection, message: Record<string, unknown>): void {
    connection.socket.send(JSON.stringify({ jsonrpc: '2.0', ...message }));
  }
}
