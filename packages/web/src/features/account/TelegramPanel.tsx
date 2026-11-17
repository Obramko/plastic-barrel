import { Chat, Launch } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import { type Api, ApiError, errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button, buttonClass } from '../../ui/Button.tsx';
import { CopyButton } from '../../ui/CopyButton.tsx';
import { QrCode } from '../../ui/QrCode.tsx';
import { Section } from '../../ui/Section.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { botQuery, botUrl, CHANNEL } from '../settings/TelegramBot.tsx';
import { chatName } from './chatName.ts';

type Link =
  paths['/api/channel-links/mine']['get']['responses'][200]['content']['application/json'][number];

const LINKS_KEY = ['channel-links', 'mine'] as const;
/** While a code is shown, the linked chats are fetched this often, to notice the scan. */
const POLL_MS = 3_000;
const TEXT_LINK =
  'text-text underline decoration-control-edge underline-offset-4 hover:decoration-text';

/** One link as it stands; relinking a chat gives it a new `createdAt` and so a new key. */
function linkKey(link: Link): string {
  return `${link.channel}/${link.address}/${link.createdAt}`;
}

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
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameId = useId();
  const name = chatName(i18n, link);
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

  // Off, the chat stays linked and its buttons work; only new messages stop (Google spec 6.1).
  async function setNotify(notify: boolean) {
    setSwitching(true);
    setError(null);
    try {
      const { data, error: failure } = await api.PATCH('/api/channel-links/{channel}/{address}', {
        params: { path: { channel: link.channel, address: link.address } },
        body: { notify },
      });
      if (data === undefined) {
        setError(errorMessage(failure) ?? t`The server did not change the chat.`);
        return;
      }
      queryClient.setQueryData<Link[]>(LINKS_KEY, (links) =>
        links?.map((each) =>
          each.channel === link.channel && each.address === link.address
            ? { ...each, notify: data.notify }
            : each,
        ),
      );
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setSwitching(false);
    }
  }

  return (
    <li className="flex flex-col gap-1 border-rule border-t py-2">
      <div className="flex min-h-11 items-center justify-between gap-3">
        <span className="flex min-w-0 flex-col leading-tight">
          <span id={nameId} className="wrap-anywhere">
            {name}
          </span>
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
      <Switch
        isSelected={link.notify}
        isDisabled={switching}
        onChange={(notify) => void setNotify(notify)}
        aria-describedby={nameId}
        className="self-start"
      >
        <Trans>Send notifications here</Trans>
      </Switch>
      {error !== null && <Alert tone="error">{error}</Alert>}
    </li>
  );
}

/** Why the panel shows no QR code: the bot reports its username when it starts (spec 4.8.4b). */
function NoBotHint() {
  return (
    <p className="m-0 text-meta text-muted">
      <Trans>
        No QR code yet: the farm’s bot has not connected to the server. It is not running or not set
        up.
      </Trans>
    </p>
  );
}

/**
 * Links Telegram chats to this account (spec 4.8.4): a one-time code to send to the farm's bot, and
 * the chats linked so far. Once the bot has reported its username, the panel also links to the bot
 * and, with a code, to a deep link that links the chat on "Start", each with a QR code for a phone.
 * Codes come only from a signed-in browser session; the server says so.
 */
