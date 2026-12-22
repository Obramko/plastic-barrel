import { Add, TrashCan } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { Form } from 'react-aria-components';
import { type Api, ApiError, errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { browserHasPasskeys, makePasskey, wasDismissed } from '../../app/passkeySupport.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { Section } from '../../ui/Section.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { identitiesQuery } from './identities.ts';
import { useLastUsed } from './lastUsed.ts';

type Passkeys = paths['/api/me/passkeys']['get']['responses'][200]['content']['application/json'];
type Passkey = Passkeys['passkeys'][number];

const PASSKEYS_KEY = ['passkeys'] as const;

function passkeysQuery(api: Api) {
  return queryOptions({
    queryKey: PASSKEYS_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/me/passkeys');
      if (data === undefined) throw new ApiError('GET /api/me/passkeys', response.status);
      return data;
    },
  });
}

/** Why no passkey can be added here (accounts spec 5.1); null when one can. */
function obstacle({ unavailable, origin }: Passkeys): ReactNode {
  if (unavailable === 'no_address') {
    return (
      <Trans>
        Passkeys cannot work yet: the farm has no public address. It is set in Farm settings.
      </Trans>
    );
  }
  if (unavailable === 'not_https') {
    return (
      <Trans>
        Passkeys cannot work here: the farm’s public address starts with http://, and browsers allow
        passkeys over HTTPS only.
      </Trans>
    );
  }
  if (unavailable === 'ip_address') {
    return (
      <Trans>
        Passkeys cannot work here: the farm’s public address is an IP address, and a passkey needs a
        name such as farm.example.com.
      </Trans>
    );
  }
  if (origin !== null && origin !== window.location.origin) {
    return (
      <Trans>
        Passkeys work only at the farm’s public address. To add one, open{' '}
        <a href={`${origin}/account`} className="wrap-anywhere text-brass-hi underline">
          {origin}
        </a>
        .
      </Trans>
    );
  }
  if (!browserHasPasskeys()) return <Trans>This browser cannot use passkeys.</Trans>;
  return null;
}

