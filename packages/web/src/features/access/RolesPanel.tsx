import { Add, Checkmark, Locked, Reset, Subtract, TrashCan, WarningAlt } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { includersOf } from '@plastic-barrel/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { Section } from '../../ui/Section.tsx';
import { DeletedBuiltinRoles } from './DeletedBuiltinRoles.tsx';
import { useRoleLabel, useRoles } from './labels.ts';
import {
  allPermissions,
  RESTRICTED,
  useIsStalePermission,
  usePermissionLabel,
} from './permissions.ts';
import { ROLES_KEY, type Role, usersQuery } from './queries.ts';
import { RoleDialog } from './RoleDialog.tsx';
import { RoleMenu } from './RoleMenu.tsx';
import { useDeleteRole, useRestoreRole, useSaveRole } from './roleActions.ts';

type Target =
  | { kind: 'add' }
  | { kind: 'edit'; role: Role }
  | { kind: 'restore'; role: Role }
  | { kind: 'delete'; role: Role }
  | { kind: 'revoke'; role: Role; permission: string };

/** Taking these from a role you hold can lock you out of this page. */
const SELF_LOCKING: readonly string[] = ['roles.manage', 'users.manage'];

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
  const me = useMe().data;
  const queryClient = useQueryClient();
  const save = useSaveRole();
  /** The last save queued for each role; the next one for that role waits for it. */
  const queues = useRef(new Map<string, Promise<void>>());
  const roleLabel = useRoleLabel();
  const permissionLabel = usePermissionLabel();
  const isStale = useIsStalePermission();
  // The delete dialog names who is left with no role, so it waits for the list before it lets go.
  const holders = useHolders();
  const [target, setTarget] = useState<Target | null>(null);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const list = roles.data ?? [];
  const permissions = allPermissions(list.flatMap((role) => role.permissions));

  /**
   * Saves one tick. A save sends the role's whole list, so saves of one role run one after another
   * and each starts from the list the previous one left; quick ticks then add up instead of the
   * later one undoing the earlier.
   */
  function toggle(roleName: string, permission: string, on: boolean) {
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
      const problem = await save(roleName, { permissions: next });
      if (problem !== null) setError(problem);
    };
    const queued = (queues.current.get(roleName) ?? Promise.resolve()).then(run);
    queues.current.set(roleName, queued);
    void queued.finally(() => {
      setPending((previous) => new Set([...previous].filter((key) => key !== cell)));
      if (queues.current.get(roleName) === queued) queues.current.delete(roleName);
    });
  }

  /**
   * Whether unticking this would cost the viewer their own access to the page: they hold the role
   * and no other role of theirs gives the permission (the admin role gives every one).
   */
  function locksOut(role: Role, permission: string): boolean {
    if (me == null || !SELF_LOCKING.includes(permission) || !me.roles.includes(role.name)) {
      return false;
    }
    return !list.some(
      (other) =>
        other.name !== role.name &&
        me.roles.includes(other.name) &&
        (other.isAdmin || other.permissions.includes(permission)),
    );
  }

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
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr className="text-left text-meta text-muted">
                <th className="border-rule border-b px-3 py-2.5 font-medium">
                  <Trans>Permission</Trans>
                </th>
                {list.map((role) => {
                  const label = roleLabel(role);
                  return (
                    <th
                      key={role.name}
                      scope="col"
                      className="border-rule border-b px-1 py-1 text-left font-normal"
                    >
                      <span className="inline-flex items-center gap-0.5">
                        <span className="flex flex-col pl-2">
                          <span className="font-medium text-text">{label}</span>
                          {label !== role.name && (
                            <span className="mono text-meta text-muted">{role.name}</span>
                          )}
                        </span>
                        <RoleMenu
                          role={role}
                          onEdit={() => setTarget({ kind: 'edit', role })}
                          onRestore={() => setTarget({ kind: 'restore', role })}
                          onDelete={() => setTarget({ kind: 'delete', role })}
                        />
                      </span>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {permissions.map((permission, index) => {
                const restricted = RESTRICTED.includes(permission);
                const stale = isStale(permission);
                const { label: name, hint } = permissionLabel(permission);
                const includers = includersOf(permission);
                return (
                  <tr
                    key={permission}
                    className="[&:not(:last-child)>*]:border-rule [&:not(:last-child)>*]:border-b"
                  >
                    <th scope="row" className="px-3 py-1.5 text-left font-normal">
                      {stale ? (
                        <>
                          <span className="mono font-medium">{permission}</span>
                          <span className="ml-2 inline-flex items-center gap-1 text-meta text-check">
                            <WarningAlt size={12} aria-hidden="true" />
                            <Trans>This permission no longer exists</Trans>
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="font-medium">{name}</span>
                          {restricted && (
                            <span className="ml-2 inline-flex items-center gap-1 text-meta text-check">
                              <Locked size={12} aria-hidden="true" />
                              <Trans>restricted</Trans>
                            </span>
                          )}
                          <span className="block text-meta text-muted">
                            <span className="mono">{permission}</span>
                            {hint !== null && ` (${hint})`}
                          </span>
                        </>
                      )}
                    </th>
                    {list.map((role) => {
                      if (role.isAdmin) {
                        // One cell spans the column: the admin role holds every permission.
                        return index === 0 ? (
                          <td
                            key={role.name}
                            rowSpan={permissions.length}
                            className="border-b-0! px-3 text-center align-middle text-muted"
                          >
                            <span className="inline-flex items-center gap-1.5">
                              <Checkmark size={16} aria-hidden="true" />
                              <Trans>Holds every permission</Trans>
                            </span>
                          </td>
                        ) : null;
                      }
                      // A view that a held permission includes is ticked and locked (spec 6.2c).
                      const includer = includers.find((one) => role.permissions.includes(one));
                      const included = includer !== undefined;
                      const includerLabel =
                        includer === undefined ? '' : permissionLabel(includer).label;
                      return (
                        <td key={role.name} className="px-1 text-center">
                          <Checkbox
                            aria-label={
                              included
                                ? `${roleLabel(role)}: ${name}, ${t`included in ${includerLabel}`}`
                                : `${roleLabel(role)}: ${name}`
                            }
                            isSelected={included || role.permissions.includes(permission)}
                            isDisabled={
                              included ||
                              pending.has(`${role.name}:${permission}`) ||
                              (stale && !role.permissions.includes(permission))
                            }
                            onChange={(on) =>
                              !on && locksOut(role, permission)
                                ? setTarget({ kind: 'revoke', role, permission })
                                : toggle(role.name, permission, on)
                            }
                            className="justify-center"
                          />
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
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
