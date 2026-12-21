import { Add, Edit, Hourglass, Locked, TrashCan } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { type UseQueryResult, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { Form } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { ME_KEY } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { Section } from '../../ui/Section.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { useUnsavedChanges } from '../../ui/unsavedChanges.tsx';
import { kioskCountQuery } from '../kiosk/queries.ts';
import { BlockUserDialog } from './BlockUserDialog.tsx';
import { useRoleLabel } from './labels.ts';
import { type Role, USERS_KEY, type User, usersQuery } from './queries.ts';
import { ResetLinkDialog } from './ResetLinkDialog.tsx';
import { UserMenu } from './UserMenu.tsx';

const MIN_PASSWORD = 8;

type Target = { kind: 'add' } | { kind: 'edit' | 'delete' | 'block' | 'reset'; user: User };

function sameSet(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((item) => b.includes(item));
}

/** A role as a name people read; the machine name next to it, in mono, unless it is the same text. */
function RoleName({ role }: { role: { name: string; labels: Role['labels'] } }) {
  const label = useRoleLabel()(role);
  return label === role.name ? (
    <span className="mono">{role.name}</span>
  ) : (
    <span>
      {label} <span className="mono text-meta text-muted">{role.name}</span>
    </span>
  );
}

/** What the panel needs of the roles query: the list and enough to say it is loading or failed. */
export type RolesState = Pick<
  UseQueryResult<Role[]>,
  'data' | 'isError' | 'isFetching' | 'refetch'
>;

function UserForm({
  target,
  roles: rolesState,
  onDone,
}: {
  target: { kind: 'add' } | { kind: 'edit'; user: User };
  roles: RolesState;
  onDone: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const editing = target.kind === 'edit' ? target.user : null;
  const offered = rolesState.data ?? [];
  const [username, setUsername] = useState(editing?.username ?? '');
  const [password, setPassword] = useState('');
  const [roles, setRoles] = useState<string[]>(editing?.roles ?? []);
  // A role the user holds that the list does not show is kept, never dropped by an edit.
  const roleNames = [
    ...offered.map((role) => role.name),
    ...(editing?.roles ?? []).filter((name) => !offered.some((role) => role.name === name)),
  ];
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A new user cannot be saved without knowing the roles; an existing user's roles stay as they are
  // until the list is there, so changing only the password needs no list.
  const waitingForRoles = rolesState.data === undefined && editing === null;
  const formRef = useRef<HTMLFormElement>(null);
  const unsaved = useUnsavedChanges({
    isDirty:
      username !== (editing?.username ?? '') ||
      password !== '' ||
      !sameSet(roles, editing?.roles ?? []),
    onSave: save,
    formRef,
  });

  /** Adds or changes the user; resolves to whether the server took it. */
  async function save(): Promise<boolean> {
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
                ...(username.trim() === editing.username ? {} : { username: username.trim() }),
                ...(sameSet(chosen, editing.roles) ? {} : { roles: chosen }),
                ...(password === '' ? {} : { password }),
              },
            });
      if (result.data === undefined) {
        setError(errorMessage(result.error) ?? t`The server did not accept the change.`);
        return false;
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: USERS_KEY }),
        queryClient.invalidateQueries({ queryKey: ME_KEY }),
      ]);
      return true;
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
      return false;
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <Form
        ref={formRef}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void save().then((saved) => saved && onDone());
        }}
      >
        <TextField
          label={t`Username`}
          name="username"
          autoComplete="off"
          autoFocus={editing === null}
          isRequired
          maxLength={64}
          {...(editing !== null && {
            description: t`They sign in with this name. Their history, shifts and chats stay theirs.`,
          })}
          value={username}
          onChange={setUsername}
          validate={(value) => (value.trim() === '' ? t`Enter a username.` : null)}
        />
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
          <legend className="p-0 font-medium text-meta text-muted">
            <Trans>Roles</Trans>
          </legend>
          {rolesState.data === undefined ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <p role={rolesState.isError ? 'alert' : 'status'} className="m-0 text-muted">
                {rolesState.isError ? (
                  <Trans>Could not load the roles.</Trans>
                ) : (
                  <Trans>Loading the roles…</Trans>
                )}
              </p>
              {rolesState.isError && (
                <Button isPending={rolesState.isFetching} onPress={() => void rolesState.refetch()}>
                  <Trans>Try again</Trans>
                </Button>
              )}
            </div>
          ) : (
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
                  <RoleName
                    role={offered.find((role) => role.name === name) ?? { name, labels: {} }}
                  />
                </Checkbox>
              ))}
            </div>
          )}
        </fieldset>
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onPress={() => unsaved.confirmLeave(onDone)}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="brass" isPending={pending} isDisabled={waitingForRoles}>
            {editing === null ? <Trans>Add user</Trans> : <Trans>Save</Trans>}
          </Button>
        </div>
      </Form>
      {unsaved.dialog}
    </>
  );
}

