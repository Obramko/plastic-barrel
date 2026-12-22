import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter, useRouterState } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';
import { Form } from 'react-aria-components';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { TextField } from '../ui/TextField.tsx';
import { ApiError, errorMessage, useApi } from './api.ts';
import { Brand } from './Brand.tsx';
import { LanguageSwitch } from './LanguageSwitch.tsx';
import { ME_KEY } from './session.ts';

const MIN_PASSWORD = 8;

/**
 * The page behind a one-time link that sets a new password (accounts spec 4.1), for anyone who has
 * the link, signed in or not. It signs nobody in: afterwards the person signs in themselves.
 */
export function ResetPassword() {
  const { t } = useLingui();
  const api = useApi();
  const router = useRouter();
  const queryClient = useQueryClient();
  const token = useRouterState({ select: (state) => state.location.hash });
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const link = useQuery({
    queryKey: ['password-reset', token],
    enabled: token !== '' && !done,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async () => {
      const { data, response, error } = await api.POST('/api/auth/password-reset/check', {
        body: { token },
      });
      if (data !== undefined) return { username: data.username, refused: null };
      // A server that is down is worth another try; a refused link is not.
      if (response.status !== 400 && response.status !== 429) {
        throw new ApiError('POST /api/auth/password-reset/check', response.status);
      }
      return { username: null, refused: errorMessage(error) ?? null };
    },
  });

  async function submit() {
    setPending(true);
    setError(null);
    try {
      const { response, error } = await api.POST('/api/auth/password-reset', {
        body: { token, newPassword: next },
      });
      if (response.ok) setDone(true);
      else setError(errorMessage(error) ?? t`The server did not change the password.`);
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  async function leave() {
    // The sessions ended with the old password, this browser's too when it was the same person's.
    await queryClient.invalidateQueries({ queryKey: ME_KEY });
    router.history.replace('/');
  }

  const toSignIn = (
    <Button variant="brass" className="w-full" onPress={() => void leave()}>
      <Trans>Go to sign-in</Trans>
    </Button>
  );
  const username = link.data?.username ?? null;

  let body: ReactNode;
  if (done) {
    body = (
      <>
        <Alert tone="info">
          <Trans>
            Your password is changed, and you are signed out everywhere. Sign in with the new one.
          </Trans>
        </Alert>
        {toSignIn}
      </>
    );
  } else if (token === '' || (link.data !== undefined && username === null)) {
    body = (
      <>
        <Alert tone="error">{link.data?.refused ?? <InvalidLink />}</Alert>
        {toSignIn}
      </>
    );
  } else if (link.isError) {
    body = (
      <>
        <Alert tone="error">
          <Trans>Could not reach the server.</Trans>
        </Alert>
        <Button onPress={() => void link.refetch()} isPending={link.isFetching}>
          <Trans>Try again</Trans>
        </Button>
      </>
    );
  } else if (username === null) {
    body = (
      <p role="status" className="m-0 text-muted">
        <Trans>Checking the link…</Trans>
      </p>
    );
  } else {
    body = (
      <Form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <p className="m-0 text-muted">
          <Trans>
            For <span className="font-semibold text-text wrap-anywhere">{username}</span>. Saving it
            signs you out everywhere.
          </Trans>
        </p>
        {/* Tells a password manager whose password it saves. */}
        <input
          type="text"
          name="username"
          autoComplete="username"
          value={username}
          readOnly
          hidden
        />
        <TextField
          label={t`New password`}
          labelSize="small"
          name="newPassword"
          type="password"
          autoComplete="new-password"
          autoFocus
          isRequired
          description={t`At least 8 characters.`}
          value={next}
          onChange={setNext}
          validate={(value) => (value.length < MIN_PASSWORD ? t`Use at least 8 characters.` : null)}
        />
        <TextField
          label={t`Repeat the new password`}
          labelSize="small"
          name="repeatPassword"
          type="password"
          autoComplete="new-password"
          isRequired
          value={repeat}
          onChange={setRepeat}
          validate={(value) => (value !== next ? t`The new passwords do not match.` : null)}
        />
        {error !== null && <Alert tone="error">{error}</Alert>}
        <Button type="submit" variant="brass" isPending={pending} className="w-full">
          <Trans>Save the new password</Trans>
        </Button>
      </Form>
    );
  }

  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="flex w-full max-w-[360px] flex-col gap-6">
        <Brand height={32} />
        <section aria-labelledby="reset-title" className="surface flex flex-col gap-4 p-6">
          <h1 id="reset-title" className="m-0 font-semibold text-heading">
            <Trans>Set a new password</Trans>
          </h1>
          {body}
        </section>
        <LanguageSwitch />
      </div>
    </main>
  );
}

function InvalidLink() {
  return <Trans>This link is incomplete. Open it again from the message it came in.</Trans>;
}
