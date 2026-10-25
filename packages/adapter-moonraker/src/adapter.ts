import type {
  AdapterEvent,
  Capability,
  ConnectionState,
  KlippyState,
  PrinterAdapter,
} from '@plastic-barrel/core';
import {
  capabilitiesFrom,
  heaterKind,
  mergeStatus,
  type ObjectState,
  toSnapshot,
} from './normalize.ts';
import { RpcConnection, RpcError } from './rpc.ts';

export interface MoonrakerConfig {
  /** Moonraker base URL, optionally with a route prefix, e.g. `http://printer.lan:7125`. */
  baseUrl: string;
  apiKey: string | null;
}

export interface MoonrakerOptions {
  version: string;
  backoffInitialMs?: number;
  backoffMaxMs?: number;
  /** How often to ask whether Klipper is ready while it is not. */
  pollMs?: number;
  requestTimeoutMs?: number;
  /** How often an idle, ready printer is asked for `server.info` to prove the link is alive. */
  livenessMs?: number;
  /** Sees every raw incoming WebSocket message; used by the development recorder. */
  onRawMessage?: (text: string) => void;
}

/**
 * Every JSON-RPC method this adapter sends. All of them only read; anything that acts on a printer
 * arrives in a later milestone and is tested against the simulator only.
 */
export const READ_ONLY_METHODS = [
  'server.connection.identify',
  'server.info',
  'printer.objects.list',
  'printer.objects.query',
  'printer.objects.subscribe',
  'server.files.metadata',
] as const;

type ReadOnlyMethod = (typeof READ_ONLY_METHODS)[number];

const KLIPPY_STATES: ReadonlySet<string> = new Set([
  'ready',
  'startup',
  'shutdown',
  'error',
  'disconnected',
]);

function websocketUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = `${url.pathname.replace(/\/$/, '')}/websocket`;
  return url.toString();
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

class MoonrakerAdapter implements PrinterAdapter {
  readonly #config: MoonrakerConfig;
  readonly #userAgent: string;
  readonly #backoffInitialMs: number;
  readonly #backoffMaxMs: number;
  readonly #pollMs: number;
  readonly #requestTimeoutMs: number;
  readonly #livenessMs: number;
  readonly #onRawMessage: ((text: string) => void) | undefined;
  readonly #listeners = new Set<(event: AdapterEvent) => void>();

  #rpc: RpcConnection | null = null;
  #stopped = true;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #livenessTimer: ReturnType<typeof setTimeout> | null = null;
  /** Status updates that arrive while a subscribe call is in flight; applied after its reply. */
  #pendingUpdates: ObjectState[] | null = null;
  #backoffMs: number;
  /** Bumped on every new socket and every ready cycle, so stale async work can tell it is stale. */
  #generation = 0;

  #connection: ConnectionState = 'connecting';
  #klippy: KlippyState | null = null;
  #stateMessage: string | null = null;
  #status: ObjectState = {};
  #heaterMaxPower: Record<string, number> = {};
  #filename: string | null = null;
  #estimatedTotalS: number | null = null;

  constructor(config: MoonrakerConfig, options: MoonrakerOptions) {
    this.#config = config;
    this.#userAgent = `plastic-barrel/${options.version}`;
    this.#backoffInitialMs = options.backoffInitialMs ?? 1000;
    this.#backoffMaxMs = options.backoffMaxMs ?? 30_000;
    this.#pollMs = options.pollMs ?? 2000;
    this.#requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
    this.#livenessMs = options.livenessMs ?? 15_000;
    this.#onRawMessage = options.onRawMessage;
    this.#backoffMs = this.#backoffInitialMs;
  }