/** Deletes a user; resolves to the server's refusal, or null once the list is fresh. */
function useDeleteUser(): (user: User) => Promise<string | null> {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  return async (user) => {
    const { response, error: failure } = await api.DELETE('/api/users/{id}', {
      params: { path: { id: user.id } },
    });
    if (!response.ok) return errorMessage(failure) ?? t`The server did not delete the user.`;
    await queryClient.invalidateQueries({ queryKey: USERS_KEY });
    return null;
  };
}

/** Ends a block; resolves to the server's refusal, or null once the list is fresh. */
function useUnblockUser(): (user: User) => Promise<string | null> {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  return async (user) => {
    try {
      const { response, error } = await api.POST('/api/users/{id}/unblock', {
        params: { path: { id: user.id } },
      });
      if (!response.ok) return errorMessage(error) ?? t`The server did not unblock the user.`;
      await queryClient.invalidateQueries({ queryKey: USERS_KEY });
      return null;
    } catch {
      return t`Could not reach the server. Try again in a moment.`;
    }
  };
}

export interface UsersPanelProps {
  /** The signed-in user, who is not offered to block or delete themselves. */
  meId: string;
  /** The roles to offer, in display order (`GET /api/roles`), as the query reports them. */
  roles: RolesState;
}

/** Users and their roles (`users.manage`). */
export function UsersPanel({ meId, roles }: UsersPanelProps) {
  const { t } = useLingui();
  const dates = useDates();
  const users = useQuery(usersQuery(useApi()));
  const [target, setTarget] = useState<Target | null>(null);
  const list = users.data ?? [];
  const roleLabel = useRoleLabel();
  const shown = (roleName: string) => {
    const role = roles.data?.find((item) => item.name === roleName);
    return role === undefined ? roleName : roleLabel(role);
  };

  const deleteUser = useDeleteUser();
  const unblockUser = useUnblockUser();
  const [unblockError, setUnblockError] = useState<string | null>(null);
  const name = target === null || target.kind === 'add' ? '' : target.user.username;
  const form =
    target?.kind === 'add'
      ? target
      : target?.kind === 'edit'
        ? { kind: target.kind, user: target.user }
        : null;

  return (
    <Section
      title={<Trans>Users</Trans>}
      aside={
        <Button onPress={() => setTarget({ kind: 'add' })}>
          <Add size={16} aria-hidden="true" />
          <Trans>Add user</Trans>
        </Button>
      }
    >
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
              <tr className="text-left font-medium text-meta text-muted">
                <th className="border-rule border-b px-3 py-2.5 font-medium">
                  <Trans>Username</Trans>
                </th>
                <th className="border-rule border-b px-3 py-2.5 font-medium">
                  <Trans>Roles</Trans>
                </th>
                <th className="hidden border-rule border-b px-3 py-2.5 font-medium sm:table-cell">
                  <Trans>Added</Trans>
                </th>
                <th className="border-rule border-b px-3 py-2.5 text-right font-medium">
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
                    className="[&:not(:last-child)>td]:border-rule [&:not(:last-child)>td]:border-b"
                  >
                    <td className="px-3 py-1.5">
                      <span className="block font-medium">{name}</span>
                      {user.blockedAt != null && (
                        <StatusMark
                          icon={Locked}
                          tone="text-muted"
                          label={t`Blocked`}
                          className="text-meta"
                        />
                      )}
                      {/* The Google account the person signs in with (Google spec 5.4). */}
                      {user.googleEmail != null && (
                        <span className="block text-meta text-muted wrap-anywhere">
                          {user.googleEmail}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-1.5 text-meta">
                      {user.awaitingRoleSince != null && user.roles.length === 0 ? (
                        // Signing in with Google created them; they see nothing until given a role.
                        <StatusMark
                          icon={Hourglass}
                          tone="text-check"
                          label={t`Waiting for a role`}
                          truncate={false}
                        />
                      ) : user.roles.length === 0 ? (
                        <span className="text-faint">
                          <Trans>none</Trans>
                        </span>
                      ) : (
                        user.roles.map(shown).join(', ')
                      )}
                    </td>
                    <td className="mono hidden px-3 py-1.5 text-meta text-muted sm:table-cell">
                      {dates.format(new Date(user.createdAt), {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      })}
                    </td>
                    <td className="px-1 py-1 text-right whitespace-nowrap">
                      <Button
                        variant="quiet"
                        size="icon"
                        aria-label={t`Edit ${name}`}
                        onPress={() => setTarget({ kind: 'edit', user })}
                      >
                        <Edit size={16} aria-hidden="true" />
                      </Button>
                      {user.id !== meId && (
                        <UserMenu
                          user={user}
                          onResetLink={() => setTarget({ kind: 'reset', user })}
                          onBlock={() => setTarget({ kind: 'block', user })}
                          onUnblock={() => void unblockUser(user).then(setUnblockError)}
                          onDelete={() => setTarget({ kind: 'delete', user })}
                        />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {unblockError !== null && <Alert tone="error">{unblockError}</Alert>}
      <KioskCountLine />
      <Modal
        title={target?.kind === 'edit' ? t`Edit ${name}` : t`Add user`}
        isOpen={form !== null}
        onOpenChange={(open) => {
          if (!open) setTarget(null);
        }}
      >
        {form !== null && <UserForm target={form} roles={roles} onDone={() => setTarget(null)} />}
      </Modal>
      <ResetLinkDialog
        user={target?.kind === 'reset' ? target.user : null}
        onClose={() => setTarget(null)}
      />
      <BlockUserDialog
        user={target?.kind === 'block' ? target.user : null}
        onClose={() => setTarget(null)}
      />
      <ConfirmDialog
        title={t`Delete ${name}?`}
        isOpen={target?.kind === 'delete'}
        onClose={() => setTarget(null)}
        confirmLabel={t`Delete user`}
        confirmIcon={TrashCan}
        onConfirm={() =>
          target?.kind === 'delete' ? deleteUser(target.user) : Promise.resolve(null)
        }
      >
        <Trans>
          They can no longer sign in, and their access tokens and linked chats stop working.
        </Trans>
      </ConfirmDialog>
    </Section>
  );
}

/** "Kiosks: 2. They are managed in Farm settings → Kiosks." Kiosks are not people (kiosk design, 1). */
function KioskCountLine() {
  const count = useQuery(kioskCountQuery(useApi())).data ?? 0;
  if (count === 0) return null;
  return (
    <p className="m-0 text-meta text-muted">
      <Trans>
        Kiosks: {count}. They are managed in{' '}
        <Link to="/settings" search={{ tab: 'kiosks' }} className="text-brass-hi underline">
          Farm settings → Kiosks
        </Link>
        .
      </Trans>
    </p>
  );
}
