import type { paths } from '@plastic-barrel/sdk';
import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from './api.ts';

/** A location as `GET /api/locations` answers. */
export type LocationView =
  paths['/api/locations']['get']['responses'][200]['content']['application/json'][number];
/** A power source with where it is set and who draws from it, as `GET /api/power-sources` answers. */
export type PowerSourceView =
  paths['/api/power-sources']['get']['responses'][200]['content']['application/json'][number];
/** A weekly stretch: an ISO weekday and two local times; `to` at or before `from` ends the next day. */
export type WeeklyStretch =
  paths['/api/locations/{id}/hours']['get']['responses'][200]['content']['application/json']['weekly'][number];
/** A break that repeats every week, such as lunch: ISO weekdays and two local times on one day. */
export type WeeklyBreak =
  paths['/api/locations/{id}/hours']['get']['responses'][200]['content']['application/json']['breaks'][number];
/** A location's working hours: its week and the days where someone only may be there. */
export type LocationHours =
  paths['/api/locations/{id}/hours']['get']['responses'][200]['content']['application/json'];
/** A week: its stretches and the breaks inside them. */
export type WeekSchedule = Omit<LocationHours, 'assumedDays'>;
/** A date exception of a person or of a location's staffed hours. */
export type ScheduleException =
  paths['/api/schedules/exceptions']['get']['responses'][200]['content']['application/json'][number];

export const LOCATIONS_KEY = ['locations'] as const;
export const POWER_SOURCES_KEY = ['power-sources'] as const;

export function locationsQuery(api: Api) {
  return queryOptions({
    queryKey: LOCATIONS_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/locations');
      if (data === undefined) throw new ApiError('GET /api/locations', response.status);
      return data;
    },
  });
}

/** A location's own settings, with the farm's values and what applies. */
export function locationSettingsQuery(api: Api, locationId: string) {
  return queryOptions({
    queryKey: [...LOCATIONS_KEY, locationId, 'settings'],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/settings/location/{id}', {
        params: { path: { id: locationId } },
      });
      if (data === undefined) {
        throw new ApiError('GET /api/settings/location/{id}', response.status);
      }
      return data;
    },
  });
}

export function powerSourcesQuery(api: Api) {
  return queryOptions({
    queryKey: POWER_SOURCES_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/power-sources');
      if (data === undefined) throw new ApiError('GET /api/power-sources', response.status);
      return data;
    },
  });
}

export function hoursKey(locationId: string) {
  return [...LOCATIONS_KEY, locationId, 'hours'] as const;
}

export function hoursQuery(api: Api, locationId: string) {
  return queryOptions({
    queryKey: hoursKey(locationId),
    queryFn: async () => {
      const { data, response } = await api.GET('/api/locations/{id}/hours', {
        params: { path: { id: locationId } },
      });
      if (data === undefined) throw new ApiError('GET /api/locations/:id/hours', response.status);
      return data;
    },
  });
}

export const EXCEPTIONS_KEY = ['schedule-exceptions'] as const;

/** The exceptions at a location on the local dates from `from` to `to`, both inclusive. */
export function exceptionsQuery(api: Api, locationId: string, from: string, to: string) {
  return queryOptions({
    queryKey: [...EXCEPTIONS_KEY, locationId, from, to] as const,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/schedules/exceptions', {
        params: { query: { locationId, from, to } },
      });
      if (data === undefined) throw new ApiError('GET /api/schedules/exceptions', response.status);
      return data;
    },
  });
}
