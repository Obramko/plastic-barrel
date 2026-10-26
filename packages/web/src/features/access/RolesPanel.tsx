import { Add, Locked, TrashCan } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { Form } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { ME_KEY } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { TextField } from '../../ui/TextField.tsx';
import {
  ADMIN_KEEPS,
  ADMIN_ROLE,
  allPermissions,
  RESTRICTED,
  usePermissionHint,
} from './permissions.ts';
import { type PermissionName, ROLES_KEY, type Role, rolesQuery, USERS_KEY } from './queries.ts';

const ROLE_NAME = /^[a-z][a-z0-9_-]{0,39}$/;

type Target = { kind: 'add' } | { kind: 'delete'; role: Role };

/** Saves a role's permissions; the server's refusal comes back as a message. */
function useSaveRole() {
  const api = useApi();
  const queryClient = useQueryClient();
  const { t } = useLingui();
  return async (name: string, permissions: string[]): Promise<string | null> => {
    try {
      const { data, error } = await api.PUT('/api/roles/{name}', {
        params: { path: { name } },
        // A permission a newer server reports is passed back as it came.
        body: { permissions: [...permissions].sort() as PermissionName[] },
      });
      if (data === undefined) return errorMessage(error) ?? t`The server did not save the role.`;
      queryClient.setQueryData<Role[]>(ROLES_KEY, (roles) => {
        if (roles === undefined) return roles;
        const known = roles.some((role) => role.name === data.name);
        return known
          ? roles.map((role) => (role.name === data.name ? data : role))
          : [...roles, data];
      });
      // Users' permissions and maybe our own follow from their roles.
      void queryClient.invalidateQueries({ queryKey: USERS_KEY });
      void queryClient.invalidateQueries({ queryKey: ME_KEY });
      return null;
    } catch {
      return t`Could not reach the server. Try again in a moment.`;
    }
  };
}

function AddRole({ existing, onDone }: { existing: string[]; onDone: () => void }) {
  const { t } = useLingui();
  const save = useSaveRole();
  const [name, setName] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setPending(true);
    setError(null);
    const problem = await save(name.trim(), []);
    setPending(false);
    if (problem === null) onDone();
    else setError(problem);
  }

  return (
    <Form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <TextField
        label={t`Name`}
        name="name"
        autoFocus
        isRequired
        maxLength={40}
        description={t`Lower-case letters, digits, - and _, such as night-shift. Tick its permissions in the table afterwards.`}
        value={name}
        onChange={setName}
        validate={(value) => {
          const trimmed = value.trim();
          if (!ROLE_NAME.test(trimmed)) return t`Start with a letter; use a-z, 0-9, - and _.`;
          return existing.includes(trimmed) ? t`This role already exists.` : null;
        }}
      />
      {error !== null && (
        <p role="alert" className="m-0 rounded-nested bg-check-tint px-3 py-2.5 text-check">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onDone}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" variant="brass" isPending={pending}>
          <Trans>Add role</Trans>
        </Button>
      </div>
    </Form>
  );
}

function DeleteRole({ role, onDone }: { role: Role; onDone: () => void }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setPending(true);
    setError(null);
    try {
      const { response, error: failure } = await api.DELETE('/api/roles/{name}', {
        params: { path: { name: role.name } },
      });
      if (!response.ok) {
        setError(errorMessage(failure) ?? t`The server did not delete the role.`);
        return;
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ROLES_KEY }),
        queryClient.invalidateQueries({ queryKey: USERS_KEY }),
        queryClient.invalidateQueries({ queryKey: ME_KEY }),
      ]);
      onDone();
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <p className="m-0 text-muted">
        <Trans>Users who hold this role lose the permissions it gives them.</Trans>
      </p>
      {error !== null && (
        <p role="alert" className="m-0 rounded-nested bg-check-tint px-3 py-2.5 text-check">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onDone}>
          <Trans>Cancel</Trans>
        </Button>
        <Button variant="danger" isPending={pending} onPress={() => void remove()}>
          <TrashCan size={16} aria-hidden="true" />
          <Trans>Delete role</Trans>
        </Button>
      </div>
    </>
  );
}

/**
 * Roles and the permissions they give (`roles.manage`). A tick saves at once. The permissions the
 * admin role must keep are locked, as the server enforces; restricted ones are marked.
 */
