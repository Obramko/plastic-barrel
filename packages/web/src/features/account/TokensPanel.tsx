import { Add, TrashCan, WarningAlt } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { Form } from 'react-aria-components';
import { type Api, ApiError, errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { CopyButton } from '../../ui/CopyButton.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { useUnsavedChanges } from '../../ui/unsavedChanges.tsx';
import { allPermissions, usePermissionHint } from '../access/permissions.ts';
import type { PermissionName } from '../access/queries.ts';
import { secondsUntil, useTimeText } from '../farm/time.ts';

type Token = paths['/api/tokens']['get']['responses'][200]['content']['application/json'][number];
type NewToken = Token & { token: string };

const TOKENS_KEY = ['tokens'] as const;

function tokensQuery(api: Api) {
  return queryOptions({
    queryKey: TOKENS_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/tokens');
      if (data === undefined) throw new ApiError('GET /api/tokens', response.status);
      return data;
    },
  });
}

function CreateToken({
  owned,
  onCreated,
  onCancel,
}: {
  /** The user's own permissions: a token can never carry more (the server checks it too). */
  owned: string[];
  onCreated: (token: NewToken) => void;
  onCancel: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const hint = usePermissionHint();
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const offered = allPermissions([]).filter((permission) => owned.includes(permission));
  const extra = owned.filter((permission) => !offered.includes(permission));
  const formRef = useRef<HTMLFormElement>(null);
  const unsaved = useUnsavedChanges({
    isDirty: name !== '' || chosen.length > 0,
    // The new token is shown once, on this page: after creating it the person stays to copy it.
    onSave: async () => {
      await submit();
      return false;
    },
    formRef,
  });

  async function submit() {
    if (chosen.length === 0) {
      setError(t`Choose at least one permission.`);
      return;
    }
    setPending(true);
    setError(null);
    try {
      const { data, error: failure } = await api.POST('/api/tokens', {
        body: {
          name: name.trim(),
          // In the order the list shows them; a permission a newer server knows goes back as it came.
          permissions: [...offered, ...extra].filter((p) => chosen.includes(p)) as PermissionName[],
        },
      });
      if (data === undefined) {
        setError(errorMessage(failure) ?? t`The server did not create the token.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: TOKENS_KEY });
      onCreated(data as NewToken);
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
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
          void submit();
        }}
      >
        <TextField
          label={t`Name`}
          name="name"
          autoFocus
          isRequired
          maxLength={100}
          description={t`What uses it, such as shelf-display.`}
          value={name}
          onChange={setName}
          validate={(value) => (value.trim() === '' ? t`Give the token a name.` : null)}
        />
        <fieldset className="m-0 flex min-w-0 flex-col border-0 p-0">
          <legend className="p-0 font-medium text-meta text-muted">
            <Trans>Permissions</Trans>
          </legend>
          <p className="m-0 mb-1 text-meta text-faint">
            <Trans>Only your own permissions can be given to a token.</Trans>
          </p>
          {[...offered, ...extra].map((permission) => {
            const about = hint(permission);
            return (
              <Checkbox
                key={permission}
                isSelected={chosen.includes(permission)}
                onChange={(on) =>
                  setChosen((previous) =>
                    on ? [...previous, permission] : previous.filter((p) => p !== permission),
                  )
                }
              >
                <span>
                  <span className="mono">{permission}</span>
                  {about !== null && <span className="text-muted"> ({about})</span>}
                </span>
              </Checkbox>
            );
          })}
        </fieldset>
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onPress={() => unsaved.confirmLeave(onCancel)}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="brass" isPending={pending}>
            <Trans>Create token</Trans>
          </Button>
        </div>
      </Form>
      {unsaved.dialog}
    </>
  );
}

/** Revokes a token; resolves to the server's refusal, or null once the list is fresh. */
function useRevokeToken(): (token: Token) => Promise<string | null> {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  return async (token) => {
    const { response, error: failure } = await api.DELETE('/api/tokens/{id}', {
      params: { path: { id: token.id } },
    });
    if (!response.ok) return errorMessage(failure) ?? t`The server did not revoke the token.`;
    await queryClient.invalidateQueries({ queryKey: TOKENS_KEY });
    return null;
  };
}

function useLastUsed(): (token: Token, now: Date) => string {
  const { t } = useLingui();
  const time = useTimeText();
  return (token, now) => {
    if (token.lastUsedAt === null) return t`Never used`;
    const at = new Date(token.lastUsedAt);
    const ago = -secondsUntil(at, now);
    if (ago < 60) return t`Used just now`;
    if (ago < 24 * 60 * 60) {
      const duration = time.duration(ago);
      return t`Used ${duration} ago`;
    }
    const date = time.clock(at, now);
    return t`Used on ${date}`;
  };
}

/** API tokens for scripts and extensions (spec 6.4): created with a subset of your rights, shown once. */
export function TokensPanel({ owned }: { owned: string[] }) {
  const { t } = useLingui();
  const tokens = useQuery(tokensQuery(useApi()));
  const now = useNow(60_000);
  const lastUsed = useLastUsed();
  const fresh = useId();
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<Token | null>(null);
  // Held only here: once this panel forgets it, nobody can see the token again.
  const [created, setCreated] = useState<NewToken | null>(null);
  const list = tokens.data ?? [];
  const revokeToken = useRevokeToken();
  const revokeName = revoking?.name ?? '';
  const createdName = created?.name ?? '';

  return (
    // The tab names the panel, so it has no heading of its own.
    <div className="flex min-w-0 flex-col gap-4">
      <Button onPress={() => setCreating(true)} className="self-start">
        <Add size={16} aria-hidden="true" />
        <Trans>Create token</Trans>
      </Button>
      {created !== null && (
        <section aria-labelledby={fresh} className="surface flex flex-col gap-2 p-4">
          <h3 id={fresh} className="m-0 flex items-center gap-1.5 font-semibold text-body">
            <WarningAlt size={16} aria-hidden="true" className="text-check" />
            <Trans>Copy your new token now</Trans>
          </h3>
          <div className="field mono break-all px-3 py-2.5 text-meta">{created.token}</div>
          <p className="m-0 text-meta text-muted">
            <Trans>
              The token for {createdName} is shown only once. After you close this, nobody can see
              it again.
            </Trans>
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button onPress={() => setCreated(null)}>
              <Trans>Done</Trans>
            </Button>
            <CopyButton
              variant="brass"
              text={created.token}
              label={t`Copy token`}
              aria-label={t`Copy token`}
            />
          </div>
        </section>
      )}

      {tokens.data === undefined ? (
        <p role={tokens.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {tokens.isError ? (
            <Trans>Could not load the tokens.</Trans>
          ) : (
            <Trans>Loading the tokens…</Trans>
          )}
        </p>
      ) : list.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No tokens yet. Scripts and extensions such as a chat bot use them.</Trans>
        </p>
      ) : (
        <ul className="m-0 list-none p-0">
          {list.map((token) => {
            const name = token.name;
            return (
              <li
                key={token.id}
                className="flex items-center justify-between gap-3 border-rule border-t py-2"
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-medium">{name}</span>
                  <span className="mono break-words text-meta text-muted">
                    {token.permissions.join(', ')}
                  </span>
                  <span className="text-meta text-muted">{lastUsed(token, now)}</span>
                </span>
                <Button
                  variant="quietDanger"
                  aria-label={t`Revoke ${name}`}
                  onPress={() => setRevoking(token)}
                >
                  <Trans>Revoke</Trans>
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      <Modal
        title={t`Create token`}
        isOpen={creating}
        onOpenChange={(open) => {
          if (!open) setCreating(false);
        }}
      >
        <CreateToken
          owned={owned}
          onCancel={() => setCreating(false)}
          onCreated={(token) => {
            setCreated(token);
            setCreating(false);
          }}
        />
      </Modal>
      <ConfirmDialog
        title={t`Revoke ${revokeName}?`}
        isOpen={revoking !== null}
        onClose={() => setRevoking(null)}
        confirmLabel={t`Revoke token`}
        confirmIcon={TrashCan}
        onConfirm={() => (revoking === null ? Promise.resolve(null) : revokeToken(revoking))}
      >
        <Trans>Whatever uses this token loses access at once.</Trans>
      </ConfirmDialog>
    </div>
  );
}
