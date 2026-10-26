import { Chat } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { type Api, ApiError, errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { Button } from '../../ui/Button.tsx';
import { CopyButton } from '../../ui/CopyButton.tsx';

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
  const date = i18n.date(new Date(link.createdAt), { day: 'numeric', month: 'short' });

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
    <li className="flex flex-col gap-1 border-line border-t py-1.5">
      <div className="flex min-h-11 items-center justify-between gap-3">
        <span className="flex min-w-0 flex-col leading-tight">
          <span>{name}</span>
          <span className="text-[12px] text-muted">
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
      {error !== null && (
        <p role="alert" className="m-0 text-check">
          {error}
        </p>
      )}
    </li>
  );
}

/**
 * Links Telegram chats to this account (spec 4.8.4): a one-time code to send to the farm's bot, and
 * the chats linked so far. Codes come only from a signed-in browser session; the server says so.
 */
export function TelegramPanel() {
  const { i18n, t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const now = useNow(5_000);
  const links = useQuery(linksQuery(api));
  const titleId = useId();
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
  const until =
    code === null
      ? ''
      : i18n.date(new Date(code.expiresAt), {
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        });
  const list = links.data ?? [];

  return (
    <section
      aria-labelledby={titleId}
      className="panel flex flex-col gap-3 px-4 pt-4 pb-[18px] desk:px-5"
    >
      <h2 id={titleId} className="m-0 flex items-center gap-2 font-semibold text-[16px]">
        <Chat size={16} aria-hidden="true" />
        Telegram
      </h2>
      {code !== null && !expired ? (
        <div className="well flex flex-col gap-2 px-4 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="mono font-medium text-[28px] text-brass-hi tracking-[0.18em]">
              {code.code}
            </span>
            <CopyButton text={command} aria-label={t`Copy the link command`} />
          </div>
          <p className="m-0 text-cap text-muted">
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
      {error !== null && (
        <p role="alert" className="m-0 rounded-nested bg-check-tint px-3 py-2.5 text-check">
          {error}
        </p>
      )}
      <div className="flex flex-col gap-1 pt-1">
        <span className="font-medium text-cap text-muted">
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
    </section>
  );
}
