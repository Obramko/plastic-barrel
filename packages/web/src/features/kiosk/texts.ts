import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { useRoleLabel } from '../access/labels.ts';
import { rolesQuery } from '../access/queries.ts';
import type { Kiosk } from './queries.ts';

/** The two kinds of kiosk in words (kiosk design, section 2). */
export function useKindTexts(): Record<Kiosk['kind'], { label: string; hint: string }> {
  const { t } = useLingui();
  return {
    touch: {
      label: t`Touch screen`,
      hint: t`Big buttons: clear plates, mark checks, change modes`,
    },
    board: {
      label: t`Display board`,
      hint: t`Overview and places on one screen, nothing to press`,
    },
  };
}

/** "Touch screen · Kiosk": a kiosk's kind and its roles, by their labels while the roles are known. */
export function useKioskSummary(): (kiosk: Pick<Kiosk, 'kind' | 'roles'>) => string {
  const kinds = useKindTexts();
  const roleLabel = useRoleLabel();
  const roles = useQuery(rolesQuery(useApi())).data;
  return (kiosk) => {
    const names = kiosk.roles.map((name) => {
      const role = roles?.find((item) => item.name === name);
      return role === undefined ? name : roleLabel(role);
    });
    return [kinds[kiosk.kind].label, ...(names.length > 0 ? [names.join(', ')] : [])].join(' · ');
  };
}
