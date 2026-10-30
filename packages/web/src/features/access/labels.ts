import { useLingui } from '@lingui/react';
import {
  BUILTIN_ROLES,
  LANGUAGES,
  type Labels,
  type Language,
  roleLabel,
} from '@plastic-barrel/core';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { useSettings } from '../../app/settings.ts';
import { type Role, rolesQuery } from './queries.ts';

function toLanguage(value: string | undefined): Language {
  return LANGUAGES.find((language) => language === value) ?? 'en';
}

/** The language of the screen: Lingui's active locale, English when it is not one the core knows. */
export function useViewerLanguage(): Language {
  return toLanguage(useLingui().i18n.locale);
}

/** The farm's language, the second choice for a text; English until the settings arrive. */
export function useFarmLanguage(): Language {
  return toLanguage(useSettings().data?.farm.language);
}

/**
 * The name to show for a role: the stored label, then the built-in one, in the viewer's language and
 * then the farm's; the machine name when there is neither.
 */
export function useRoleLabel(): (role: { name: string; labels: Labels }) => string {
  const viewer = useViewerLanguage();
  const farm = useFarmLanguage();
  return (role) => roleLabel(role, viewer, farm);
}

/** Built-in roles first in the order of the constant, then the others by the label shown. */
export function sortRoles(roles: readonly Role[], label: (role: Role) => string): Role[] {
  const rank = (role: Role) => {
    const index = role.builtin ? BUILTIN_ROLES.findIndex((item) => item.name === role.name) : -1;
    return index === -1 ? BUILTIN_ROLES.length : index;
  };
  return [...roles].sort(
    (a, b) => rank(a) - rank(b) || label(a).localeCompare(label(b)) || a.name.localeCompare(b.name),
  );
}

/** `GET /api/roles` in display order; either `users.manage` or `roles.manage` may read it. */
export function useRoles(options: { enabled?: boolean } = {}) {
  const label = useRoleLabel();
  return useQuery({
    ...rolesQuery(useApi()),
    enabled: options.enabled ?? true,
    select: (roles) => sortRoles(roles, label),
  });
}
