import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { CopyButton } from '../../ui/CopyButton.tsx';
import { Section } from '../../ui/Section.tsx';
import { LinkedChat, linksQuery } from './LinkedChats.tsx';

const CHANNEL = 'google-chat';
/** While a code is shown, the linked chats are fetched this often, to notice the link. */
const POLL_MS = 3_000;

/**
 * The person's Google Chat chats on the account page (Google spec 6.1, 7.4), each with its switch.
 * A chat is linked from Google Chat itself: the farm's Chat app answers a first message with a
 * button that opens the farm. A one-time code to send as `/link CODE` works too, as the bot says.
 * The panel shows once the farm runs the bot or the person has a chat.
 */
export function GoogleChatPanel() {
  const { t } = useLingui();
  const api = useApi();
  const dates = useDates();
  const now = useNow(5_000);
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const expired = code !== null && new Date(code.expiresAt).getTime() <= now.getTime();
  const links = useQuery({
    ...linksQuery(api),
    refetchInterval: code !== null && !expired ? POLL_MS : false,
  });
  const bot = useQuery({
    queryKey: ['channel-links', CHANNEL, 'bot'],
    queryFn: async () => {
      const { data } = await api.GET('/api/channel-links/{channel}/bot', {
        params: { path: { channel: CHANNEL } },
      });
      return data ?? null;
    },
  });
  const list = (links.data ?? []).filter((link) => link.channel === CHANNEL);
  const running = bot.data?.username != null;
  if (list.length === 0 && !running) return null;

  async function getCode() {
    setPending(true);
    setError(null);
    try {
      const { data, error: failure } = await api.POST('/api/channel-links/codes', {
        body: { channel: CHANNEL },
      });
      if (data === undefined) {
        setError(errorMessage(failure) ?? t`The server did not give a code.`);
        return;
      }
      setCode({ code: data.code, expiresAt: String(data.expiresAt) });
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  const command = code === null ? '' : `/link ${code.code}`;
  const until = code === null ? '' : dates.time(new Date(code.expiresAt));

  return (
    <Section title={t`Google Chat`}>
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          Write to the farm’s Chat app in a direct message in Google Chat. It answers with a{' '}
          <b>Connect to the farm</b> button that links the chat to this account.
        </Trans>
      </p>
      {code !== null && !expired ? (
        <div className="surface flex min-w-0 flex-col gap-2 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="mono font-medium text-text text-title tracking-[0.18em]">
              {code.code}
            </span>
            <CopyButton text={command} aria-label={t`Copy the link command`} />
          </div>
          <p className="m-0 text-meta text-muted">
            <Trans>
              Send <span className="mono text-text">{command}</span> to the farm’s Chat app by{' '}
              <span className="mono text-text">{until}</span>.
            </Trans>
          </p>
        </div>
      ) : (
        <Button className="self-start" isPending={pending} onPress={() => void getCode()}>
          {expired ? <Trans>Get a new link code</Trans> : <Trans>Get a link code</Trans>}
        </Button>
      )}
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-col gap-1">
        <span className="font-medium text-meta text-muted">
          <Trans>Linked chats</Trans>
        </span>
        {list.length === 0 ? (
          <p className="m-0 text-muted">
            <Trans>No chat is linked yet.</Trans>
          </p>
        ) : (
          <ul className="m-0 list-none p-0">
            {list.map((link) => (
              <LinkedChat key={`${link.channel}/${link.address}`} link={link} />
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}
