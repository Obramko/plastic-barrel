import type { paths } from '@plastic-barrel/sdk';
import { type QueryClient, queryOptions, useQueryClient } from '@tanstack/react-query';
import { type Api, ApiError } from '../../app/api.ts';

type Ok<P extends keyof paths, M extends 'get' | 'post'> = paths[P][M] extends {
  responses: { 200: { content: { 'application/json': infer T } } };
}
  ? T
  : never;

/** A part with its colours, as `GET /api/parts` lists it. The API calls a colour of a part a role. */
export type Part = Ok<'/api/parts', 'get'>[number];
export type PartColour = Part['roles'][number];
export type Product = Ok<'/api/products', 'get'>[number];
export type BomLine = Product['lines'][number];
export type Margin = BomLine['margin'];
export type Customer = Ok<'/api/customers', 'get'>[number];
export type Plate = Ok<'/api/plates', 'get'>[number];
export type NamedColour = Ok<'/api/named-colours', 'get'>[number];
export type FilamentEffect = Ok<'/api/filament-effects', 'get'>[number];
export type FilamentProfile = Ok<'/api/filament-profiles', 'get'>[number];
export type ProfileLinkSuggestion = Ok<'/api/filament-profiles/link-suggestions', 'get'>[number];
export type SpoolmanFilaments = Ok<'/api/spoolman/filaments', 'get'>;
export type SpoolmanFilament = SpoolmanFilaments['filaments'][number];
export type FilamentDensity = Ok<'/api/spoolman/filament-density', 'get'>['filaments'][number];
export type SpoolList = Ok<'/api/spools', 'get'>;
export type SpoolRow = SpoolList['linked']['spools'][number];
export type Order = Ok<'/api/orders', 'get'>[number];
export type OrderState = Order['state'];
export type OrderForecast = Ok<'/api/orders/forecast', 'get'>[number];
export type RulePreview = Ok<'/api/colour-rules/preview', 'post'>;
export type ColourSuggestions = Ok<'/api/filaments/colour-suggestions', 'post'>;
export type ColourLinkResults = Ok<'/api/filaments/colour-links', 'post'>;
/** A colour rule as an order sends it: one per colour of a part. */
export type ColourRule = NonNullable<
  paths['/api/orders']['post']['requestBody']
>['content']['application/json']['parts'][number]['rules'][number];
export type RuleMode = ColourRule['mode'];

export const PARTS_KEY = ['parts'] as const;
export const PRODUCTS_KEY = ['products'] as const;
export const CUSTOMERS_KEY = ['customers'] as const;
export const PLATES_KEY = ['plates'] as const;
export const NAMED_COLOURS_KEY = ['named-colours'] as const;
export const FILAMENT_EFFECTS_KEY = ['filament-effects'] as const;
export const FILAMENT_PROFILES_KEY = ['filament-profiles'] as const;
/** Under the profiles, since any change of their links moves the proposals. */
export const UNLINKED_PROFILES_KEY = [...FILAMENT_PROFILES_KEY, 'unlinked'] as const;
export const LINK_SUGGESTIONS_KEY = [...FILAMENT_PROFILES_KEY, 'link-suggestions'] as const;
export const SPOOLMAN_FILAMENTS_KEY = ['spoolman-filaments'] as const;
export const FILAMENT_DENSITY_KEY = ['filament-density'] as const;
export const SPOOLS_KEY = ['spools'] as const;
export const ORDERS_KEY = ['orders'] as const;
export const QUEUES_KEY = ['queues'] as const;
/** Under the queues, since any change of a queue moves the forecast; an order change refreshes it too. */
export const ORDERS_FORECAST_KEY = [...QUEUES_KEY, 'orders-forecast'] as const;

async function read<T>(
  request: string,
  call: Promise<{ data?: T; response: Response }>,
): Promise<T> {
  const { data, response } = await call;
  if (data === undefined) throw new ApiError(request, response.status);
  return data;
}

/** Every part, archived ones too; the screens filter. */
export function partsQuery(api: Api) {
  return queryOptions({
    queryKey: PARTS_KEY,
    queryFn: () => read('GET /api/parts', api.GET('/api/parts')),
  });
}

/** The part an id leads to: for one that was merged into another, the part it went into. */
export function partQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: [...PARTS_KEY, id],
    queryFn: () =>
      read('GET /api/parts/{id}', api.GET('/api/parts/{id}', { params: { path: { id } } })),
    retry: false,
  });
}

export function productsQuery(api: Api) {
  return queryOptions({
    queryKey: PRODUCTS_KEY,
    queryFn: () => read('GET /api/products', api.GET('/api/products')),
  });
}

export function customersQuery(api: Api) {
  return queryOptions({
    queryKey: CUSTOMERS_KEY,
    queryFn: () => read('GET /api/customers', api.GET('/api/customers')),
  });
}

/** Puts a customer the server returned into the cached list: a new one at the end, a changed one in place. */
export function putCustomer(queryClient: QueryClient, next: Customer) {
  queryClient.setQueryData<Customer[]>(CUSTOMERS_KEY, (list) =>
    list === undefined
      ? [next]
      : list.some((customer) => customer.id === next.id)
        ? list.map((customer) => (customer.id === next.id ? next : customer))
        : [...list, next],
  );
}

/** Every order with what it needs and has made; the screens filter by state. */
export function ordersQuery(api: Api) {
  return queryOptions({
    queryKey: ORDERS_KEY,
    queryFn: () => read('GET /api/orders', api.GET('/api/orders')),
  });
}

/** When the forecast ends each active order with a deadline, and whether that is late. */
export function ordersForecastQuery(api: Api) {
  return queryOptions({
    queryKey: ORDERS_FORECAST_KEY,
    queryFn: () => read('GET /api/orders/forecast', api.GET('/api/orders/forecast')),
  });
}

