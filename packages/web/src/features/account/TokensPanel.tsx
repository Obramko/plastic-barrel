import { Add, TrashCan, WarningAlt } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Form } from 'react-aria-components';
import { type Api, ApiError, errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { CopyButton } from '../../ui/CopyButton.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { TextField } from '../../ui/TextField.tsx';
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
        maxLength={100}
        description={t`What uses it, such as shelf-display.`}
        value={name}
        onChange={setName}
        validate={(value) => (value.trim() === '' ? t`Give the token a name.` : null)}
      />
      <fieldset className="m-0 flex min-w-0 flex-col border-0 p-0">
        <legend className="p-0 font-medium text-cap text-muted">
          <Trans>Permissions</Trans>
        </legend>
        <p className="m-0 mb-1 text-cap text-faint">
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
      {error !== null && (
        <p role="alert" className="m-0 rounded-nested bg-check-tint px-3 py-2.5 text-check">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onCancel}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" variant="brass" isPending={pending}>
          <Trans>Create token</Trans>
        </Button>
      </div>
    </Form>
  );
}

function RevokeToken({ token, onDone }: { token: Token; onDone: () => void }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function revoke() {
    setPending(true);
    setError(null);
    try {
      const { response, error: failure } = await api.DELETE('/api/tokens/{id}', {
        params: { path: { id: token.id } },
      });
      if (!response.ok) {
        setError(errorMessage(failure) ?? t`The server did not revoke the token.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: TOKENS_KEY });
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
        <Trans>Whatever uses this token loses access at once.</Trans>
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
        <Button variant="danger" isPending={pending} onPress={() => void revoke()}>
          <TrashCan size={16} aria-hidden="true" />
          <Trans>Revoke token</Trans>
        </Button>
      </div>
    </>
  );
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
  const titleId = useId();
  const fresh = useId();
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<Token | null>(null);
  // Held only here: once this panel forgets it, nobody can see the token again.
  const [created, setCreated] = useState<NewToken | null>(null);
  const list = tokens.data ?? [];
  const revokeName = revoking?.name ?? '';
  const createdName = created?.name ?? '';

  return (
    <section
      aria-labelledby={titleId}
      className="panel flex flex-col gap-3 px-4 pt-4 pb-[18px] desk:px-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={titleId} className="m-0 font-semibold text-[16px]">
          <Trans>Access tokens</Trans>
        </h2>
        <Button onPress={() => setCreating(true)}>
          <Add size={16} aria-hidden="true" />
          <Trans>Create token</Trans>
        </Button>
      </div>

      {created !== null && (
        <section
          aria-labelledby={fresh}
          className="nested flex flex-col gap-2 px-3.5 py-3 shadow-[inset_0_0_0_1px_rgb(242_148_82/0.35),var(--shadow-nested)]"
        >
          <h3 id={fresh} className="m-0 flex items-center gap-1.5 font-semibold text-body">
            <WarningAlt size={16} aria-hidden="true" className="text-check" />
            <Trans>Copy your new token now</Trans>
          </h3>
          <div className="well mono break-all px-3 py-2.5 text-cap">{created.token}</div>
          <p className="m-0 text-cap text-check">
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
                className="flex items-center justify-between gap-3 border-line border-t py-2"
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-medium">{name}</span>
                  <span className="mono break-words text-[12px] text-muted">
                    {token.permissions.join(', ')}
                  </span>
                  <span className="text-[12px] text-muted">{lastUsed(token, now)}</span>
                </span>
                <Button
                  variant="quiet"
                  aria-label={t`Revoke ${name}`}
                  onPress={() => setRevoking(token)}
                  className="hover:text-err"
                >
                  <Trans>Revoke</Trans>
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      <Modal
        title={revoking === null ? t`Create token` : t`Revoke ${revokeName}?`}
        isOpen={creating || revoking !== null}
        onOpenChange={(open) => {
          if (open) return;
          setCreating(false);
          setRevoking(null);
        }}
      >
        {revoking !== null ? (
          <RevokeToken token={revoking} onDone={() => setRevoking(null)} />
        ) : (
          <CreateToken
            owned={owned}
            onCancel={() => setCreating(false)}
            onCreated={(token) => {
              setCreated(token);
              setCreating(false);
            }}
          />
        )}
      </Modal>
    </section>
  );
}
