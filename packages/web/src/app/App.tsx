import { I18nProvider } from '@lingui/react';
import { type Clock, systemClock } from '@plastic-barrel/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type RouterHistory, RouterProvider } from '@tanstack/react-router';
import { useState } from 'react';
import { i18n } from '../i18n/i18n.ts';
import { ApiContext, createApi, retryQuery } from './api.ts';
import { ClockContext } from './clock.ts';
import { createAppRouter } from './router.tsx';
import { ME_KEY, signedOut } from './session.ts';

export interface AppProps {
  baseUrl?: string;
  fetch?: typeof fetch;
  history?: RouterHistory;
  clock?: Clock;
}

export function App({ baseUrl = location.origin, fetch, history, clock = systemClock }: AppProps) {
  const [state] = useState(() => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { staleTime: 10_000, refetchOnWindowFocus: false, retry: retryQuery },
      },
    });
    const api = createApi({
      baseUrl,
      ...(fetch === undefined ? {} : { fetch }),
      onUnauthorized: () => signedOut(queryClient),
      // A refusal may mean someone took a permission away; asking who we are hides what now fails.
      onForbidden: () => void queryClient.invalidateQueries({ queryKey: ME_KEY }),
    });
    return { queryClient, api, router: createAppRouter(history) };
  });

  return (
    <I18nProvider i18n={i18n}>
      <QueryClientProvider client={state.queryClient}>
        <ApiContext value={state.api}>
          <ClockContext value={clock}>
            <RouterProvider router={state.router} />
          </ClockContext>
        </ApiContext>
      </QueryClientProvider>
    </I18nProvider>
  );
}
