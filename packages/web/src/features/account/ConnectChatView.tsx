import { Link as LinkIcon } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { ApiError, errorMessage, useApi } from '../../app/api.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { chatName } from './chatName.ts';

type Outcome = { kind: 'connected'; name: string } | { kind: 'cancelled' } | null;

const TEXT_LINK = 'text-brass-hi underline underline-offset-4';

/**
 * The page a bot's "Connect" button opens (Google spec 6.2): it names the chat the offer links and
 * asks the signed-in person to connect it to their account or not.
 */
export function ConnectChatView({ token }: { token: string }) {
  const { i18n, t } = useLingui();
  const api = useApi();
  const username = useMe().data?.username ?? '';
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Outcome>(null);
  const offer = useQuery({
    queryKey: ['link-offer', token],
    retry: false,
    // Once connected the offer is used up; reading it again would only say so.
    enabled: done === null,
    queryFn: async () => {
      const {
        data,
        error: refused,
        response,
      } = await api.GET('/api/channel-links/offers/{token}', { params: { path: { token } } });
      if (response.status === 400) {
        return { refused: errorMessage(refused) ?? t`This link no longer works.` };
      }
      if (data === undefined) throw new ApiError('GET link offer', response.status);
      return { offer: data };
    },
  });

  async function connect() {
    setPending(true);
    setError(null);
    try {
      const { data, error: refused } = await api.POST('/api/channel-links/offers/{token}/accept', {
        params: { path: { token } },
      });
      if (data === undefined) {
        setError(errorMessage(refused) ?? t`The server did not connect the chat.`);
        return;
      }
      setDone({ kind: 'connected', name: chatName(i18n, data) });
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  const accountLink = (
    <Link to="/notification-settings" search={{ section: 'channels' }} className={TEXT_LINK}>
      <Trans>My channels</Trans>
    </Link>
  );

  let body: React.ReactNode;
  if (done?.kind === 'connected') {
    const name = done.name;
    body = (
      <div className="flex flex-col gap-3">
        <h2 className="m-0 font-semibold text-heading">
          <Trans>Chat connected</Trans>
        </h2>
        <p className="m-0 max-w-prose">
          <Trans>
            {name} now gets what you may see, and its buttons act as you. You can turn its
            notifications off or unlink it under {accountLink}.
          </Trans>
        </p>
      </div>
    );
  } else if (done?.kind === 'cancelled') {
    body = (
      <p role="status" className="m-0 max-w-prose text-muted">
        <Trans>Nothing was connected. You can close this page.</Trans>
      </p>
    );
  } else if (offer.data === undefined) {
    body = (
      <p role={offer.isError ? 'alert' : 'status'} className="m-0 text-muted">
        {offer.isError ? (
          <Trans>Could not load the chat to connect.</Trans>
        ) : (
          <Trans>Loading the chat to connect…</Trans>
        )}
      </p>
    );
  } else if ('refused' in offer.data) {
    body = <Alert tone="error">{offer.data.refused}</Alert>;
  } else {
    const name = chatName(i18n, offer.data.offer);
    body = (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <p className="m-0 text-muted">
            <Trans>The farm’s bot asks to connect this chat to your account, {username}:</Trans>
          </p>
          <p className="m-0 font-semibold text-heading wrap-anywhere">{name}</p>
        </div>
        <p className="m-0 max-w-prose text-muted">
          <Trans>The chat will get what you may see, and its buttons will act as you.</Trans>
        </p>
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap gap-2">
          <Button variant="brass" size="lg" isPending={pending} onPress={() => void connect()}>
            <LinkIcon size={20} aria-hidden />
            <Trans>Connect</Trans>
          </Button>
          <Button size="lg" isDisabled={pending} onPress={() => setDone({ kind: 'cancelled' })}>
            <Trans>Cancel</Trans>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex max-w-[30rem] flex-col gap-4">
      <PageHeader title={t`Connect a chat`} />
      {body}
    </div>
  );
}
