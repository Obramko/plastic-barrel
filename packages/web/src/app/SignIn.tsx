import { Screen } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useRouter, useRouterState } from '@tanstack/react-router';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { Form } from 'react-aria-components';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { TextField } from '../ui/TextField.tsx';
import { tooManyAttemptsText } from './api.ts';
import { Brand } from './Brand.tsx';
import { GoogleLink } from './GoogleButton.tsx';
import { LanguageSwitch } from './LanguageSwitch.tsx';
import { PasskeyButton } from './PasskeyButton.tsx';
import { browserHasPasskeys } from './passkeySupport.ts';
import { rememberReturnPath } from './returnPath.ts';
import {
  TooManyAttemptsError,
  useSignIn,
  useSignInProviders,
  WrongCredentialsError,
} from './session.ts';

export interface SignInProps {
  /** Turns this browser into a kiosk screen and shows the connect screen (kiosk design, section 3). */
  onKioskMode?: () => void;
}

/** A line between the parts of the page, with "or" in the middle. */
function OrRule() {
  return (
    <div className="flex items-center gap-3 text-meta text-muted">
      <span className="h-px flex-1 bg-rule" />
      <Trans>or</Trans>
      <span className="h-px flex-1 bg-rule" />
    </div>
  );
}

/**
 * Why sign-in with Google brought the browser back here, from the address the server sent it to
 * (`/?signIn=…`, Google spec 5.2 and 5.8); null when it did not.
 */
function useGoogleReturn(): ReactNode {
  const { t } = useLingui();
  const router = useRouter();
  const location = useRouterState({ select: (state) => state.location });
  const [reason] = useState(() => {
    const search = location.search as Record<string, unknown>;
    const email = typeof search.email === 'string' ? search.email : '';
    return { signIn: search.signIn, email };
  });
  const returned = reason.signIn !== undefined;
  // The message stays on the page, but a reload or a bookmark must not show it again.
  useEffect(() => {
    if (returned) router.history.replace(location.pathname);
  }, [returned, router, location.pathname]);
  if (reason.signIn === 'not_linked') {
    const email = reason.email;
    return (
      <Trans>
        The Google account <span className="font-semibold wrap-anywhere">{email}</span> is not
        linked to any farm account. Sign in with your password and link Google on your account page.
      </Trans>
    );
  }
  if (reason.signIn === 'throttled')
    return t`Too many failed attempts. Wait a few minutes and try again.`;
  if (reason.signIn === 'blocked')
    return t`This account is blocked. Ask whoever looks after the farm to unblock it.`;
  if (reason.signIn === 'failed') return t`Sign in with Google did not finish. Try again.`;
  return null;
}

/**
 * What to do about a forgotten password. The same for everyone and asks for no name, so it cannot
 * tell which accounts exist (accounts spec 4.2).
 */
function ForgotPassword() {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <Button
        variant="quiet"
        className="-ml-4 self-start"
        aria-expanded={open}
        aria-controls={id}
        onPress={() => setOpen(!open)}
      >
        <Trans>Forgot your password?</Trans>
      </Button>
      <div id={id} hidden={!open} className="flex flex-col gap-2 text-meta text-muted">
        <p className="m-0">
          <Trans>
            If you use the farm’s Telegram bot, send it{' '}
            <span className="mono text-text">/password</span> in your own chat with it. It answers
            with a link for a new password.
          </Trans>
        </p>
        <p className="m-0">
          <Trans>Otherwise ask whoever looks after the farm to make you a link.</Trans>
        </p>
      </div>
    </div>
  );
}

/** The sign-in page (`POST /api/auth/login`). On success the session query switches to the app. */
export function SignIn({ onKioskMode }: SignInProps) {
  const { t } = useLingui();
  const signIn = useSignIn();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const providers = useSignInProviders().data;
  const google = providers?.google === true;
  // Browsers allow a passkey at the farm's public address only (accounts spec 5.1).
  const passkeys = providers?.passkeys === window.location.origin && browserHasPasskeys();
  const returned = useGoogleReturn();
  const location = useRouterState({ select: (state) => state.location });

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
          : failure instanceof TooManyAttemptsError
            ? tooManyAttemptsText(failure.retryAfterSec)
            : t`Could not reach the server. Try again in a moment.`,
      );
      setPending(false);
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="flex w-full max-w-[360px] flex-col gap-6">
        <Brand height={32} animate="loop" />
        <section aria-labelledby="sign-in-title" className="surface flex flex-col gap-4 p-6">
          <h1 id="sign-in-title" className="m-0 font-semibold text-heading">
            <Trans>Sign in</Trans>
          </h1>
          {returned != null && error === null && <Alert tone="error">{returned}</Alert>}
          <Form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <TextField
              label={t`Username`}
              labelSize="small"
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
              labelSize="small"
              name="password"
              type="password"
              autoComplete="current-password"
              isRequired
              value={password}
              onChange={setPassword}
              validate={(value) => (value === '' ? t`Enter your password.` : null)}
            />
            {error !== null && <Alert tone="error">{error}</Alert>}
            <Button type="submit" variant="brass" isPending={pending} className="w-full">
              {pending ? <Trans>Signing in…</Trans> : <Trans>Sign in</Trans>}
            </Button>
            <ForgotPassword />
          </Form>
          {(google || passkeys) && <OrRule />}
          {passkeys && <PasskeyButton />}
          {google && (
            <GoogleLink
              href="/api/auth/google/start?purpose=sign-in"
              // Google brings the browser back to `/`; the page opened before comes after that.
              onClick={() => rememberReturnPath(location.href)}
            >
              <Trans>Sign in with Google</Trans>
            </GoogleLink>
          )}
          {onKioskMode !== undefined && (
            <>
              <OrRule />
              <Button onPress={onKioskMode} className="w-full justify-start py-2 text-left">
                <Screen size={20} aria-hidden className="shrink-0" />
                <span className="flex flex-col">
                  <span>
                    <Trans>Kiosk mode</Trans>
                  </span>
                  <span className="text-meta text-muted">
                    <Trans>For a shared screen at the farm</Trans>
                  </span>
                </span>
              </Button>
            </>
          )}
        </section>
        <LanguageSwitch />
      </div>
    </main>
  );
}