export function RolesPanel() {
  const { t } = useLingui();
  const roles = useQuery(rolesQuery(useApi()));
  const queryClient = useQueryClient();
  const save = useSaveRole();
  /** The last save queued for each role; the next one for that role waits for it. */
  const queues = useRef(new Map<string, Promise<void>>());
  const hint = usePermissionHint();
  const titleId = useId();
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
      const problem = await save(roleName, next);
      if (problem !== null) setError(problem);
    };
    const queued = (queues.current.get(roleName) ?? Promise.resolve()).then(run);
    queues.current.set(roleName, queued);
    void queued.finally(() => {
      setPending((previous) => new Set([...previous].filter((key) => key !== cell)));
      if (queues.current.get(roleName) === queued) queues.current.delete(roleName);
    });
  }

  const roleName = target?.kind === 'delete' ? target.role.name : '';

  return (
    <section
      aria-labelledby={titleId}
      className="panel flex flex-col gap-3 px-4 pt-4 pb-4 desk:px-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={titleId} className="m-0 font-semibold text-[16px]">
          <Trans>Roles and permissions</Trans>
        </h2>
        <Button onPress={() => setTarget({ kind: 'add' })}>
          <Add size={16} aria-hidden="true" />
          <Trans>Add role</Trans>
        </Button>
      </div>
      {error !== null && (
        <p role="alert" className="m-0 rounded-nested bg-check-tint px-3 py-2.5 text-check">
          {error}
        </p>
      )}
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
              <tr className="text-left text-cap text-muted">
                <th className="border-line border-b px-3 py-2.5 font-medium">
                  <Trans>Permission</Trans>
                </th>
                {list.map((role) => {
                  const name = role.name;
                  return (
                    <th
                      key={name}
                      className="border-line border-b px-1 py-1 text-center font-medium"
                    >
                      <span className="inline-flex items-center gap-0.5">
                        <span className="mono">{name}</span>
                        {!role.builtin && (
                          <Button
                            variant="quiet"
                            aria-label={t`Delete role ${name}`}
                            onPress={() => setTarget({ kind: 'delete', role })}
                            className="px-1.5 hover:text-err"
                          >
                            <TrashCan size={14} aria-hidden="true" />
                          </Button>
                        )}
                      </span>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {permissions.map((permission) => {
                const restricted = RESTRICTED.includes(permission);
                const about = hint(permission);
                return (
                  <tr
                    key={permission}
                    className="[&:not(:last-child)>*]:border-line [&:not(:last-child)>*]:border-b"
                  >
                    <th scope="row" className="px-3 py-1 text-left font-normal">
                      <span className="mono">{permission}</span>
                      {about !== null && <span className="text-muted"> ({about})</span>}
                      {restricted && (
                        <span className="ml-2 inline-flex items-center gap-1 text-[12px] text-check">
                          <Locked size={12} aria-hidden="true" />
                          <Trans>restricted</Trans>
                        </span>
                      )}
                    </th>
                    {list.map((role) => {
                      const locked = role.name === ADMIN_ROLE && ADMIN_KEEPS.includes(permission);
                      const label = `${role.name}: ${permission}`;
                      return (
                        <td key={role.name} className="px-1 text-center">
                          <Checkbox
                            aria-label={label}
                            isSelected={role.permissions.includes(permission)}
                            isDisabled={locked || pending.has(`${role.name}:${permission}`)}
                            onChange={(on) => toggle(role.name, permission, on)}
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
      <p className="m-0 text-cap text-muted">
        <Trans>
          Restricted permissions are as strong as the admin role: whoever holds one can give
          themselves every other permission. The admin role always keeps them.
        </Trans>
      </p>
      <Modal
        title={target?.kind === 'delete' ? t`Delete role ${roleName}?` : t`Add role`}
        isOpen={target !== null}
        onOpenChange={(open) => {
          if (!open) setTarget(null);
        }}
      >
        {target?.kind === 'delete' ? (
          <DeleteRole role={target.role} onDone={() => setTarget(null)} />
        ) : (
          target !== null && (
            <AddRole existing={list.map((role) => role.name)} onDone={() => setTarget(null)} />
          )
        )}
      </Modal>
    </section>
  );
}
