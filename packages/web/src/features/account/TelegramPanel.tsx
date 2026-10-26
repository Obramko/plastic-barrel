import { Chat } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { type Api, ApiError, errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { CopyButton } from '../../ui/CopyButton.tsx';
import { Section } from '../../ui/Section.tsx';

type Link =
  paths['/api/channel-links/mine']['get']['responses'][200]['content']['application/json'][number];

const CHANNEL = 'telegram';
const LINKS_KEY = ['channel-links', 'mine'] as const;

function linksQuery(api: Api) {
  return queryOptions({
    queryKey: LINKS_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/channel-links/mine');
      if (data === undefined) throw new ApiError('GET /api/channel-links/mine', response.status);
      return data;
    },
  });
}

function LinkedChat({ link }: { link: Link }) {
  const { i18n, t } = useLingui();
  const dates = useDates();
  const api = useApi();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const address = link.address;
  const name =
    link.channel === CHANNEL ? t`Telegram chat ${address}` : `${link.channel} ${address}`;
  let language: string | null = null;
  try {
    language =
      link.locale === null
        ? null
        : (new Intl.DisplayNames([i18n.locale], { type: 'language' }).of(link.locale) ?? null);
  } catch {
    language = link.locale;
  }
  const date = dates.format(new Date(link.createdAt), { day: 'numeric', month: 'short' });

  async function unlink() {
    setPending(true);
    setError(null);
    try {
      const { response, error: failure } = await api.DELETE(
        '/api/channel-links/mine/{channel}/{address}',
        { params: { path: { channel: link.channel, address: link.address } } },
      );
      if (!response.ok) {
        setError(errorMessage(failure) ?? t`The server did not unlink the chat.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: LINKS_KEY });
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <li className="flex flex-col gap-1 border-rule border-t py-2">
      <div className="flex min-h-11 items-center justify-between gap-3">
        <span className="flex min-w-0 flex-col leading-tight">
          <span>{name}</span>
          <span className="text-meta text-muted">
            {language === null ? (
              <Trans>Linked on {date}</Trans>
            ) : (
              <Trans>
                {language}, linked on {date}
              </Trans>
            )}
          </span>
        </span>
        <Button isPending={pending} onPress={() => void unlink()} aria-label={t`Unlink ${name}`}>
          <Trans>Unlink</Trans>
        </Button>
      </div>
      {error !== null && <Alert tone="error">{error}</Alert>}
    </li>
  );
}

/**
 * Links Telegram chats to this account (spec 4.8.4): a one-time code to send to the farm's bot, and
 * the chats linked so far. Codes come only from a signed-in browser session; the server says so.
 */
export function TelegramPanel() {
  const { t } = useLingui();
  const dates = useDates();
  const api = useApi();
  const queryClient = useQueryClient();
  const now = useNow(5_000);
  const links = useQuery(linksQuery(api));
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const expired = code !== null && new Date(code.expiresAt).getTime() <= now.getTime();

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
      // A chat linked with the previous code shows up once the list is fetched again.
      void queryClient.invalidateQueries({ queryKey: LINKS_KEY });
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  const command = code === null ? '' : `/link ${code.code}`;
  const until = code === null ? '' : dates.time(new Date(code.expiresAt));
  const list = links.data ?? [];

  return (
    <Section
      title={
        <span className="inline-flex items-center gap-2">
          <Chat size={20} aria-hidden="true" />
          Telegram
        </span>
      }
    >
      {code !== null && !expired ? (
        <div className="surface flex flex-col gap-2 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="mono font-medium text-title text-text tracking-[0.18em]">
              {code.code}
            </span>
            <CopyButton text={command} aria-label={t`Copy the link command`} />
          </div>
          <p className="m-0 text-meta text-muted">
            <Trans>
              Send <span className="mono text-text">{command}</span> to the farm’s bot by{' '}
              <span className="mono text-text">{until}</span>.
            </Trans>
          </p>
        </div>
      ) : (
        <div className="flex flex-col items-start gap-2">
          <p className="m-0 text-muted">
            {expired ? (
              <Trans>The code has expired. Get a new one.</Trans>
            ) : (
              <Trans>
                Get a one-time code and send it to the farm’s bot. The chat then receives what you
                may see.
              </Trans>
            )}
          </p>
          <Button variant="brass" isPending={pending} onPress={() => void getCode()}>
            <Trans>Get a link code</Trans>
          </Button>
        </div>
      )}
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-col gap-1">
        <span className="font-medium text-meta text-muted">
          <Trans>Linked chats</Trans>
        </span>
        {links.data === undefined ? (
          <p className="m-0 text-muted">
            {links.isError ? (
              <Trans>Could not load the linked chats.</Trans>
            ) : (
              <Trans>Loading the linked chats…</Trans>
            )}
          </p>
        ) : list.length === 0 ? (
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
