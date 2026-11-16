import { Add, Reset, Subtract, TrashCan } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { Section } from '../../ui/Section.tsx';
import { DeletedBuiltinRoles } from './DeletedBuiltinRoles.tsx';
import { useRoleLabel, useRoles } from './labels.ts';
import { PermissionMatrix } from './PermissionMatrix.tsx';
import { usePermissionLabel } from './permissions.ts';
import { ROLES_KEY, type Role, usersQuery } from './queries.ts';
import { RoleDialog } from './RoleDialog.tsx';
import { useDeleteRole, useRestoreRole, useSaveRole } from './roleActions.ts';

type Target =
  | { kind: 'add' }
  | { kind: 'edit'; role: Role }
  | { kind: 'restore'; role: Role }
  | { kind: 'delete'; role: Role }
  | { kind: 'revoke'; role: Role; permission: string };

/** The list before the roles arrive, the same each time so that the matrix need not render again. */
const NO_ROLES: Role[] = [];

/** At most this many people are named in the delete dialog; the rest are counted. */
const NAMED = 5;

/** Every user, for a viewer who may see them; the delete dialog names who is left with no role. */
function useHolders() {
  const me = useMe().data;
  return useQuery({
    ...usersQuery(useApi()),
    enabled: me != null && can(me, 'users.manage'),
  });
}

/**
 * What deleting a role does: how many users and kiosks hold it, and, for someone who may see users,
 * who is left with no role at all. Says how to get the role back, if it can be.
 */
function DeleteEffect({ role }: { role: Role }) {
  const { t, i18n } = useLingui();
  const users = useHolders();
  const me = useMe().data;
  const { userCount, kioskCount } = role;
  const onlyRole = me != null && me.roles.length === 1 && me.roles[0] === role.name;

  const held = (() => {
    if (userCount > 0 && kioskCount > 0) {
      const people = t({ message: plural(userCount, { one: '# user', other: '# users' }) });
      const kiosks = t({ message: plural(kioskCount, { one: '# kiosk', other: '# kiosks' }) });
      return t`${people} and ${kiosks} have this role.`;
    }
    if (userCount > 0) {
      return t({
        message: plural(userCount, {
          one: '# user has this role.',
          other: '# users have this role.',
        }),
      });
    }
    if (kioskCount > 0) {
      return t({
        message: plural(kioskCount, {
          one: '# kiosk has this role.',
          other: '# kiosks have this role.',
        }),
      });
    }
    return null;
  })();

  // Someone who holds another role too keeps it, so only those with this role alone are named.
  const alone = (users.data ?? [])
    .filter((user) => user.roles.length === 1 && user.roles[0] === role.name)
    .map((user) => user.username);
  const count = alone.length;
  const rest = count - NAMED;
  const names = new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(
    rest > 0 ? [...alone.slice(0, NAMED), t`${rest} more`] : alone,
  );

  // The count of a list of names, not a numeral: Ukrainian CLDR "one" would also pick 21, 31 and so on.
  const left =
    count === 1
      ? t({
          context: 'one person',
          message: `${names} will be left without a role and will see nothing until someone gives them another.`,
        })
      : t({
          context: 'several people',
          message: `${names} will be left without a role and will see nothing until someone gives them another.`,
        });

  return (
    <div className="flex flex-col gap-2">
      {held !== null && <p className="m-0">{held}</p>}
      {users.isPending && users.isEnabled && (
        <p className="m-0">
          <Trans>Checking who holds this role…</Trans>
        </p>
      )}
      {count > 0 && <p className="m-0">{left}</p>}
      {onlyRole && (
        <p className="m-0">
          <Trans>This is your only role, so you will lose access yourself.</Trans>
        </p>
      )}
      <p className="m-0">
        {role.builtin ? (
          <Trans>You can restore it later under Deleted built-in roles.</Trans>
        ) : (
          <Trans>This cannot be undone.</Trans>
        )}
      </p>
    </div>
  );
}

/**
 * Roles and the permissions they give (`roles.manage`). A tick saves at once. The admin role holds
 * every permission, so its column has no ticks; restricted permissions are marked.
 */
