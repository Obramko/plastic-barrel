import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { Form } from 'react-aria-components';
import { Button } from '../ui/Button.tsx';
import { TextField } from '../ui/TextField.tsx';
import { Brand } from './Brand.tsx';
import { LanguageSwitch } from './LanguageSwitch.tsx';
import { useSignIn, WrongCredentialsError } from './session.ts';

/** The sign-in page (`POST /api/auth/login`). On success the session query switches to the app. */
export function SignIn() {
  const { t } = useLingui();
  const signIn = useSignIn();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit() {
    setPending(true);
    setError(null);
    try {
      await signIn(username.trim(), password);
    } catch (failure) {
      setPassword('');
      setError(
        failure instanceof WrongCredentialsError
          ? t`Wrong username or password.`
          : t`Could not reach the server. Try again in a moment.`,
      );
      setPending(false);
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="flex w-full max-w-[360px] flex-col gap-6">
        <Brand height={32} />
        <section aria-labelledby="sign-in-title" className="panel flex flex-col gap-5 p-6">
          <h1 id="sign-in-title" className="m-0 font-semibold text-[20px]">
            <Trans>Sign in</Trans>
          </h1>
          <Form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <TextField
              label={t`Username`}
              name="username"
              autoComplete="username"
              autoFocus
              isRequired
              value={username}
              onChange={setUsername}
              validate={(value) => (value.trim() === '' ? t`Enter your username.` : null)}
            />
            <TextField
              label={t`Password`}
              name="password"
              type="password"
              autoComplete="current-password"
              isRequired
              value={password}
              onChange={setPassword}
              validate={(value) => (value === '' ? t`Enter your password.` : null)}
            />
            {error !== null && (
              <p role="alert" className="m-0 rounded-nested bg-check-tint px-3 py-2.5 text-check">
                {error}
              </p>
            )}
            <Button type="submit" variant="brass" isPending={pending} className="mt-1 w-full">
              {pending ? <Trans>Signing in…</Trans> : <Trans>Sign in</Trans>}
            </Button>
          </Form>
        </section>
        <LanguageSwitch />
      </div>
    </main>
  );
}
