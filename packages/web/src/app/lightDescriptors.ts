import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQueryClient } from '@tanstack/react-query';
import { type Api, ApiError, errorMessage, useApi } from './api.ts';
import { PRINTERS_KEY } from './printers.ts';

/** A light described on a printer model, a printer profile or a printer (`light-descriptors`). */
export type LightDescriptor =
  paths['/api/printer-models/{id}/light-descriptors']['get']['responses'][200]['content']['application/json'][number];
/** How a light is switched. */
export type LightKind = LightDescriptor['kind'];
/** The values a light carries itself; a key left out follows the printer's settings. */
export type LightTuning = LightDescriptor['tuning'];
/** What a printer reports it can switch, for the drop-downs of a light's form. */
export type LightCandidates =
  paths['/api/printers/{id}/light-candidates']['get']['responses'][200]['content']['application/json'];
/** A light that several printers use (`GET /api/shared-lights`). */
export type SharedLight =
  paths['/api/shared-lights']['get']['responses'][200]['content']['application/json'][number];
/** What a shared light is saved with. */
export type SharedLightBody = NonNullable<
  paths['/api/shared-lights']['post']['requestBody']
>['content']['application/json'];

/** The kinds, in the order a form offers them. */
export const LIGHT_KINDS: readonly LightKind[] = [
  'klipper_pin',
  'klipper_led',
  'klipper_macro',
  'moonraker_power',
  'moonraker_wled',
  'wled_http',
];

/** The params each kind carries, in the order its fields show. */
export const KIND_PARAMS: Record<LightKind, readonly string[]> = {
  klipper_pin: ['pin'],
  klipper_led: ['led'],
  klipper_macro: ['onMacro', 'offMacro'],
  moonraker_power: ['device'],
  moonraker_wled: ['strip'],
  wled_http: ['address'],
};

/** Whose lights a block describes. */
export interface LightOwner {
  kind: 'model' | 'profile' | 'printer';
  id: string;
}

/** Whose candidates a form offers: a printer's own, or those of any printer of a model. */
export interface CandidateSource {
  kind: 'model' | 'printer';
  id: string;
}

export function lightDescriptorsKey(owner: LightOwner) {
  return ['light-descriptors', owner.kind, owner.id] as const;
}

export function lightCandidatesKey(source: CandidateSource) {
  return ['light-candidates', source.kind, source.id] as const;
}

export const SHARED_LIGHTS_KEY = ['shared-lights'] as const;

export function lightDescriptorsQuery(api: Api, owner: LightOwner) {
  return queryOptions({
    queryKey: lightDescriptorsKey(owner),
    queryFn: async () => {
      const params = { params: { path: { id: owner.id } } };
      const { data, response } =
        owner.kind === 'model'
          ? await api.GET('/api/printer-models/{id}/light-descriptors', params)
          : owner.kind === 'profile'
            ? await api.GET('/api/printer-profiles/{id}/light-descriptors', params)
            : await api.GET('/api/printers/{id}/light-descriptors', params);
      if (data === undefined) throw new ApiError('GET light descriptors', response.status);
      return data;
    },
  });
}

export function lightCandidatesQuery(api: Api, source: CandidateSource) {
  return queryOptions({
    queryKey: lightCandidatesKey(source),
    // What a printer reports changes only when its configuration does, and asking may reach the printer.
    staleTime: 60_000,
    queryFn: async () => {
      const params = { params: { path: { id: source.id } } };
      const { data, response } =
        source.kind === 'model'
          ? await api.GET('/api/printer-models/{id}/light-candidates', params)
          : await api.GET('/api/printers/{id}/light-candidates', params);
      if (data === undefined) throw new ApiError('GET light candidates', response.status);
      return data;
    },
  });
}

export function sharedLightsQuery(api: Api) {
  return queryOptions({
    queryKey: SHARED_LIGHTS_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/shared-lights');
      if (data === undefined) throw new ApiError('GET shared lights', response.status);
      return data;
    },
  });
}

/** How a save of lights went: done, or what the server said (null when it said nothing usable). */
export type LightSave = { ok: true } | { ok: false; error: string | null; code: string | null };

function refusal(error: unknown): LightSave {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code: unknown }).code)
      : null;
  const own =
    typeof error === 'object' && error !== null && 'error' in error
      ? String((error as { error: unknown }).error)
      : null;
  // A refused address names what is wrong with it, which the stock text does not.
  return { ok: false, code, error: code === 'light_address_refused' ? own : errorMessage(error) };
}

/**
 * Saves lights and tells every screen that shows them: a printer's lights follow from its model,
 * profile and shared lights, so the printers' own light lists are read again.
 */
export function useLightSaves() {
  const api = useApi();
  const queryClient = useQueryClient();
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: PRINTERS_KEY,
      predicate: (query) => query.queryKey[2] === 'lights',
    });
  return {
    /** Replaces the lights described on `owner` with `lights`, as a whole ordered list. */
    async saveDescriptors(owner: LightOwner, lights: LightDescriptor[]): Promise<LightSave> {
      const request = { params: { path: { id: owner.id } }, body: lights };
      const { data, error } =
        owner.kind === 'model'
          ? await api.PUT('/api/printer-models/{id}/light-descriptors', request)
          : owner.kind === 'profile'
            ? await api.PUT('/api/printer-profiles/{id}/light-descriptors', request)
            : await api.PUT('/api/printers/{id}/light-descriptors', request);
      if (data === undefined) return refusal(error);
      queryClient.setQueryData(lightDescriptorsKey(owner), data);
      await refresh();
      return { ok: true };
    },
    /** Adds a shared light, or replaces the one with this id. */
    async saveShared(id: string | null, body: SharedLightBody): Promise<LightSave> {
      const { data, error } =
        id === null
          ? await api.POST('/api/shared-lights', { body })
          : await api.PUT('/api/shared-lights/{id}', { params: { path: { id } }, body });
      if (data === undefined) return refusal(error);
      await queryClient.invalidateQueries({ queryKey: SHARED_LIGHTS_KEY });
      await refresh();
      return { ok: true };
    },
    async deleteShared(id: string): Promise<LightSave> {
      const { response, error } = await api.DELETE('/api/shared-lights/{id}', {
        params: { path: { id } },
      });
      if (!response.ok) return refusal(error);
      await queryClient.invalidateQueries({ queryKey: SHARED_LIGHTS_KEY });
      await refresh();
      return { ok: true };
    },
  };
}