/** One order, under the orders key, so an order change refreshes it too. */
export function orderQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: [...ORDERS_KEY, id],
    queryFn: () =>
      read('GET /api/orders/{id}', api.GET('/api/orders/{id}', { params: { path: { id } } })),
  });
}

/** The order's own colour distance and other settings it holds. */
export function orderSettingsQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: [...ORDERS_KEY, id, 'settings'],
    queryFn: () =>
      read(
        'GET /api/orders/{id}/settings',
        api.GET('/api/orders/{id}/settings', { params: { path: { id } } }),
      ),
  });
}

export function platesQuery(api: Api) {
  return queryOptions({
    queryKey: PLATES_KEY,
    queryFn: () => read('GET /api/plates', api.GET('/api/plates')),
  });
}

/** The named colours with the deleted ones, which only give old rules and lists their names. */
export function allNamedColoursQuery(api: Api) {
  return queryOptions({
    queryKey: NAMED_COLOURS_KEY,
    queryFn: () =>
      read(
        'GET /api/named-colours',
        api.GET('/api/named-colours', { params: { query: { includeDeleted: true } } }),
      ),
  });
}

/** The named colours a person can choose and a filament can have. */
export function namedColoursQuery(api: Api) {
  return { ...allNamedColoursQuery(api), select: withoutDeleted<NamedColour> };
}

function withoutDeleted<Entry extends { deleted: boolean }>(list: Entry[]): Entry[] {
  return list.filter((entry) => !entry.deleted);
}

/** The effects with the deleted ones, which only give old rules their names. */
export function allFilamentEffectsQuery(api: Api) {
  return queryOptions({
    queryKey: FILAMENT_EFFECTS_KEY,
    queryFn: () =>
      read(
        'GET /api/filament-effects',
        api.GET('/api/filament-effects', { params: { query: { includeDeleted: true } } }),
      ),
  });
}

/** The farm's effects of filaments, such as matte, with the filaments that have them. */
export function filamentEffectsQuery(api: Api) {
  return { ...allFilamentEffectsQuery(api), select: withoutDeleted<FilamentEffect> };
}

export function filamentProfilesQuery(api: Api) {
  return queryOptions({
    queryKey: FILAMENT_PROFILES_KEY,
    queryFn: () => read('GET /api/filament-profiles', api.GET('/api/filament-profiles')),
  });
}

/** The filament profiles without links that plates in use print with, which hold those plates up. */
export function unlinkedProfilesQuery(api: Api) {
  return queryOptions({
    queryKey: UNLINKED_PROFILES_KEY,
    queryFn: () =>
      read('GET /api/filament-profiles/unlinked', api.GET('/api/filament-profiles/unlinked')),
  });
}

/** The links the farm proposes for the filament profiles that have none. */
export function linkSuggestionsQuery(api: Api) {
  return queryOptions({
    queryKey: LINK_SUGGESTIONS_KEY,
    queryFn: () =>
      read(
        'GET /api/filament-profiles/link-suggestions',
        api.GET('/api/filament-profiles/link-suggestions'),
      ),
  });
}

export interface FilamentSearch {
  search?: string;
  material?: string;
  /** A named colour id, or `none` for filaments without one. */
  colour?: string;
  /** Leaves out the filaments already linked to this filament profile. */
  notLinkedTo?: string;
}

/** The farm's Spoolman filaments, searched and filtered on the server. */
export function spoolmanFilamentsQuery(api: Api, search: FilamentSearch = {}) {
  const query = Object.fromEntries(
    Object.entries(search).filter(([, value]) => value !== undefined && value !== ''),
  );
  return queryOptions({
    queryKey: [...SPOOLMAN_FILAMENTS_KEY, query],
    queryFn: () =>
      read(
        'GET /api/spoolman/filaments',
        api.GET('/api/spoolman/filaments', { params: { query } }),
      ),
  });
}

/** Each Spoolman filament with its density in Spoolman and the one its used-up spools give. */
export function filamentDensityQuery(api: Api) {
  return queryOptions({
    queryKey: FILAMENT_DENSITY_KEY,
    queryFn: () =>
      read('GET /api/spoolman/filament-density', api.GET('/api/spoolman/filament-density')),
  });
}

export interface SpoolSearch {
  /** The filament profile the spool is for; its links put spools first. */
  profileId?: string;
  search?: string;
  /** A material, or empty for every material; left out, it is the profile's. */
  material?: string;
  maker?: string;
  /** A named colour's name. */
  colour?: string;
  state?: 'all' | 'new' | 'started';
  /** A filament id whose unused spools come first ("Spool replaced"). */
  firstOf?: string;
  /** Spools per group. */
  limit?: number;
  /** A paused print run: the list is for the slot its spool goes to. */
  runId?: string;
  /** With `runId`: only spools of filaments linked to the profile. */
  compatibleOnly?: boolean;
  /** With `runId`: only spools the colour rules of the run's orders take. */
  orderColoursOnly?: boolean;
}

/** The farm's spools for the spool picker, searched, filtered and grouped on the server. */
export function spoolsQuery(api: Api, search: SpoolSearch) {
  const query = Object.fromEntries(
    Object.entries(search).filter(([, value]) => value !== undefined),
  ) as SpoolSearch;
  return queryOptions({
    queryKey: [...SPOOLS_KEY, query],
    queryFn: () => read('GET /api/spools', api.GET('/api/spools', { params: { query } })),
  });
}

/** Refreshes what a catalog change may have touched. */
export function useRefreshCatalog() {
  const queryClient = useQueryClient();
  return (...keys: (readonly string[])[]) => {
    for (const queryKey of keys) void queryClient.invalidateQueries({ queryKey });
  };
}
