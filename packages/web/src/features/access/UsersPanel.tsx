import { Add, Edit, TrashCan } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Form } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { ME_KEY } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { USERS_KEY, type User, usersQuery } from './queries.ts';

/** The roles every installation has; used when the user may not list roles (no `roles.manage`). */
const BUILTIN_ROLES = ['admin', 'operator', 'viewer'];
const MIN_PASSWORD = 8;

type Target = { kind: 'add' } | { kind: 'edit'; user: User } | { kind: 'delete'; user: User };

function sameSet(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((item) => b.includes(item));
}

function UserForm({
  target,
  roleNames,
  onDone,
}: {
  target: Extract<Target, { kind: 'add' | 'edit' }>;
  roleNames: string[];
  onDone: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const editing = target.kind === 'edit' ? target.user : null;
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [roles, setRoles] = useState<string[]>(editing?.roles ?? []);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setPending(true);
    setError(null);
    const chosen = roleNames.filter((name) => roles.includes(name));
    try {
      const result =
        editing === null
          ? await api.POST('/api/users', {
              body: { username: username.trim(), password, roles: chosen },
            })
          : await api.PATCH('/api/users/{id}', {
              params: { path: { id: editing.id } },
              body: {
                ...(sameSet(chosen, editing.roles) ? {} : { roles: chosen }),
                ...(password === '' ? {} : { password }),
              },
            });
      if (result.data === undefined) {
        setError(errorMessage(result.error) ?? t`The server did not accept the change.`);
        return;
      }
      await Promise.all([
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
    <Form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {editing === null && (
        <TextField
          label={t`Username`}
          name="username"
          autoComplete="off"
          autoFocus
          isRequired
          maxLength={64}
          value={username}
          onChange={setUsername}
          validate={(value) => (value.trim() === '' ? t`Enter a username.` : null)}
        />
      )}
      <TextField
        label={editing === null ? t`Password` : t`New password`}
        name="password"
        type="password"
        autoComplete="new-password"
        isRequired={editing === null}
        description={
          editing === null
            ? t`At least 8 characters.`
            : t`Leave empty to keep the current password. At least 8 characters.`
        }
        value={password}
        onChange={setPassword}
        validate={(value) =>
          (editing === null || value !== '') && value.length < MIN_PASSWORD
            ? t`Use at least 8 characters.`
            : null
        }
      />
      <fieldset className="m-0 flex min-w-0 flex-col gap-0.5 border-0 p-0">
        <legend className="p-0 font-medium text-cap text-muted">
          <Trans>Roles</Trans>
        </legend>
        <div className="flex flex-wrap gap-x-4">
          {roleNames.map((name) => (
            <Checkbox
              key={name}
              isSelected={roles.includes(name)}
              onChange={(on) =>
                setRoles((previous) =>
                  on ? [...previous, name] : previous.filter((role) => role !== name),
                )
              }
            >
              {name}
            </Checkbox>
          ))}
        </div>
      </fieldset>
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
          {editing === null ? <Trans>Add user</Trans> : <Trans>Save</Trans>}
        </Button>
      </div>
    </Form>
  );
}

function DeleteUser({ user, onDone }: { user: User; onDone: () => void }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setPending(true);
    setError(null);
    try {
      const { response, error: failure } = await api.DELETE('/api/users/{id}', {
        params: { path: { id: user.id } },
      });
      if (!response.ok) {
        setError(errorMessage(failure) ?? t`The server did not delete the user.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: USERS_KEY });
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
        <Trans>
          They can no longer sign in, and their access tokens and linked chats stop working.
        </Trans>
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
          <Trans>Delete user</Trans>
        </Button>
      </div>
    </>
  );
}

export interface UsersPanelProps {
  /** The signed-in user, who is not offered to delete themselves. */
  meId: string;
  /** Role names to offer, or null to offer the built-in ones and those users already hold. */
  roleNames: string[] | null;
}

/** Users and their roles (`users.manage`). */
export function UsersPanel({ meId, roleNames }: UsersPanelProps) {
  const { i18n, t } = useLingui();
  const users = useQuery(usersQuery(useApi()));
  const [target, setTarget] = useState<Target | null>(null);
  const titleId = useId();
  const list = users.data ?? [];
  const offered = roleNames ?? [
    ...new Set([...BUILTIN_ROLES, ...list.flatMap((user) => user.roles)]),
  ];

  const name = target === null || target.kind === 'add' ? '' : target.user.username;
  const title =
    target === null
      ? ''
      : target.kind === 'add'
        ? t`Add user`
        : target.kind === 'edit'
          ? t`Edit ${name}`
          : t`Delete ${name}?`;

  return (
    <section
      aria-labelledby={titleId}
      className="panel flex flex-col gap-3 px-4 pt-4 pb-3 desk:px-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={titleId} className="m-0 font-semibold text-[16px]">
          <Trans>Users</Trans>
        </h2>
        <Button onPress={() => setTarget({ kind: 'add' })}>
          <Add size={16} aria-hidden="true" />
          <Trans>Add user</Trans>
        </Button>
      </div>
      {users.data === undefined ? (
        <p role={users.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {users.isError ? (
            <Trans>Could not load the users.</Trans>
          ) : (
            <Trans>Loading the users…</Trans>
          )}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr className="text-left font-medium text-cap text-muted">
                <th className="border-line border-b px-3 py-2.5 font-medium">
                  <Trans>Username</Trans>
                </th>
                <th className="border-line border-b px-3 py-2.5 font-medium">
                  <Trans>Roles</Trans>
                </th>
                <th className="hidden border-line border-b px-3 py-2.5 font-medium min-[521px]:table-cell">
                  <Trans>Added</Trans>
                </th>
                <th className="border-line border-b px-3 py-2.5 text-right font-medium">
                  <span className="sr-only">
                    <Trans>Actions</Trans>
                  </span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.map((user) => {
                const name = user.username;
                return (
                  <tr
                    key={user.id}
                    className="[&:not(:last-child)>td]:border-line [&:not(:last-child)>td]:border-b"
                  >
                    <td className="px-3 py-1.5 font-medium">{name}</td>
                    <td className="mono px-3 py-1.5 text-cap">
                      {user.roles.length === 0 ? (
                        <span className="text-faint">
                          <Trans>none</Trans>
                        </span>
                      ) : (
                        user.roles.join(', ')
                      )}
                    </td>
                    <td className="mono hidden px-3 py-1.5 text-cap text-muted min-[521px]:table-cell">
                      {i18n.date(new Date(user.createdAt), {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      })}
                    </td>
                    <td className="px-1 py-1 text-right whitespace-nowrap">
                      <Button
                        variant="quiet"
                        aria-label={t`Edit ${name}`}
                        onPress={() => setTarget({ kind: 'edit', user })}
                        className="px-2.5"
                      >
                        <Edit size={16} aria-hidden="true" />
                      </Button>
                      {user.id !== meId && (
                        <Button
                          variant="quiet"
                          aria-label={t`Delete ${name}`}
                          onPress={() => setTarget({ kind: 'delete', user })}
                          className="px-2.5 hover:text-err"
                        >
                          <TrashCan size={16} aria-hidden="true" />
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Modal
        title={title}
        isOpen={target !== null}
        onOpenChange={(open) => {
          if (!open) setTarget(null);
        }}
      >
        {target?.kind === 'delete' ? (
          <DeleteUser user={target.user} onDone={() => setTarget(null)} />
        ) : (
          target !== null && (
            <UserForm target={target} roleNames={offered} onDone={() => setTarget(null)} />
          )
        )}
      </Modal>
    </section>
  );
}
