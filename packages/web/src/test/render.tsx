import { I18nProvider } from '@lingui/react';
import type { Clock } from '@plastic-barrel/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { ApiContext, createApi } from '../app/api.ts';
import { ClockContext } from '../app/clock.ts';
import { LiveContext, type LiveState } from '../app/events.ts';
import { ClearingHost } from '../features/printing/clearing.tsx';
import { i18n } from '../i18n/i18n.ts';
import { fakeFetch } from './fixtures.ts';

export interface RenderOptions {
  fetch?: typeof fetch;
  clock: Clock;
  /** The event stream's state; live by default. */
  live?: LiveState;
  /** A query client to start from, such as one already holding the data a test needs. */
  queryClient?: QueryClient;
}

/** Renders a piece of the signed-in app with its providers and a router around it. */
export function renderInApp(ui: ReactNode, options: RenderOptions) {
  const queryClient =
    options.queryClient ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const api = createApi({
    baseUrl: 'http://localhost',
    fetch: options.fetch ?? fakeFetch(() => ({ status: 404 })),
    onUnauthorized: () => {},
  });
  const router = createRouter({
    // The host sits inside the router, as in the shell: its dialogs link to pages.
    routeTree: createRootRoute({ component: () => <ClearingHost>{ui}</ClearingHost> }),
    history: createMemoryHistory(),
  });
  const result = render(
    <I18nProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <ApiContext value={api}>
          <ClockContext value={options.clock}>
            <LiveContext
              value={options.live ?? { status: 'live', lastMessageAt: options.clock.now() }}
            >
              {/* biome-ignore lint/suspicious/noExplicitAny: a test router outside the app route tree */}
              <RouterProvider router={router as any} />
            </LiveContext>
          </ClockContext>
        </ApiContext>
      </QueryClientProvider>
    </I18nProvider>,
  );
  return { ...result, queryClient, router };
}
