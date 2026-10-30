import { BUILTIN_ROLES } from '@plastic-barrel/core';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from '../../app/api.ts';

export type User =
  paths['/api/users']['get']['responses'][200]['content']['application/json'][number];
export type Role =
  paths['/api/roles']['get']['responses'][200]['content']['application/json'][number];

/** A core permission name, as API tokens take them. */
export type PermissionName =
  paths['/api/tokens']['post']['requestBody']['content']['application/json']['permissions'][number];

export const USERS_KEY = ['users'] as const;
export const ROLES_KEY = ['roles'] as const;

export function usersQuery(api: Api) {
  return queryOptions({
    queryKey: USERS_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/users');
      if (data === undefined) throw new ApiError('GET /api/users', response.status);
      return data;
    },
  });
}

/** Built-in roles first in the order of the constant, then the others by machine name. */
export function rolesQuery(api: Api) {
  return queryOptions({
    queryKey: ROLES_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/roles');
      if (data === undefined) throw new ApiError('GET /api/roles', response.status);
      const order = BUILTIN_ROLES.map((role) => role.name);
      const rank = (role: Role) =>
        role.builtin && order.includes(role.name) ? order.indexOf(role.name) : order.length;
      return [...data].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    },
  });
}

export type PermissionInfo =
  paths['/api/permissions']['get']['responses'][200]['content']['application/json'][number];

export const PERMISSIONS_KEY = ['permissions'] as const;

/** Every permission the server knows with the texts extensions gave it (empty for the core ones). */
export function permissionsQuery(api: Api) {
  return queryOptions({
    queryKey: PERMISSIONS_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/permissions');
      if (data === undefined) throw new ApiError('GET /api/permissions', response.status);
      return data;
    },
  });
}