export function TelegramPanel() {
  const { i18n, t } = useLingui();
  const dates = useDates();
  const api = useApi();
  const queryClient = useQueryClient();
  const now = useNow(5_000);
  const [code, setCode] = useState<{
    code: string;
    expiresAt: string;
    /** The links that existed when the code was given; any other link was made with it. */
    known: Set<string>;
  } | null>(null);
  const [linked, setLinked] = useState<Link | null>(null);
  const expired = code !== null && new Date(code.expiresAt).getTime() <= now.getTime();
  const links = useQuery({
    ...linksQuery(api),
    refetchInterval: code !== null && !expired ? POLL_MS : false,
  });
  const botAnswer = useQuery(botQuery(api));
  const bot = botAnswer.data ?? null;
  /** The server answered that no bot has reported: say why there is no QR code. */
  const noBot = botAnswer.isSuccess && bot === null;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A scan links the chat in Telegram, not here: once a new link shows up, the code is used.
  useEffect(() => {
    if (code === null || links.data === undefined) return;
    const fresh = links.data.find(
      (link) => link.channel === CHANNEL && !code.known.has(linkKey(link)),
    );
    if (fresh === undefined) return;
    setCode(null);
    setLinked(fresh);
  }, [code, links.data]);

  async function getCode() {
    setPending(true);
    setError(null);
    setLinked(null);
    try {
      const { data, error: failure } = await api.POST('/api/channel-links/codes', {
        body: { channel: CHANNEL },
      });
      if (data === undefined) {
        setError(errorMessage(failure) ?? t`The server did not give a code.`);
        return;
      }
      // Fetched again, so a chat linked with an earlier code is not taken for this one.
      let current = links.data ?? [];
      try {
        current = await queryClient.fetchQuery({ ...linksQuery(api), staleTime: 0 });
      } catch {
        // The cached list will do; polling fetches it again.
      }
      setCode({
        code: data.code,
        expiresAt: String(data.expiresAt),
        known: new Set(current.map(linkKey)),
      });
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  const linkedName = linked === null ? null : chatName(i18n, linked);
  const command = code === null ? '' : `/link ${code.code}`;
  const until = code === null ? '' : dates.time(new Date(code.expiresAt));
  const list = links.data ?? [];
  const handle = bot === null ? '' : `@${bot}`;
  const botLink = bot === null ? '' : botUrl(bot);
  const deepLink = bot === null || code === null ? '' : botUrl(bot, code.code);
  const qrLabel = (url: string) => t`QR code of ${url}`;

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
        <div className="surface flex flex-wrap items-start gap-4 p-4">
          {bot !== null && (
            <QrCode value={deepLink} label={qrLabel(deepLink)} className="size-40 shrink-0" />
          )}
          <div className="flex min-w-0 flex-1 basis-60 flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="mono font-medium text-title text-text tracking-[0.18em]">
                {code.code}
              </span>
              <CopyButton text={command} aria-label={t`Copy the link command`} />
            </div>
            {bot !== null && (
              <a
                href={deepLink}
                target="_blank"
                rel="noreferrer"
                className={`${buttonClass('brass')} self-start`}
              >
                <Trans>Open in Telegram</Trans>
                <Launch size={16} aria-hidden="true" />
              </a>
            )}
            <p className="m-0 text-meta text-muted">
              {bot === null ? (
                <Trans>
                  Send <span className="mono text-text">{command}</span> to the farm’s bot by{' '}
                  <span className="mono text-text">{until}</span>.
                </Trans>
              ) : (
                <Trans>
                  Scan the QR code with your phone or open the link, then press Start in Telegram.
                  Or send <span className="mono text-text">{command}</span> to{' '}
                  <span className="mono text-text">{handle}</span> by{' '}
                  <span className="mono text-text">{until}</span>.
                </Trans>
              )}
            </p>
            {noBot && <NoBotHint />}
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-start gap-4">
          {bot !== null && (
            <QrCode value={botLink} label={qrLabel(botLink)} className="size-28 shrink-0" />
          )}
          <div className="flex min-w-0 flex-1 basis-60 flex-col items-start gap-2">
            {linkedName !== null && (
              <p role="status" className="m-0 font-medium text-text">
                <Trans>Linked: {linkedName}</Trans>
              </p>
            )}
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
            {noBot && <NoBotHint />}
            {bot !== null && (
              <p className="m-0 text-muted">
                <Trans>
                  The farm’s bot:{' '}
                  <a href={botLink} target="_blank" rel="noreferrer" className={TEXT_LINK}>
                    {handle}
                  </a>
                </Trans>
              </p>
            )}
            <Button variant="brass" isPending={pending} onPress={() => void getCode()}>
              <Trans>Get a link code</Trans>
            </Button>
          </div>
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
