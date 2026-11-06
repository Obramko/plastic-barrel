import WebSocket from 'ws';

/** A JSON-RPC error from Moonraker, or a local one (code -1) when the connection closed or timed out. */
export class RpcError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

export interface RpcOptions {
  userAgent: string;
  timeoutMs: number;
  onNotification(method: string, params: unknown[]): void;
  onClose(): void;
  /** Optional tap that sees every incoming message as text, for recording traffic. */
  onRawMessage?: (text: string) => void;
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

/** One WebSocket to Moonraker with JSON-RPC request/response matching. */
export class RpcConnection {
  readonly #socket: WebSocket;
  readonly #options: RpcOptions;
  readonly #pending = new Map<number, Pending>();
  #nextId = 1;

  private constructor(socket: WebSocket, options: RpcOptions) {
    this.#socket = socket;
    this.#options = options;
    socket.on('message', (data) => this.#onMessage(String(data)));
    socket.on('close', () => {
      for (const pending of this.#pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new RpcError(-1, 'Connection closed'));
      }
      this.#pending.clear();
      options.onClose();
    });
  }

  /** Opens the socket; rejects when it cannot connect. `onClose` fires only after a successful open. */
  static open(url: string, options: RpcOptions): Promise<RpcConnection> {
    return new Promise((resolve, reject) => {
      // Moonraker rejects cross-origin handshakes, so no Origin header is sent (research 1.2).
      const socket = new WebSocket(url, {
        headers: { 'User-Agent': options.userAgent },
        // An unreachable host can hold the TCP or HTTP handshake open for minutes.
        handshakeTimeout: options.timeoutMs,
      });
      const onError = (error: Error) => reject(error);
      socket.once('error', onError);
      socket.once('open', () => {
        socket.off('error', onError);
        socket.on('error', () => {
          // A 'close' event always follows; it is handled there.
        });
        resolve(new RpcConnection(socket, options));
      });
    });
  }

  /** Sends one request; it gives up after the connection's timeout, or `options.timeoutMs`. */
  call(
    method: string,
    params: Record<string, unknown> = {},
    options: { timeoutMs?: number } = {},
  ): Promise<unknown> {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new RpcError(-1, `Timed out waiting for ${method}`));
      }, options.timeoutMs ?? this.#options.timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  close(): void {
    this.#socket.terminate();
  }

  #onMessage(text: string): void {
    this.#options.onRawMessage?.(text);
    let message: {
      id?: unknown;
      method?: unknown;
      params?: unknown;
      result?: unknown;
      error?: { code?: unknown; message?: unknown };
    };
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof message.id === 'number') {
      const pending = this.#pending.get(message.id);
      if (pending === undefined) return;
      this.#pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error !== undefined) {
        pending.reject(
          new RpcError(
            typeof message.error.code === 'number' ? message.error.code : 0,
            String(message.error.message ?? 'Unknown error'),
          ),
        );
      } else {
        pending.resolve(message.result);
      }
    } else if (typeof message.method === 'string') {
      this.#options.onNotification(
        message.method,
        Array.isArray(message.params) ? message.params : [],
      );
    }
  }
}
