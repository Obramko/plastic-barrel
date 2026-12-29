import type {
  BarePrinter,
  Opened,
  ProjectFile,
  ProjectRequest,
  SearchEvent,
  SearchTask,
  Source,
  VersionSettings,
} from '@plastic-barrel/fill';
import type { ProjectCall } from './project.worker.ts';

export interface Written {
  files: ProjectFile[];
  /** All of them in one archive; null for a single one. */
  archive: Uint8Array<ArrayBuffer> | null;
}

/** The heavy work of the page, kept off its thread. */
export interface Engine {
  openSource(versionId: string, file: Uint8Array, plate: number): Promise<Opened<Source>>;
  openSettings(
    versionId: string,
    file: Uint8Array,
    plate: number | null,
  ): Promise<Opened<VersionSettings>>;
  /** For a printer without settings, known by its `bareId`. */
  openBare(printer: BarePrinter): Promise<VersionSettings>;
  write(requests: ProjectRequest[]): Promise<Written>;
  /** Puts files that the server wrote in one archive. */
  archive(files: ProjectFile[]): Promise<Uint8Array<ArrayBuffer>>;
  /** Starts a search; `failed` when it broke off. What it gives back ends it at once. */
  search(task: SearchTask, on: (event: SearchEvent) => void, failed: () => void): () => void;
  close(): void;
}

/** One worker holds the projects, and every search gets a worker of its own, so it can be ended. */
export function createEngine(): Engine {
  const worker = new Worker(new URL('./project.worker.ts', import.meta.url), { type: 'module' });
  const waiting = new Map<
    number,
    { resolve: (value: never) => void; reject: (error: Error) => void }
  >();
  let last = 0;
  worker.onmessage = ({ data }: MessageEvent<{ id: number; value: never; error?: string }>) => {
    const call = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error === undefined) call?.resolve(data.value);
    else call?.reject(new Error(data.error));
  };
  worker.onerror = () => {
    for (const call of waiting.values()) call.reject(new Error('the worker broke off'));
    waiting.clear();
  };
  const ask = <T>(call: ProjectCall) =>
    new Promise<T>((resolve, reject) => {
      last += 1;
      waiting.set(last, { resolve, reject });
      worker.postMessage({ id: last, call });
    });
  return {
    openSource: (versionId, file, plate) => ask({ kind: 'source', versionId, file, plate }),
    openSettings: (versionId, file, plate) => ask({ kind: 'settings', versionId, file, plate }),
    openBare: (printer) => ask({ kind: 'bare', printer }),
    write: (requests) => ask({ kind: 'write', requests }),
    archive: (files) => ask({ kind: 'archive', files }),
    search(task, on, failed) {
      const search = new Worker(new URL('./search.worker.ts', import.meta.url), { type: 'module' });
      search.onmessage = ({ data }: MessageEvent<SearchEvent>) => {
        if (data.kind === 'end' || data.kind === 'refused') search.terminate();
        on(data);
      };
      search.onerror = () => {
        search.terminate();
        failed();
      };
      search.postMessage(task);
      return () => search.terminate();
    },
    close: () => worker.terminate(),
  };
}
