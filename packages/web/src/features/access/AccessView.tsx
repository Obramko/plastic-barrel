import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { rolesQuery } from './queries.ts';
import { RolesPanel } from './RolesPanel.tsx';
import { UsersPanel } from './UsersPanel.tsx';

/** Who may do what (spec 6): users for `users.manage`, roles for `roles.manage`. */
export function AccessView() {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const manageUsers = me != null && can(me, 'users.manage');
  const manageRoles = me != null && can(me, 'roles.manage');
  const roles = useQuery({ ...rolesQuery(api), enabled: manageRoles });

  return (
    <>
      <PageHeader title={t`Access`} />
      {!manageUsers && !manageRoles && (
        <p className="panel m-0 p-6 text-muted">
          <Trans>You do not have access to users and roles.</Trans>
        </p>
      )}
      <div className="flex max-w-[1000px] flex-col gap-4">
        {manageUsers && me != null && (
          <UsersPanel
            meId={me.id}
            roleNames={roles.data === undefined ? null : roles.data.map((role) => role.name)}
          />
        )}
        {manageRoles && <RolesPanel />}
      </div>
    </>
  );
}
