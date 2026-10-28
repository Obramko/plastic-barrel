import { Chat, Launch } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { type Api, ApiError, errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button, buttonClass } from '../../ui/Button.tsx';
import { CopyButton } from '../../ui/CopyButton.tsx';
import { QrCode } from '../../ui/QrCode.tsx';
import { Section } from '../../ui/Section.tsx';

type Link =
  paths['/api/channel-links/mine']['get']['responses'][200]['content']['application/json'][number];

const CHANNEL = 'telegram';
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

/**
 * The bot's username once the extension has reported it (spec 4.8.4b), else null. An older server
 * without the route, or one that does not answer, counts as unknown: the code alone still works.
 */
function botQuery(api: Api) {
  return queryOptions({
    queryKey: BOT_KEY,
    queryFn: async () => {
      const { data } = await api.GET('/api/channel-links/{channel}/bot', {
        params: { path: { channel: CHANNEL } },
      });
      return data?.username ?? null;
    },
    retry: false,
  });
}

const BOT_KEY = ['channel-links', CHANNEL, 'bot'] as const;
const PENDING_KEY = [...BOT_KEY, 'pending'] as const;

/** A different bot username reported after the one in use, waiting for an admin (spec 4.8.4b). */
function pendingBotQuery(api: Api, enabled: boolean) {
  return queryOptions({
    queryKey: PENDING_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/channel-links/{channel}/bot/pending', {
        params: { path: { channel: CHANNEL } },
      });
      if (!response.ok) {
        throw new ApiError('GET /api/channel-links/{channel}/bot/pending', response.status);
      }
      return data ?? null;
    },
    enabled,
    retry: false,
  });
}

/** A Telegram link to the bot; with a code, a deep link that sends `/start CODE` (spec 4.8.4b). */
function botUrl(username: string, code?: string): string {
  const base = `https://t.me/${encodeURIComponent(username)}`;
  return code === undefined ? base : `${base}?start=${encodeURIComponent(code)}`;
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

type PendingBot = NonNullable<
  paths['/api/channel-links/{channel}/bot/pending']['get']['responses'][200]['content']['application/json']
>;

/**
 * For admins: the bot reported a username other than the one in use. Links keep pointing to the
 * stored bot until the admin uses the new one; they may also keep the old one or clear the bot.
 */
function BotChange({ current, pending }: { current: string | null; pending: PendingBot }) {
  const { t } = useLingui();
  const dates = useDates();
  const api = useApi();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const at = new Date(pending.reportedAt);
  const day = dates.format(at, { day: 'numeric', month: 'short' });
  const time = dates.time(at);
  const by = pending.reportedBy;
  const next = `@${pending.username}`;
  const stored = current === null ? '' : `@${current}`;

  async function act(request: () => Promise<{ response: Response; error?: unknown }>) {
    setBusy(true);
    setError(null);
    try {
      const { response, error: failure } = await request();
      if (!response.ok) {
        setError(errorMessage(failure) ?? t`The server did not change the bot.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: BOT_KEY });
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setBusy(false);
    }
  }
  const path = { params: { path: { channel: CHANNEL } } };

  return (
    <Alert tone="warning">
      <div className="flex flex-col gap-2">
        <p className="m-0">
          <span className="font-medium">
            <Trans>The bot reported a new username.</Trans>
          </span>{' '}
          {current !== null && <Trans>Links point to {stored}.</Trans>}{' '}
          <Trans>
            {next} was reported by {by} on {day} at {time} and is not used until you accept it.
          </Trans>
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="brass"
            isDisabled={busy}
            onPress={() =>
              void act(() =>
                api.POST('/api/channel-links/{channel}/bot/accept', {
                  ...path,
                  body: { username: pending.username },
                }),
              )
            }
          >
            <Trans>Use {next}</Trans>
          </Button>
          {current !== null && (
            <Button
              isDisabled={busy}
              onPress={() =>
                void act(() => api.DELETE('/api/channel-links/{channel}/bot/pending', path))
              }
            >
              <Trans>Keep {stored}</Trans>
            </Button>
          )}
          <Button
            isDisabled={busy}
            onPress={() => void act(() => api.DELETE('/api/channel-links/{channel}/bot', path))}
          >
            <Trans>Clear the bot</Trans>
          </Button>
        </div>
        {error !== null && <p className="m-0 text-err">{error}</p>}
      </div>
    </Alert>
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
 * Codes come only from a signed-in browser session; the server says so. An admin also sees a bot
 * username reported later that differs from the one in use, and decides about it.
 */
export function TelegramPanel() {
  const { t } = useLingui();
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
  const me = useMe().data;
  const admin = me != null && can(me, 'settings.manage');
  const pendingBot = useQuery(pendingBotQuery(api, admin)).data ?? null;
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

  // Named like in LinkedChat, so both share one message.
  const address = linked?.address ?? '';
  const linkedName =
    linked === null
      ? null
      : linked.channel === CHANNEL
        ? t`Telegram chat ${address}`
        : `${linked.channel} ${address}`;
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
      {admin && pendingBot !== null && <BotChange current={bot} pending={pendingBot} />}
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
