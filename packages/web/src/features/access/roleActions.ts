import { useLingui } from '@lingui/react/macro';
import type { Labels } from '@plastic-barrel/core';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { errorMessage, useApi } from '../../app/api.ts';
import { ME_KEY } from '../../app/session.ts';
import { ROLES_KEY, type Role, USERS_KEY } from './queries.ts';

/** Puts a role the server returned into the cached list, replacing the one with its name. */
function putRole(queryClient: QueryClient, role: Role): void {
  queryClient.setQueryData<Role[]>(ROLES_KEY, (roles) => {
    if (roles === undefined) return roles;
    const known = roles.some((item) => item.name === role.name);
    return known ? roles.map((item) => (item.name === role.name ? role : item)) : [...roles, role];
  });
}

/** Roles, users and the signed-in user all follow from a change to a role. */
function refreshAccess(queryClient: QueryClient): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ROLES_KEY }),
    queryClient.invalidateQueries({ queryKey: USERS_KEY }),
    queryClient.invalidateQueries({ queryKey: ME_KEY }),
  ]);
}

/** What a save changes: the labels or the permissions, never both, so one cannot undo the other. */
export type RoleChange = { labels: Labels } | { permissions: string[] };

/** Creates a role with its labels. The server's refusal comes back as a message, success as null. */
export function useCreateRole() {
  const api = useApi();
  const queryClient = useQueryClient();
  const { t } = useLingui();
  return async (name: string, labels: Labels): Promise<string | null> => {
    try {
      const { data, error } = await api.POST('/api/roles', { body: { name, labels } });
      if (data === undefined) return errorMessage(error) ?? t`The server did not save the role.`;
      putRole(queryClient, data);
      return null;
    } catch {
      return t`Could not reach the server. Try again in a moment.`;
    }
  };
}

/** Saves a change to a role that exists. The server's refusal comes back as a message, success as null. */
export function useSaveRole() {
  const api = useApi();
  const queryClient = useQueryClient();
  const { t } = useLingui();
  return async (name: string, change: RoleChange): Promise<string | null> => {
    try {
      const { data, error } = await api.PUT('/api/roles/{name}', {
        params: { path: { name } },
        // A permission a newer server reports is passed back as it came.
        body:
          'labels' in change
            ? { labels: change.labels }
            : { permissions: [...change.permissions].sort() },
      });
      if (data === undefined) return errorMessage(error) ?? t`The server did not save the role.`;
      putRole(queryClient, data);
      // Users' permissions and maybe our own follow from their roles.
      void queryClient.invalidateQueries({ queryKey: USERS_KEY });
      void queryClient.invalidateQueries({ queryKey: ME_KEY });
      return null;
    } catch {
      return t`Could not reach the server. Try again in a moment.`;
    }
  };
}

/** Deletes a role; resolves to the server's refusal, or null once roles and users are fresh. */
export function useDeleteRole(): (role: Role) => Promise<string | null> {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  return async (role) => {
    const { response, error: failure } = await api.DELETE('/api/roles/{name}', {
      params: { path: { name: role.name } },
    });
    if (!response.ok) return errorMessage(failure) ?? t`The server did not delete the role.`;
    await refreshAccess(queryClient);
    return null;
  };
}

/**
 * Brings a built-in role back to the defaults of the running version, whether it was deleted or
 * changed. Resolves to the server's refusal, or null once roles and users are fresh.
 */
export function useRestoreRole(): (name: string) => Promise<string | null> {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  return async (name) => {
    try {
      const { data, error } = await api.POST('/api/roles/{name}/restore', {
        params: { path: { name } },
      });
      if (data === undefined) return errorMessage(error) ?? t`The server did not restore the role.`;
      putRole(queryClient, data);
      await refreshAccess(queryClient);
      return null;
    } catch {
      return t`Could not reach the server. Try again in a moment.`;
    }
  };
}
