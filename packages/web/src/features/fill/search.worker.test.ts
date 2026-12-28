import type { SearchTask } from '@plastic-barrel/fill';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@plastic-barrel/nest/sparrow.wasm?url', () => ({ default: '/sparrow.wasm' }));
vi.mock('@plastic-barrel/fill', () => ({
  *layouts() {
    yield { kind: 'layout', sets: 1, placements: [] };
    throw new Error('the layout module stopped');
  },
}));
afterEach(() => vi.unstubAllGlobals());

it('tells the page when a search breaks off, after the beds it found', async () => {
  // A worker's rejected promise never reaches `onerror` of the page; a reported error does.
  const worker = { onmessage: null as unknown, postMessage: vi.fn() };
  const reportError = vi.fn();
  vi.stubGlobal('self', worker);
  vi.stubGlobal('reportError', reportError);
  await import('./search.worker.ts');
  await (worker.onmessage as (event: { data: Partial<SearchTask> }) => Promise<void>)({
    data: { upTo: 0 },
  });
  expect(worker.postMessage).toHaveBeenCalledTimes(1);
  expect(reportError).toHaveBeenCalledWith(new Error('the layout module stopped'));
});
