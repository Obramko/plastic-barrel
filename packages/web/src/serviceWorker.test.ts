import { describe, expect, it, vi } from 'vitest';
import { registerServiceWorker, type WorkerPage } from './serviceWorker.ts';

function worker() {
  const postMessage = vi.fn();
  const registration = { active: { postMessage } } as unknown as ServiceWorkerRegistration;
  return {
    container: { register: vi.fn(async () => registration), ready: Promise.resolve(registration) },
    postMessage,
  };
}

function page(readyState: DocumentReadyState) {
  const listeners: (() => void)[] = [];
  const shown: WorkerPage = {
    document: { readyState },
    addEventListener: (_type, listener) => listeners.push(listener),
    performance: {
      getEntriesByType: () => [
        { name: 'https://farm.cats/assets/FarmPage-mittens.js' },
        { name: 'https://farm.cats/assets/messages-uk-whiskers.json' },
        { name: 'https://farm.cats/assets/FarmPage-mittens.js' },
        { name: 'https://farm.cats/api/printers' },
        { name: 'https://fonts.example/assets/socks.woff2' },
      ],
    },
    location: { origin: 'https://farm.cats' },
  };
  const load = () => {
    for (const listener of listeners) listener();
  };
  return { shown, load };
}

describe('registerServiceWorker', () => {
  it('registers at once when the page finished loading before the app started', async () => {
    const { container, postMessage } = worker();
    registerServiceWorker(container, page('complete').shown);
    expect(container.register).toHaveBeenCalledWith('/sw.js');
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalled());
  });

  it('waits for the page to load otherwise', () => {
    const { container } = worker();
    const { shown, load } = page('interactive');
    registerServiceWorker(container, shown);
    expect(container.register).not.toHaveBeenCalled();
    load();
    expect(container.register).toHaveBeenCalledOnce();
  });

  it("tells the worker which of the app's own assets the page loaded before it took control", async () => {
    const { container, postMessage } = worker();
    registerServiceWorker(container, page('complete').shown);
    await vi.waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith({
        type: 'keep',
        paths: ['/assets/FarmPage-mittens.js', '/assets/messages-uk-whiskers.json'],
      }),
    );
  });
});
