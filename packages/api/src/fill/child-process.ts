import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { BarePrinter, ProjectRequest, SearchEvent, StartSearch } from '@plastic-barrel/fill';
import type { Ask, ServerSearch, SettingsAnswer, SourceAnswer, Tell } from './child-messages.ts';

/** Why the child ended before it was done. */
export type ChildFault = 'memory' | 'silent' | 'died';

export class ChildEndedError extends Error {
  readonly fault: ChildFault;

  constructor(fault: ChildFault) {
    super(`the process that fills beds ended: ${fault}`);
    this.fault = fault;
  }
}

/** The process that fills beds, as the server speaks with it. Paths are files it reads or writes. */
export interface FillChild {
  openSource(versionId: string, path: string, plate: number): Promise<SourceAnswer>;
  /** `plate` is the number of the version's own plate there, null when it is not known. */
  openSettings(versionId: string, path: string, plate: number | null): Promise<SettingsAnswer>;
  /** For a printer without settings, known by its `bareId`. */
  openBare(printer: BarePrinter): Promise<void>;
  write(request: ProjectRequest, path: string): Promise<void>;
  search: StartSearch<ServerSearch>;
  close(): void;
}

export interface ChildOptions {
  /** The most memory it may take. */
  maxMiB?: number;
  /** It is ended after this long without a word while something is asked of it. */
  silentMs?: number;
  /** How often its memory is looked at. */
  checkMs?: number;
  /** It ended by itself or was ended for a fault; called before the calls in flight fail. */
  onFault?: (fault: ChildFault, detail: string) => void;
  /** One search broke off; the process goes on. */
  onSearchError?: (message: string) => void;
}

const MIB = 1024;
const SCRIPT = fileURLToPath(new URL('./fill-child.ts', import.meta.url));

/** The memory a process takes, in MiB; null where the system does not say. */
async function memoryOf(pid: number): Promise<number | null> {
  const status = await readFile(`/proc/${pid}/status`, 'utf8').catch(() => '');
  const kib = /^VmRSS:\s+(\d+) kB$/m.exec(status)?.[1];
  return kib === undefined ? null : Number(kib) / MIB;
}

/**
 * Starts the process at the lowest priority: it computes only while the server has nothing to do.
 * `nice` starts it, because a priority set later would miss the threads it already has.
 */
export function startFillChild({
  maxMiB = 1024,
  silentMs = 5 * 60_000,
  checkMs = 1000,
  onFault,
  onSearchError,
}: ChildOptions = {}): FillChild & { pid: number | undefined } {
  const child = spawn(
    'nice',
    ['-n', '19', process.execPath, `--max-old-space-size=${maxMiB}`, SCRIPT],
    {
      // Nothing of the server's environment, which holds the database's address and the secret key.
      env: { PATH: process.env.PATH },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    },
  );
  const calls = new Map<
    number,
    { resolve: (value: never) => void; reject: (error: Error) => void }
  >();
  const searches = new Map<number, { on: (event: SearchEvent) => void; failed: () => void }>();
  let last = 0;
  let over = false;
  let stderr = '';
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-4000);
  });

  let spoke = performance.now();
  const watch = setInterval(async () => {
    if (calls.size + searches.size === 0) spoke = performance.now();
    if (performance.now() - spoke > silentMs) return end('silent');
    const used = child.pid === undefined ? null : await memoryOf(child.pid);
    if (used !== null && used > maxMiB) end('memory');
  }, checkMs);
  watch.unref();

  function close() {
    over = true;
    clearInterval(watch);
    child.kill('SIGKILL');
  }

  function end(fault: ChildFault) {
    if (over) return;
    close();
    onFault?.(fault, stderr);
    for (const { reject } of calls.values()) reject(new ChildEndedError(fault));
    calls.clear();
    const failed = [...searches.values()];
    searches.clear();
    for (const search of failed) search.failed();
  }

  child.on('error', (error) => {
    stderr += String(error);
    end('died');
  });
  // V8 ends a process that reaches the limit of its heap with this message.
  child.on('close', () => end(/heap out of memory|heap limit/i.test(stderr) ? 'memory' : 'died'));
  child.on('message', (message: Tell) => {
    spoke = performance.now();
    const call = calls.get(message.id);
    const search = searches.get(message.id);
    if ('event' in message) {
      const { kind } = message.event;
      if (kind === 'end' || kind === 'refused') searches.delete(message.id);
      search?.on(message.event);
      return;
    }
    calls.delete(message.id);
    searches.delete(message.id);
    if ('value' in message) call?.resolve(message.value as never);
    else {
      call?.reject(new Error(message.error));
      if (search !== undefined) onSearchError?.(message.error);
      search?.failed();
    }
  });

  const send = (ask: Ask) => {
    if (!over && child.connected) child.send(ask, () => {});
  };
  const call = <T>(ask: (id: number) => Ask) =>
    new Promise<T>((resolve, reject) => {
      if (over) return reject(new ChildEndedError('died'));
      last += 1;
      calls.set(last, { resolve, reject });
      send(ask(last));
    });

  return {
    pid: child.pid,
    openSource: (versionId, path, plate) =>
      call((id) => ({ id, kind: 'source', versionId, path, plate })),
    openSettings: (versionId, path, plate) =>
      call((id) => ({ id, kind: 'settings', versionId, path, plate })),
    openBare: (printer) => call((id) => ({ id, kind: 'bare', printer })),
    write: (request, path) => call((id) => ({ id, kind: 'write', request, path })),
    search(task, on, failed) {
      // Whoever starts the search first keeps what ends it.
      if (over) {
        queueMicrotask(failed);
        return () => {};
      }
      last += 1;
      const id = last;
      searches.set(id, { on, failed });
      send({ id, kind: 'search', task });
      return () => {
        searches.delete(id);
        send({ id, kind: 'stop' });
      };
    },
    close,
  };
}