/** Names the passkey, asks for the password and then lets the device make it. */
function AddPasskey({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  // Until the server says otherwise the account has a password, as almost every one does.
  const hasPassword = useQuery(identitiesQuery(api)).data?.password !== false;
  const [name, setName] = useState('');
  const [current, setCurrent] = useState('');
  const [wrongCurrent, setWrongCurrent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function add(): Promise<string | null> {
    const refused = t`The server did not add the passkey.`;
    try {
      const options = await api.POST('/api/me/passkeys/options', {
        body: hasPassword ? { currentPassword: current } : {},
      });
      if (options.data === undefined) {
        const message = errorMessage(options.error) ?? refused;
        const code = options.error?.code;
        if (code !== 'wrong_current_password' && code !== 'too_many_attempts') return message;
        setWrongCurrent(message);
        return null;
      }
      const credential = await makePasskey(options.data);
      const { data, error: failure } = await api.POST('/api/me/passkeys', {
        body: { name: name.trim(), credential },
      });
      if (data === undefined) return errorMessage(failure) ?? refused;
      await queryClient.invalidateQueries({ queryKey: PASSKEYS_KEY });
      onDone();
      return null;
    } catch (failure) {
      if (wasDismissed(failure)) return t`Your device did not make a passkey. Try again.`;
      if (failure instanceof Error && failure.name === 'InvalidStateError') {
        return t`This device already has a passkey for your account.`;
      }
      // A request that got no answer fails with a TypeError; anything else comes from the device.
      return failure instanceof TypeError
        ? t`Could not reach the server. Try again in a moment.`
        : t`This device cannot make a passkey for the farm.`;
    }
  }

  return (
    <Form
      className="flex flex-col gap-4"
      validationErrors={wrongCurrent === null ? {} : { currentPassword: wrongCurrent }}
      onSubmit={async (event) => {
        event.preventDefault();
        setPending(true);
        setError(null);
        setWrongCurrent(null);
        setError(await add());
        setPending(false);
      }}
    >
      <TextField
        label={t`Name`}
        name="name"
        autoFocus
        isRequired
        maxLength={60}
        description={t`Which device it is on, such as Phone.`}
        value={name}
        onChange={setName}
        validate={(value) => (value.trim() === '' ? t`Give the passkey a name.` : null)}
      />
      {hasPassword && (
        <TextField
          label={t`Current password`}
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          isRequired
          value={current}
          onChange={(value) => {
            setCurrent(value);
            setWrongCurrent(null);
          }}
          validate={(value) => (value === '' ? t`Enter your current password.` : null)}
        />
      )}
      <p className="m-0 text-muted">
        <Trans>Your device then asks for your fingerprint, face or PIN.</Trans>
      </p>
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onCancel}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" variant="brass" isPending={pending}>
          <Trans>Add passkey</Trans>
        </Button>
      </div>
    </Form>
  );
}

/**
 * The signed-in person's passkeys, on the General tab of the account page (accounts spec 5): add
 * one, see when each was used, remove one. The section shows even where passkeys cannot work, with
 * the reason.
 */
export function PasskeysPanel() {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const now = useNow(60_000);
  const dates = useDates();
  const lastUsed = useLastUsed();
  const query = useQuery(passkeysQuery(api));
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Passkey | null>(null);
  const removeName = removing?.name ?? '';

  async function remove(passkey: Passkey): Promise<string | null> {
    const { response, error } = await api.DELETE('/api/me/passkeys/{id}', {
      params: { path: { id: passkey.id } },
    });
    // Also after a refusal: a 404 means another tab removed it already.
    await queryClient.invalidateQueries({ queryKey: PASSKEYS_KEY });
    return response.ok ? null : (errorMessage(error) ?? t`The server did not remove the passkey.`);
  }

  const why = query.data === undefined ? null : obstacle(query.data);
  return (
    <Section title={t`Passkeys`}>
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          A passkey signs you in with your device’s fingerprint, face or PIN instead of your
          password.
        </Trans>
      </p>
      {query.data === undefined ? (
        <p role={query.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {query.isError ? (
            <Trans>Could not load your passkeys.</Trans>
          ) : (
            <Trans>Loading your passkeys…</Trans>
          )}
        </p>
      ) : (
        <>
          {why !== null && <p className="m-0 max-w-prose">{why}</p>}
          {query.data.passkeys.length > 0 && (
            <ul className="m-0 max-w-[40rem] list-none p-0">
              {query.data.passkeys.map((passkey) => {
                const { name, host } = passkey;
                const added = dates.format(new Date(passkey.createdAt), {
                  day: 'numeric',
                  month: 'short',
                  year: 'numeric',
                });
                return (
                  <li
                    key={passkey.id}
                    className="flex items-center justify-between gap-3 border-rule border-t py-2"
                  >
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="wrap-anywhere font-medium">{name}</span>
                      <span className="text-meta text-muted">
                        <Trans>Added on {added}</Trans> · {lastUsed(passkey.lastUsedAt, now)}
                      </span>
                      {!passkey.works && (
                        <span className="wrap-anywhere text-meta text-check">
                          <Trans>Works only at the farm’s old address, {host}</Trans>
                        </span>
                      )}
                    </span>
                    <Button
                      variant="quietDanger"
                      aria-label={t`Remove ${name}`}
                      onPress={() => setRemoving(passkey)}
                    >
                      <Trans>Remove</Trans>
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
          {why === null && (
            <Button onPress={() => setAdding(true)} className="self-start">
              <Add size={16} aria-hidden="true" />
              <Trans>Add passkey</Trans>
            </Button>
          )}
        </>
      )}
      <Modal title={t`Add passkey`} isOpen={adding} onOpenChange={setAdding}>
        <AddPasskey onDone={() => setAdding(false)} onCancel={() => setAdding(false)} />
      </Modal>
      <ConfirmDialog
        title={t`Remove ${removeName}?`}
        isOpen={removing !== null}
        onClose={() => setRemoving(null)}
        confirmLabel={t`Remove passkey`}
        confirmIcon={TrashCan}
        onConfirm={() => (removing === null ? Promise.resolve(null) : remove(removing))}
      >
        <Trans>
          It no longer signs you in to the farm. Your device may still list it; delete it there too.
        </Trans>
      </ConfirmDialog>
    </Section>
  );
}