export function RolesPanel() {
  const { t } = useLingui();
  const roles = useRoles();
  const queryClient = useQueryClient();
  const save = useSaveRole();
  /** The last save queued for each role; the next one for that role waits for it. */
  const queues = useRef(new Map<string, Promise<void>>());
  const roleLabel = useRoleLabel();
  const permissionLabel = usePermissionLabel();
  // The delete dialog names who is left with no role, so it waits for the list before it lets go.
  const holders = useHolders();
  const [target, setTarget] = useState<Target | null>(null);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const list = roles.data ?? NO_ROLES;
  // The matrix renders again only when the roles or the saves under way change, not when a dialog
  // opens; the callbacks it gets therefore keep their identity.
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  });

  /**
   * Saves one tick. A save sends the role's whole list, so saves of one role run one after another
   * and each starts from the list the previous one left; quick ticks then add up instead of the
   * later one undoing the earlier.
   */
  const toggle = useCallback(
    (roleName: string, permission: string, on: boolean) => {
      const cell = `${roleName}:${permission}`;
      setError(null);
      setPending((previous) => new Set([...previous, cell]));
      const run = async () => {
        const role = queryClient
          .getQueryData<Role[]>(ROLES_KEY)
          ?.find((candidate) => candidate.name === roleName);
        if (role === undefined) return;
        const next = on
          ? [...new Set([...role.permissions, permission])]
          : role.permissions.filter((name) => name !== permission);
        const problem = await saveRef.current(roleName, { permissions: next });
        if (problem !== null) setError(problem);
      };
      const queued = (queues.current.get(roleName) ?? Promise.resolve()).then(run);
      queues.current.set(roleName, queued);
      void queued.finally(() => {
        setPending((previous) => new Set([...previous].filter((key) => key !== cell)));
        if (queues.current.get(roleName) === queued) queues.current.delete(roleName);
      });
    },
    [queryClient],
  );
  const revoke = useCallback(
    (role: Role, permission: string) => setTarget({ kind: 'revoke', role, permission }),
    [],
  );
  const edit = useCallback((role: Role) => setTarget({ kind: 'edit', role }), []);
  const restore = useCallback((role: Role) => setTarget({ kind: 'restore', role }), []);
  const remove = useCallback((role: Role) => setTarget({ kind: 'delete', role }), []);

  const deleteRole = useDeleteRole();
  const restoreRole = useRestoreRole();
  const label = target === null || target.kind === 'add' ? '' : roleLabel(target.role);
  const revoked = target?.kind === 'revoke' ? permissionLabel(target.permission).label : '';

  return (
    <Section
      title={<Trans>Roles and permissions</Trans>}
      aside={
        <Button onPress={() => setTarget({ kind: 'add' })}>
          <Add size={16} aria-hidden="true" />
          <Trans>Add role</Trans>
        </Button>
      }
    >
      {error !== null && <Alert tone="error">{error}</Alert>}
      {roles.data === undefined ? (
        <p role={roles.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {roles.isError ? (
            <Trans>Could not load the roles.</Trans>
          ) : (
            <Trans>Loading the roles…</Trans>
          )}
        </p>
      ) : (
        <PermissionMatrix
          list={list}
          pending={pending}
          onToggle={toggle}
          onRevoke={revoke}
          onEdit={edit}
          onRestore={restore}
          onDelete={remove}
        />
      )}
      {roles.data !== undefined && <DeletedBuiltinRoles roles={roles.data} />}
      <p className="m-0 text-meta text-muted">
        <Trans>
          Restricted permissions are as strong as the admin role: whoever holds one can give
          themselves every other permission. The admin role always keeps them.
        </Trans>
      </p>
      <Modal
        title={target?.kind === 'edit' ? t`Edit ${label}` : t`Add role`}
        isOpen={target?.kind === 'add' || target?.kind === 'edit'}
        onOpenChange={(open) => {
          if (!open) setTarget(null);
        }}
      >
        {(target?.kind === 'add' || target?.kind === 'edit') && (
          <RoleDialog
            role={target.kind === 'edit' ? target.role : null}
            onDone={() => setTarget(null)}
          />
        )}
      </Modal>
      <ConfirmDialog
        title={t`Delete role ${label}?`}
        isOpen={target?.kind === 'delete'}
        onClose={() => setTarget(null)}
        confirmLabel={t`Delete role`}
        confirmIcon={TrashCan}
        isConfirmDisabled={holders.isEnabled && holders.isPending}
        onConfirm={() =>
          target?.kind === 'delete' ? deleteRole(target.role) : Promise.resolve(null)
        }
      >
        {target?.kind === 'delete' && <DeleteEffect role={target.role} />}
      </ConfirmDialog>
      <ConfirmDialog
        title={t`Remove ${revoked} from ${label}?`}
        isOpen={target?.kind === 'revoke'}
        onClose={() => setTarget(null)}
        confirmLabel={t`Remove permission`}
        confirmIcon={Subtract}
        onConfirm={() => {
          if (target?.kind === 'revoke') toggle(target.role.name, target.permission, false);
          return Promise.resolve(null);
        }}
      >
        {target?.kind === 'revoke' && target.permission === 'users.manage' ? (
          <Trans>
            No other role of yours gives this permission, so you will no longer be able to manage
            users.
          </Trans>
        ) : (
          <Trans>
            No other role of yours gives this permission, so you will no longer be able to change
            roles.
          </Trans>
        )}
      </ConfirmDialog>
      <ConfirmDialog
        title={t`Restore defaults for ${label}?`}
        isOpen={target?.kind === 'restore'}
        onClose={() => setTarget(null)}
        tone="brass"
        confirmLabel={t`Restore defaults`}
        confirmIcon={Reset}
        onConfirm={() =>
          target?.kind === 'restore' ? restoreRole(target.role.name) : Promise.resolve(null)
        }
      >
        <Trans>It replaces its permissions with the defaults and clears its labels.</Trans>
      </ConfirmDialog>
    </Section>
  );
}
