import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterContextProvider,
} from '@tanstack/react-router';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePreloadPage } from './preload.ts';

function routerWithPage(preload: () => Promise<void>) {
  const rootRoute = createRootRoute();
  const page = Object.assign(() => null, { preload });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/printers/$printerId',
        component: page,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    // biome-ignore lint/suspicious/noExplicitAny: a test router is not the app's registered one
    <RouterContextProvider router={router as any}>{children}</RouterContextProvider>
  );
  return wrapper;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('usePreloadPage', () => {
  it("loads a page's code once the browser is idle, not while the screen draws", async () => {
    vi.useFakeTimers();
    const preload = vi.fn(async () => {});
    renderHook(() => usePreloadPage('/printers/$printerId'), { wrapper: routerWithPage(preload) });
    expect(preload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(preload).toHaveBeenCalledTimes(1);
  });

  it('loads nothing when the screen is gone before the browser is idle', async () => {
    vi.useFakeTimers();
    const preload = vi.fn(async () => {});
    const { unmount } = renderHook(() => usePreloadPage('/printers/$printerId'), {
      wrapper: routerWithPage(preload),
    });
    unmount();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(preload).not.toHaveBeenCalled();
  });

  it('keeps quiet when the code does not load, such as offline', async () => {
    vi.useFakeTimers();
    const preload = vi.fn(async () => {
      throw new TypeError('offline');
    });
    renderHook(() => usePreloadPage('/printers/$printerId'), { wrapper: routerWithPage(preload) });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(preload).toHaveBeenCalledTimes(1);
  });
});