  subscribe(listener: (event: AdapterEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  start(): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    this.#backoffMs = this.#backoffInitialMs;
    void this.#connect();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#generation++;
    this.#clearTimer();
    this.#clearLiveness();
    const rpc = this.#rpc;
    this.#rpc = null;
    rpc?.close();
  }

  #emit(event: AdapterEvent): void {
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch {
        // A broken listener must not stop the adapter or other listeners.
      }
    }
  }

  #emitSnapshot(): void {
    this.#emit({
      type: 'snapshot',
      snapshot: toSnapshot(this.#status, {
        connection: this.#connection,
        klippy: this.#klippy,
        stateMessage: this.#stateMessage,
        heaterMaxPower: this.#heaterMaxPower,
        estimatedTotalS: this.#estimatedTotalS,
      }),
    });
  }

  #clearTimer(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
  }

  #schedule(ms: number, fn: () => void): void {
    this.#clearTimer();
    this.#timer = setTimeout(() => {
      this.#timer = null;
      fn();
    }, ms);
  }

  #clearLiveness(): void {
    if (this.#livenessTimer !== null) clearTimeout(this.#livenessTimer);
    this.#livenessTimer = null;
  }

  #call(method: ReadOnlyMethod, params: Record<string, unknown> = {}): Promise<unknown> {
    if (!(READ_ONLY_METHODS as readonly string[]).includes(method)) {
      return Promise.reject(new RpcError(-1, `Refusing non-read-only method ${method}`));
    }
    if (this.#rpc === null) return Promise.reject(new RpcError(-1, 'Not connected'));
    return this.#rpc.call(method, params);
  }

  async #connect(): Promise<void> {
    if (this.#stopped) return;
    const generation = ++this.#generation;
    let rpc: RpcConnection;
    try {
      rpc = await RpcConnection.open(websocketUrl(this.#config.baseUrl), {
        userAgent: this.#userAgent,
        timeoutMs: this.#requestTimeoutMs,
        ...(this.#onRawMessage === undefined ? {} : { onRawMessage: this.#onRawMessage }),
        onNotification: (method, params) => {
          if (generation === this.#generation || this.#rpc === rpc)
            this.#onNotification(method, params);
        },
        onClose: () => {
          if (this.#rpc === rpc) this.#onSocketLost();
        },
      });
    } catch {
      this.#onSocketLost();
      return;
    }
    if (this.#stopped || generation !== this.#generation) {
      rpc.close();
      return;
    }
    this.#rpc = rpc;

    try {
      await this.#call('server.connection.identify', {
        client_name: 'plastic-barrel',
        version: this.#userAgent.slice('plastic-barrel/'.length),
        type: 'other',
        url: 'plastic-barrel',
        ...(this.#config.apiKey === null ? {} : { api_key: this.#config.apiKey }),
      });
    } catch (error) {
      this.#onRequestError(error);
      return;
    }
    this.#backoffMs = this.#backoffInitialMs;
    this.#connection = 'online';
    await this.#pollUntilReady();
  }

  /**
   * 401 from any call means the credentials are wrong (Moonraker may accept identify and reject later
   * calls); a local error (-1: timeout, closed) means the link is not trustworthy, so the socket is
   * dropped and reconnection takes over; a server error is retried by polling.
   */
  #onRequestError(error: unknown): void {
    if (this.#stopped) return;
    const code = error instanceof RpcError ? error.code : -1;
    if (code === 401) {
      const rpc = this.#rpc;
      this.#rpc = null;
      this.#stopped = true;
      this.#clearTimer();
      this.#clearLiveness();
      this.#connection = 'auth_failed';
      this.#klippy = null;
      rpc?.close();
      this.#emitSnapshot();
    } else if (code === -1) {
      const rpc = this.#rpc;
      if (rpc !== null) rpc.close();
      else this.#onSocketLost();
    } else {
      this.#schedule(this.#pollMs, () => void this.#pollUntilReady());
    }
  }

  #scheduleLiveness(): void {
    this.#clearLiveness();
    const generation = this.#generation;
    this.#livenessTimer = setTimeout(async () => {
      this.#livenessTimer = null;
      let info: Record<string, unknown>;
      try {
        info = record(await this.#call('server.info'));
      } catch (error) {
        if (generation === this.#generation) this.#onRequestError(error);
        return;
      }
      if (generation !== this.#generation || this.#stopped) return;
      if (info.klippy_state === 'ready') {
        this.#scheduleLiveness();
      } else {
        this.#generation++;
        await this.#pollUntilReady();
      }
    }, this.#livenessMs);
  }

  #onSocketLost(): void {
    this.#rpc = null;
    this.#clearLiveness();
    this.#pendingUpdates = null;
    if (this.#stopped) return;
    this.#connection = 'unreachable';
    this.#klippy = null;
    this.#emitSnapshot();
    const delay = this.#backoffMs;
    this.#backoffMs = Math.min(this.#backoffMs * 2, this.#backoffMaxMs);
    this.#schedule(delay, () => void this.#connect());
  }

  async #pollUntilReady(): Promise<void> {
    const generation = this.#generation;
    let info: Record<string, unknown>;
    try {
      info = record(await this.#call('server.info'));
    } catch (error) {
      if (generation === this.#generation) this.#onRequestError(error);
      return;
    }
    if (generation !== this.#generation || this.#stopped) return;
    const state = String(info.klippy_state ?? 'disconnected');
    if (state === 'ready') {
      await this.#onReady();
      return;
    }
    this.#klippy = KLIPPY_STATES.has(state) ? (state as KlippyState) : 'disconnected';
    this.#emitSnapshot();
    this.#schedule(this.#pollMs, () => void this.#pollUntilReady());
  }

  async #onReady(): Promise<void> {
    this.#clearTimer();
    const generation = ++this.#generation;
    try {
      const list = record(await this.#call('printer.objects.list'));
      const objects = Array.isArray(list.objects) ? list.objects.map(String) : [];
      const info = record(await this.#call('server.info'));
      const components = Array.isArray(info.components) ? info.components.map(String) : [];
      const config = record(
        record(await this.#call('printer.objects.query', { objects: { configfile: ['settings'] } }))
          .status,
      );
      const settings = record(record(config.configfile).settings);

      this.#heaterMaxPower = {};
      for (const name of objects) {
        const maxPower = record(settings[name.toLowerCase()]).max_power;
        if (heaterKind(name) !== null && typeof maxPower === 'number')
          this.#heaterMaxPower[name] = maxPower;
      }
      const capabilities: Set<Capability> = capabilitiesFrom(
        objects,
        components,
        Object.keys(settings),
      );

      const subscription: Record<string, string[] | null> = {
        webhooks: null,
        print_stats: null,
        virtual_sdcard: ['progress', 'is_active'],
        display_status: ['progress', 'message'],
      };
      for (const name of objects) {
        if (heaterKind(name) !== null) subscription[name] = ['temperature', 'target', 'power'];
        if (
          name.startsWith('filament_switch_sensor ') ||
          name.startsWith('filament_motion_sensor ')
        ) {
          subscription[name] = null;
        }
      }
      this.#pendingUpdates = [];
      const subscribed = record(
        await this.#call('printer.objects.subscribe', { objects: subscription }),
      );
      const pending = this.#pendingUpdates ?? [];
      this.#pendingUpdates = null;
      if (generation !== this.#generation || this.#stopped) return;

      this.#status = pending.reduce(mergeStatus, record(subscribed.status) as ObjectState);
      this.#klippy = 'ready';
      this.#stateMessage = null;
      this.#emit({ type: 'capabilities', capabilities });
      this.#emitSnapshot();
      this.#scheduleLiveness();
      await this.#refreshMetadata();
    } catch (error) {
      this.#pendingUpdates = null;
      if (generation === this.#generation) this.#onRequestError(error);
    }
  }

  async #refreshMetadata(): Promise<void> {
    const filename = this.#status.print_stats?.filename;
    const current = typeof filename === 'string' && filename !== '' ? filename : null;
    if (current === this.#filename) return;
    this.#filename = current;
    this.#estimatedTotalS = null;
    if (current !== null) {
      try {
        const metadata = record(await this.#call('server.files.metadata', { filename: current }));
        if (this.#filename === current && typeof metadata.estimated_time === 'number') {
          this.#estimatedTotalS = metadata.estimated_time;
        }
      } catch {
        // No metadata (file deleted or not analysed): the ETA falls back to progress.
      }
    }
    this.#emitSnapshot();
  }

  #onNotification(method: string, params: unknown[]): void {
    switch (method) {
      case 'notify_status_update':
        if (this.#pendingUpdates !== null) {
          this.#pendingUpdates.push(record(params[0]) as ObjectState);
          break;
        }
        this.#status = mergeStatus(this.#status, record(params[0]) as ObjectState);
        this.#emitSnapshot();
        void this.#refreshMetadata();
        break;
      case 'notify_klippy_ready':
        void this.#onReady();
        break;
      case 'notify_klippy_shutdown':
      case 'notify_klippy_disconnected':
        this.#generation++;
        this.#clearLiveness();
        this.#klippy = method === 'notify_klippy_shutdown' ? 'shutdown' : 'disconnected';
        this.#emitSnapshot();
        this.#schedule(this.#pollMs, () => void this.#pollUntilReady());
        break;
      case 'notify_gcode_response':
        if (typeof params[0] === 'string') this.#emit({ type: 'console', line: params[0] });
        break;
    }
  }
}

export function createMoonrakerAdapter(
  config: MoonrakerConfig,
  options: MoonrakerOptions,
): PrinterAdapter {
  return new MoonrakerAdapter(config, options);
}
