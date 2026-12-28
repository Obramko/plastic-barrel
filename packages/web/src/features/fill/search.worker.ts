import { layouts, type SearchTask } from '@plastic-barrel/fill';
import moduleUrl from '@plastic-barrel/nest/sparrow.wasm?url';

/** The denser search; null where the browser cannot run it, and the rest still works. */
async function sparrow(): Promise<WebAssembly.Module | null> {
  try {
    const response = await fetch(moduleUrl);
    return response.ok ? await WebAssembly.compile(await response.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

self.onmessage = async ({ data }: MessageEvent<SearchTask>) => {
  try {
    const module = data.upTo > 0 ? await sparrow() : null;
    for (const event of layouts(data, module, () => performance.now())) self.postMessage(event);
  } catch (error) {
    // A rejected promise stays in the worker; a reported error reaches `onerror` of the page.
    reportError(error);
  }
};
