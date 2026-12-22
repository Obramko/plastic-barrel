import { INCLUDED_VIEWS } from '@plastic-barrel/core';
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { type Api, ApiError, type Me, useApi } from './api.ts';

export const ME_KEY = ['me'] as const;
const PROVIDERS_KEY = ['sign-in-providers'] as const;

/** Thrown by `signIn` while sign-in is locked after too many failed attempts. */
export class TooManyAttemptsError extends Error {
  readonly retryAfterSec: number;

  constructor(retryAfterSec: number) {
    super(`Too many failed sign-in attempts; try again in ${retryAfterSec} s`);
    this.name = 'TooManyAttemptsError';
    this.retryAfterSec = retryAfterSec;
  }
}

/** Thrown by `signIn` when the username or password is wrong. */
export class WrongCredentialsError extends Error {
  constructor() {
    super('Wrong username or password');
    this.name = 'WrongCredentialsError';
  }
}

/** The signed-in user, or null when nobody is signed in. Network failures stay errors. */
async function fetchMe(api: Api): Promise<Me | null> {
  const { data, response } = await api.GET('/api/auth/me');
  if (response.status === 401) return null;
  if (data === undefined) throw new ApiError('GET /api/auth/me', response.status);
  return data;
}

export function useMe() {
  const api = useApi();
  return useQuery({
    queryKey: ME_KEY,
    queryFn: () => fetchMe(api),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/**
 * Which ways of signing in the farm offers besides the password (`GET /api/auth/providers`). A server
 * that does not answer offers none, so the page never shows a button that would fail.
 */
export function useSignInProviders() {
  const api = useApi();
  return useQuery({
    queryKey: PROVIDERS_KEY,
    queryFn: async () => {
      const { data } = await api.GET('/api/auth/providers');
      return data ?? { google: false, passkeys: null };
    },
    retry: false,
    staleTime: 60_000,
  });
}

/** Forgets everything the signed-in user could see, and shows the sign-in page. */
export function signedOut(queryClient: QueryClient): void {
  queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== ME_KEY[0] });
  queryClient.setQueryData(ME_KEY, null);
}

export function useSignIn() {
  const api = useApi();
  const queryClient = useQueryClient();
  return async (username: string, password: string): Promise<void> => {
    const { data, error, response } = await api.POST('/api/auth/login', {
      body: { username, password },
    });
    if (response.status === 401) throw new WrongCredentialsError();
    if (response.status === 429) {
      const header = Number(response.headers.get('retry-after'));
      const seconds =
        error !== undefined && 'retryAfterSec' in error ? error.retryAfterSec : header;
      throw new TooManyAttemptsError(Number.isFinite(seconds) && seconds > 0 ? seconds : 60);
    }
    if (data === undefined) throw new ApiError('POST /api/auth/login', response.status);
    queryClient.setQueryData(ME_KEY, data);
  };
}

export function useSignOut() {
  const api = useApi();
  const queryClient = useQueryClient();
  return async (): Promise<void> => {
    try {
      await api.POST('/api/auth/logout');
    } finally {
      signedOut(queryClient);
      // The next person on this device must not see the farm's notifications of this one.
      if ('serviceWorker' in navigator) {
        void import('../features/push/browser.ts').then((push) => push.leave()).catch(() => {});
      }
    }
  };
}

/**
 * Whether the user holds a permission. The server enforces it; the UI only hides what would fail. A
 * permission that changes a production page also shows it (spec 6.2c), as on the server.
 */
export function can(me: Me, permission: string): boolean {
  return me.permissions.some((held) => held === permission || INCLUDED_VIEWS[held] === permission);
}

/**
 * Whether the user may open Printer models: to manage them, or, read-only, to set up their own slicer
 * addresses there (personal slicer addresses), which takes reading printers too.
 */
export function canSeePrinterModels(me: Me): boolean {
  return can(me, 'printers.manage') || (can(me, 'files.upload') && can(me, 'printers.view'));
}
