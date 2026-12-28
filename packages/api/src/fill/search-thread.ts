import { parentPort, workerData } from 'node:worker_threads';
import { layouts, type SearchTask, type WasmModule } from '@plastic-barrel/fill';

/** One search in a thread of the child, so that it can be ended at once (fill the plate design 3). */
const { task, module } = workerData as { task: SearchTask; module: WasmModule };
for (const event of layouts(task, module, () => performance.now())) parentPort?.postMessage(event);
