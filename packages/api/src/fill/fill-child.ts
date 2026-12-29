/**
 * The process that fills beds for the server (fill the plate design 3). `child-process.ts` starts it
 * at the lowest priority and speaks with it. It knows no secret and never opens the database.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import {
  bareId,
  type Opened,
  Projects,
  type SearchEvent,
  type SearchTask,
  type VersionSettings,
  type WasmModule,
} from '@plastic-barrel/fill';
import type { Ask, ServerTask, SettingsAnswer, SourceAnswer, Tell } from './child-messages.ts';

// When the machine runs out of memory the kernel takes this process, never the one that prints.
await writeFile('/proc/self/oom_score_adj', '1000').catch(() => {});

/** TypeScript has it only with the DOM, which a server lacks. */
const { WebAssembly } = globalThis as unknown as {
  WebAssembly: { compile(bytes: Uint8Array): Promise<WasmModule> };
};
const module = await WebAssembly.compile(
  await readFile(new URL(import.meta.resolve('platenest/sparrow.wasm'))),
);
const projects = new Projects();
const settings = new Map<string, VersionSettings>();
const threads = new Map<number, Worker>();
let heights: number[] = [];

const tell = (message: Tell) => process.send?.(message);

function kept<T, U>(opened: Opened<T>, keep: (value: T) => U): Opened<U> {
  return opened.ok ? { ok: true, value: keep(opened.value) } : opened;
}

async function answer(ask: Exclude<Ask, { kind: 'search' | 'stop' }>): Promise<unknown> {
  switch (ask.kind) {
    case 'source':
      return kept(
        projects.openSource(ask.versionId, await readFile(ask.path), ask.plate),
        (source): { parts: number } => {
          heights = source.parts.map(({ height }) => height);
          settings.set(ask.versionId, source);
          return { parts: heights.length };
        },
      ) satisfies SourceAnswer;
    case 'settings':
      return kept(
        projects.openSettings(ask.versionId, await readFile(ask.path), ask.plate),
        (value) => {
          settings.set(ask.versionId, value);
          return null;
        },
      ) satisfies SettingsAnswer;
    case 'bare':
      settings.set(bareId(ask.printer), projects.openBare(ask.printer));
      return null;
    case 'write': {
      const [file] = projects.write([ask.request]);
      await writeFile(ask.path, (file as { bytes: Uint8Array }).bytes);
      return null;
    }
  }
}

function taskOf({ versionId, items, ...rest }: ServerTask): SearchTask {
  const own = settings.get(versionId);
  if (own === undefined) throw new Error(`the settings of version ${versionId} are not open`);
  return {
    ...rest,
    settings: own.settings,
    items: items.map(({ part, count }) => {
      const { footprint, filaments } = own.parts[part] as VersionSettings['parts'][number];
      return { outline: footprint, height: heights[part] as number, filaments, count };
    }),
  };
}

function search(id: number, task: SearchTask) {
  const thread = new Worker(new URL('./search-thread.ts', import.meta.url), {
    workerData: { task, module },
    resourceLimits: { maxOldGenerationSizeMb: 512 },
  });
  threads.set(id, thread);
  thread.on('message', (event: SearchEvent) => tell({ id, event }));
  thread.on('error', (error) => tell({ id, error: String(error) }));
  thread.on('exit', () => threads.delete(id));
}

process.on('message', async (ask: Ask) => {
  try {
    if (ask.kind === 'stop') await threads.get(ask.id)?.terminate();
    else if (ask.kind === 'search') search(ask.id, taskOf(ask.task));
    else tell({ id: ask.id, value: await answer(ask) });
  } catch (error) {
    tell({ id: ask.id, error: String(error) });
  }
});
// The server is gone.
process.on('disconnect', () => process.exit());
