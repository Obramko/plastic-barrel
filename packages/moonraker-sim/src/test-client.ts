import WebSocket from 'ws';
import type { MoonrakerSim } from './sim.ts';

interface RpcError {
  code: number;
  message: string;
}

/** A minimal JSON-RPC client for exercising the simulator. */
export class TestClient {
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

  /** Calls `handler` once the simulator closes the connection. */
  onClose(handler: () => void): void {
    this.#socket.once('close', handler);
  }

  close(): void {
    this.#socket.close();
  }
}
