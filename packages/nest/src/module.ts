import type { Placement, Point } from './types.ts';
import { start, type WasmModule } from './wasm.ts';

/** What `sparrow.wasm` reads and writes; `rust/README.md` has the meaning of every field. */
export interface Request {
  items: { outline: readonly Point[]; count: number }[];
  width: number | null;
  height: number;
  spacing: number;
  rotations: readonly number[] | null;
  seconds: number;
  seed: number;
}

export interface Answer {
  width: number | null;
  placements: Placement[];
}

/** Milliseconds that only grow, such as `performance.now()`. */
export type Clock = () => number;

/**
 * Starts the module for one attempt and waits for its answer, so it belongs in a worker. The module is a WASI command
 * and needs only the few calls below: no files, no network.
 */
export function attempt(module: WasmModule, request: Request, clock: Clock): Answer {
  const input = new TextEncoder().encode(JSON.stringify(request));
  let read = 0;
  const written: Record<number, string> = { 1: '', 2: '' };
  const decoders: Record<number, InstanceType<typeof TextDecoder>> = { 1: new TextDecoder(), 2: new TextDecoder() };
  let memory: { buffer: ArrayBuffer };
  const view = () => new DataView(memory.buffer);

  /** Runs over the buffers of a call and stores how many bytes were handled. */
  const buffers = (list: number, count: number, total: number, handle: (buffer: Uint8Array) => number) => {
    let bytes = 0;
    for (let i = 0; i < count; i++) {
      const start = view().getUint32(list + 8 * i, true);
      const length = view().getUint32(list + 8 * i + 4, true);
      bytes += handle(new Uint8Array(memory.buffer, start, length));
    }
    view().setUint32(total, bytes, true);
    return 0;
  };

  const calls = {
    fd_read: (_file: number, list: number, count: number, total: number) =>
      buffers(list, count, total, (buffer) => {
        const part = input.subarray(read, read + buffer.length);
        buffer.set(part);
        read += part.length;
        return part.length;
      }),
    fd_write: (file: number, list: number, count: number, total: number) =>
      buffers(list, count, total, (buffer) => {
        written[file] += decoders[file]!.decode(buffer, { stream: true });
        return buffer.length;
      }),
    clock_time_get: (_clock: number, _precision: bigint, time: number) => {
      view().setBigUint64(time, BigInt(Math.round(clock() * 1e6)), true);
      return 0;
    },
    // Only the hash maps of the standard library ask for it, and a layout has to follow from its seed.
    random_get: (start: number, length: number) => {
      new Uint8Array(memory.buffer, start, length).fill(0);
      return 0;
    },
    environ_sizes_get: (count: number, size: number) => {
      view().setUint32(count, 0, true);
      view().setUint32(size, 0, true);
      return 0;
    },
    environ_get: () => 0,
    sched_yield: () => 0,
    proc_exit: (code: number) => {
      throw new Error(`the layout module ended with ${code}: ${written[2]}`);
    },
  };

  const exports = start(module, { wasi_snapshot_preview1: calls });
  memory = exports.memory as typeof memory;
  try {
    (exports._start as () => void)();
  } catch (error) {
    throw new Error(`the layout module stopped: ${written[2] || error}`, { cause: error });
  }
  const answer = JSON.parse(written[1]!) as Answer | { error: string };
  if ('error' in answer) throw new Error(answer.error);
  return answer;
}
