/**
 * "Longest plate first": a small scheduler that runs outside the farm's server (plastic-barrel
 * scheduler rethink spec 11.6). For each printer it is asked about, it takes the plate that prints
 * longest among those the server says the printer may start now. It answers decision requests and
 * imagined situations alike, so the time bars show its picks.
 *
 * It uses nothing but Node 24's own `fetch` and `WebSocket`.
 */

/** The parts of a request's input this scheduler reads; the input holds much more. */
export interface RequestInput {
  now: string;
  printers: Array<{
    id: string;
    name: string;
    candidates: Array<{ rowId: string; plateId: string; refusal: string | null }>;
  }>;
  plates: Array<{ id: string; name: string; printS: number | null }>;
}

/** An answer for one printer, as `POST /api/scheduler/decisions` takes it. */
export type Answer =
  | { printerId: string; kind: 'start'; rowId: string; plateId: string; sentence: string }
  | { printerId: string; kind: 'nothing'; sentence: string };

/** "7 h 10 min" */
function length(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/** The longest plate the printer may start now, or nothing. */
export function pick(input: RequestInput, printerId: string): Answer {
  const printer = input.printers.find((one) => one.id === printerId);
  const name = printer?.name ?? printerId;
  const printS = (plateId: string) =>
    input.plates.find((plate) => plate.id === plateId)?.printS ?? 0;
  const allowed = (printer?.candidates ?? []).filter((one) => one.refusal === null);
  let best: (typeof allowed)[number] | undefined;
  for (const candidate of allowed) {
    if (best === undefined || printS(candidate.plateId) > printS(best.plateId)) best = candidate;
  }
  if (best === undefined) {
    return { printerId, kind: 'nothing', sentence: `${name}: no plate it may start now.` };
  }
  const plate = input.plates.find((one) => one.id === best.plateId);
  return {
    printerId,
    kind: 'start',
    rowId: best.rowId,
    plateId: best.plateId,
    sentence: `${name} takes ${plate?.name ?? 'a plate'}: at ${length(printS(best.plateId))}, the longest plate it may start now.`,
  };
}

/** An answer for every printer of a request. */
export function answerAll(input: RequestInput): Answer[] {
  return input.printers.map((printer) => pick(input, printer.id));
}

export interface ConnectOptions {
  /** The farm's address, such as `http://127.0.0.1:18080`. */
  url: string;
  /** An API token with `scheduler.decide`. */
  token: string;
  id?: string;
  name?: string;
  /** How often it reads its request besides listening to the stream; 30 seconds when left out. */
  pollMs?: number;
  onError(error: unknown): void;
  /** Hears a line for each answer it posts. */
  log?(line: string): void;
}

/**
 * Registers the scheduler, listens to the farm's event stream and answers every request and batch
 * of imagined situations for it; it also reads its request now and then, so a missed message or a
 * restart costs at most one polling interval. Returns a handle that stops it.
 */
export function connect(options: ConnectOptions): { ready: Promise<void>; close(): void } {
  const id = options.id ?? 'longest-plate-first';
  const base = options.url.replace(/\/$/, '');
  const headers = { authorization: `Bearer ${options.token}`, 'content-type': 'application/json' };
  let closed = false;
  let socket: WebSocket | null = null;
  // One answer at a time, so a message and a poll never answer the same request twice at once.
  let queue: Promise<void> = Promise.resolve();
  const later = (work: () => Promise<void>) => {
    queue = queue.then(work).catch((error: unknown) => options.onError(error));
  };

  async function call(method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await fetch(`${base}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status}`);
    return response.status === 204 ? null : response.json();
  }

  async function answerRequest(): Promise<void> {
    const { request } = (await call('GET', '/api/scheduler/request')) as {
      request: { id: string; input: RequestInput } | null;
    };
    if (request === null) return;
    const decisions = answerAll(request.input);
    const { outcomes } = (await call('POST', '/api/scheduler/decisions', {
      requestId: request.id,
      decisions,
    })) as { outcomes: Array<{ printerId: string; outcome: string; reason: string | null }> };
    for (const outcome of outcomes) {
      options.log?.(
        `${outcome.printerId}: ${outcome.outcome}${outcome.reason ? ` (${outcome.reason})` : ''}`,
      );
    }
  }

  async function answerBatch(batchId: string): Promise<void> {
    const { situations } = (await call('GET', `/api/scheduler/imagine/${batchId}`)) as {
      situations: Array<{ key: string; printerId: string; input: RequestInput }>;
    };
    const answers = situations.map((one) => ({ key: one.key, ...pick(one.input, one.printerId) }));
    await call('POST', `/api/scheduler/imagine/${batchId}`, {
      answers: answers.map(({ printerId: _printer, ...answer }) => answer),
    });
  }

  function listen(): void {
    if (closed) return;
    const stream = `${base.replace(/^http/, 'ws')}/api/events`;
    // Node's WebSocket takes headers beside the protocols.
    socket = new WebSocket(stream, { headers } as unknown as string[]);
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as {
        type: string;
        schedulerId?: string;
        batchId?: string;
      };
      if (message.schedulerId !== id) return;
      if (message.type === 'scheduler_request') later(answerRequest);
      if (message.type === 'scheduler_imagine' && message.batchId !== undefined) {
        const batchId = message.batchId;
        later(() => answerBatch(batchId));
      }
    });
    socket.addEventListener('close', () => {
      socket = null;
      if (!closed) setTimeout(listen, 5_000);
    });
  }

  const ready = (async () => {
    await call('PUT', `/api/schedulers/${id}`, {
      name: options.name ?? 'Longest plate first',
      imagines: true,
    });
    listen();
    later(answerRequest);
  })();
  ready.catch((error: unknown) => options.onError(error));
  const poll = setInterval(() => later(answerRequest), options.pollMs ?? 30_000);
  return {
    ready,
    close() {
      closed = true;
      clearInterval(poll);
      socket?.close();
    },
  };
}
