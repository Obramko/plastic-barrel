import { createPlasticBarrelClient, type paths } from '@plastic-barrel/sdk';
import { createContext, useContext } from 'react';

export type Api = ReturnType<typeof createPlasticBarrelClient>;

export type Me = paths['/api/auth/me']['get']['responses'][200]['content']['application/json'];
export type PrinterView =
  paths['/api/printers']['get']['responses'][200]['content']['application/json'][number];
/** A named spot where printers stand: a rack, a table or the floor, with a grid of cells. */
export type Place =
  paths['/api/places']['get']['responses'][200]['content']['application/json'][number];
/** The server's plan for the next visits (`GET /api/visit`); the app shows it and never computes one. */
export type VisitPlan = paths['/api/visit']['get']['responses'][200]['content']['application/json'];
export type Visit = NonNullable<VisitPlan['next']>;
export type SettingsBody =
  paths['/api/settings']['get']['responses'][200]['content']['application/json'];
export type Notification =
  paths['/api/notifications']['get']['responses'][200]['content']['application/json'][number];
/** Where the core reaches a printer (`printers.manage`); the API key itself never leaves the server. */
export type PrinterConnection =
  paths['/api/printers/{id}/connection']['get']['responses'][200]['content']['application/json'];

/** The message of an API error body (`{ error }`), or null when there is none to show. */
export function errorMessage(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const { message, error } = body as { message?: unknown; error?: unknown };
  if (typeof message === 'string') return message;
  return typeof error === 'string' ? error : null;
}

/** A request the server answered with an error status. */
export class ApiError extends Error {
  readonly status: number;

  constructor(request: string, status: number) {
    super(`${request} answered ${status}`);
    this.name = 'ApiError';
    this.status = status;
  }
}

/** Retries left after the first failure; enough to ride out a server restart. */
const QUERY_RETRIES = 3;

/**
 * Whether a failed query is worth another try. A 4xx answer, such as a missing permission, comes
 * back the same, so it is shown at once; network failures and 5xx answers are retried.
 */
export function retryQuery(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
  return failureCount < QUERY_RETRIES;
}

export interface ApiOptions {
  /** Where the server is; the browser's own origin in the app. */
  baseUrl: string;
  fetch?: typeof fetch;
  /** Called when the server answers 401 to anything but a sign-in attempt. */
  onUnauthorized: () => void;
}

/**
 * The typed API client for the app. The browser sends the `pb_session` cookie by itself: requests go
 * to the same origin and fetch's default credentials mode (`same-origin`) includes it.
 */
export function createApi(options: ApiOptions): Api {
  const api = createPlasticBarrelClient(
    options.baseUrl,
    options.fetch === undefined ? {} : { fetch: options.fetch },
  );
  api.use({
    onResponse({ request, response }) {
      if (response.status === 401 && new URL(request.url).pathname !== '/api/auth/login') {
        options.onUnauthorized();
      }
    },
  });
  return api;
}

export const ApiContext = createContext<Api | null>(null);

export function useApi(): Api {
  const api = useContext(ApiContext);
  if (api === null) throw new Error('useApi needs an ApiContext provider');
  return api;
}
