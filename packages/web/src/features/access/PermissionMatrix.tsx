import { Checkmark, Locked, WarningAlt } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { includersOf } from '@plastic-barrel/core';
import { memo, useLayoutEffect, useRef } from 'react';
import { useMe } from '../../app/session.ts';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { useRoleLabel } from './labels.ts';
import {
  PERMISSION_GROUPS,
  PERMISSIONS,
  type PermissionGroup,
  RESTRICTED,
  useIsStalePermission,
  usePermissionGroupText,
  usePermissionLabel,
} from './permissions.ts';
import type { Role } from './queries.ts';
import { RoleMenu } from './RoleMenu.tsx';

/** Taking these from a role you hold can lock you out of this page. */
const SELF_LOCKING: readonly string[] = ['roles.manage', 'users.manage'];

export interface PermissionMatrixProps {
  list: Role[];
  /** Cells whose save is under way, as `role:permission`. */
  pending: ReadonlySet<string>;
  onToggle: (roleName: string, permission: string, on: boolean) => void;
  /** An untick that would take the viewer's own access away; it asks first. */
  onRevoke: (role: Role, permission: string) => void;
  onEdit: (role: Role) => void;
  onRestore: (role: Role) => void;
  onDelete: (role: Role) => void;
}

/**
 * The roles against the permissions, a tick in each cell. Memoised: a dialog of the panel opening
 * or closing leaves its hundreds of checkboxes alone.
 */
export const PermissionMatrix = memo(function PermissionMatrix({
  list,
  pending,
  onToggle,
  onRevoke,
  onEdit,
  onRestore,
  onDelete,
}: PermissionMatrixProps) {
  const { t } = useLingui();
  const me = useMe().data;
  const roleLabel = useRoleLabel();
  const permissionLabel = usePermissionLabel();
  const isStale = useIsStalePermission();
  const groupText = usePermissionGroupText();
  const known: readonly string[] = PERMISSIONS;
  // A permission the web app does not know, from an extension or a newer server, goes under Other.
  const unknown = [...new Set(list.flatMap((role) => role.permissions))]
    .filter((name) => !known.includes(name))
    .sort();
  const groups: { group: PermissionGroup | 'other'; permissions: readonly string[] }[] = [
    ...PERMISSION_GROUPS,
    ...(unknown.length > 0 ? [{ group: 'other' as const, permissions: unknown }] : []),
  ];
  // The group headings stick right under the role names, so they need the height of the head row.
  const box = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLTableSectionElement>(null);
  useLayoutEffect(() => {
    const element = head.current;
    if (element === null || typeof ResizeObserver === 'undefined') return;
    const update = () =>
      box.current?.style.setProperty(
        '--matrix-head',
        `${element.getBoundingClientRect().height}px`,
      );
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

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

  return (
    // Its own scroll box: the page's would not let the head row stick while the table also scrolls
    // sideways on a phone.
    <div ref={box} className="relative max-h-[80dvh] overflow-auto">
      <table className="w-full border-separate border-spacing-0">
        <thead ref={head}>
          <tr className="text-left text-meta text-muted">
            <th className="sticky top-0 z-20 border-rule border-b bg-ground px-3 py-2.5 font-medium desk:min-w-64">
              <Trans>Permission</Trans>
            </th>
            {list.map((role) => {
              const label = roleLabel(role);
              return (
                <th
                  key={role.name}
                  scope="col"
                  className="sticky top-0 z-20 border-rule border-b bg-ground px-1 py-1 text-left font-normal"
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
                      onEdit={() => onEdit(role)}
                      onRestore={() => onRestore(role)}
                      onDelete={() => onDelete(role)}
                    />
                  </span>
                </th>
              );
            })}
          </tr>
        </thead>
        {groups.map(({ group, permissions }) => {
          const { title, hint: groupHint } = groupText(group);
          return (
            <tbody key={group} aria-label={title}>
              <tr>
                <th
                  scope="colgroup"
                  colSpan={list.length + 1}
                  className="sticky top-(--matrix-head) z-10 border-furniture border-b bg-ground px-3 pt-4 pb-1.5 text-left font-normal"
                >
                  <span className="font-semibold text-label">{title}</span>
                  <span className="ml-2 text-meta text-muted">{groupHint}</span>
                </th>
              </tr>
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
                                ? onRevoke(role, permission)
                                : onToggle(role.name, permission, on)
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
          );
        })}
      </table>
    </div>
  );
});
