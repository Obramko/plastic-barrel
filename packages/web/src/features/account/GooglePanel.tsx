import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useRouter, useRouterState } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { GoogleMark } from '../../app/GoogleButton.tsx';
import { useSignInProviders } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button, buttonClass } from '../../ui/Button.tsx';
import { Section } from '../../ui/Section.tsx';
import { IDENTITIES_KEY, identitiesQuery } from './identities.ts';

type Message = { tone: 'info' | 'error'; text: string } | { tone: 'needsPassword' };

/**
 * What linking brought the browser back with (`/account?google=…`, Google spec 5.4). The address is
 * cleared, so a reload does not say it again.
 */
function useLinkReturn(): Message | null {
  const { t } = useLingui();
  const router = useRouter();
  const location = useRouterState({ select: (state) => state.location });
  const [returned] = useState(() => {
    const search = location.search as Record<string, unknown>;
    return {
      google: search.google,
      user: typeof search.user === 'string' && search.user !== '' ? search.user : null,
    };
  });
  const back = returned.google !== undefined;
  useEffect(() => {
    if (back) router.history.replace(location.pathname);
  }, [back, router, location.pathname]);
  if (returned.google === 'linked')
    return { tone: 'info', text: t`Your Google account is linked.` };
  if (returned.google === 'failed')
    return { tone: 'error', text: t`Linking did not finish. Try again.` };
  if (returned.google === 'taken') {
    const holder = returned.user;
    return {
      tone: 'error',
      text:
        holder === null
          ? t`This Google account is already linked to another farm account.`
          : t`This Google account is already linked to another farm account (${holder}).`,
    };
  }
  return null;
}

/**
 * The Google account linked to the signed-in person, on the General tab of the account page: link
 * one, or unlink it (Google spec 5.4). It is left out while the farm does not offer Google and none
 * is linked.
 */
export function GooglePanel() {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const providers = useSignInProviders();
  const identities = useQuery(identitiesQuery(api));
  const returned = useLinkReturn();
  const [message, setMessage] = useState<Message | null>(null);
  const [pending, setPending] = useState(false);
  const linked = identities.data?.identities.find((identity) => identity.provider === 'google');
  const shown = message ?? returned;

  if (providers.data?.google !== true && linked === undefined && returned === null) return null;

  async function unlink() {
    setPending(true);
    setMessage(null);
    try {
      const { response, error } = await api.DELETE('/api/me/identities/google');
      // Also after a refusal: a 404 means another tab unlinked it already.
      await queryClient.invalidateQueries({ queryKey: IDENTITIES_KEY });
      if (!response.ok) {
        setMessage(
          error?.code === 'password_required'
            ? { tone: 'needsPassword' }
            : { tone: 'error', text: errorMessage(error) ?? t`The server did not unlink Google.` },
        );
      }
    } catch {
      setMessage({ tone: 'error', text: t`Could not reach the server. Try again in a moment.` });
    } finally {
      setPending(false);
    }
  }

  return (
    <Section title="Google">
      <p className="m-0 max-w-prose text-muted">
        <Trans>A linked Google account signs you in without your password.</Trans>
      </p>
      <div className="flex max-w-[40rem] flex-wrap items-center gap-x-4 gap-y-2">
        {identities.data === undefined ? (
          <p role={identities.isError ? 'alert' : 'status'} className="m-0 text-muted">
            {identities.isError ? (
              <Trans>Could not load whether Google is linked.</Trans>
            ) : (
              <Trans>Loading your Google account…</Trans>
            )}
          </p>
        ) : linked === undefined ? (
          <>
            <p className="m-0 text-muted">
              <Trans>Not linked</Trans>
            </p>
            <a href="/api/auth/google/start?purpose=link" className={buttonClass('plain')}>
              <GoogleMark size={16} />
              <Trans>Link Google</Trans>
            </a>
          </>
        ) : (
          <>
            <p className="m-0 min-w-0 wrap-anywhere">{linked.email}</p>
            <Button isPending={pending} onPress={() => void unlink()}>
              <Trans>Unlink</Trans>
            </Button>
          </>
        )}
      </div>
      {shown !== null &&
        (shown.tone === 'needsPassword' ? (
          <Alert tone="error" className="max-w-[40rem]">
            <Trans>Set a password first, or you will have no way to sign in.</Trans>{' '}
            <Link to="/account" search={{ tab: 'password' }} className="text-brass-hi underline">
              <Trans>Open the Password tab</Trans>
            </Link>
          </Alert>
        ) : (
          <Alert tone={shown.tone} className="max-w-[40rem]">
            {shown.text}
          </Alert>
        ))}
    </Section>
  );
}
