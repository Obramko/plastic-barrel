import { Chat } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { type Api, ApiError, errorMessage, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Section } from '../../ui/Section.tsx';
import { LinkedGroups } from './LinkedGroups.tsx';

export const CHANNEL = 'telegram';
const TEXT_LINK =
  'text-text underline decoration-control-edge underline-offset-4 hover:decoration-text';

/**
 * The bot's username once the extension has reported it (spec 4.8.4b), else null. An older server
 * without the route, or one that does not answer, counts as unknown: the code alone still works.
 */
export function botQuery(api: Api) {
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
function pendingBotQuery(api: Api) {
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
    retry: false,
  });
}

/** A Telegram link to the bot; with a code, a deep link that sends `/start CODE` (spec 4.8.4b). */
export function botUrl(username: string, code?: string): string {
  const base = `https://t.me/${encodeURIComponent(username)}`;
  return code === undefined ? base : `${base}?start=${encodeURIComponent(code)}`;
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

/**
 * Farm settings > External services > Telegram: the farm's bot, a different username it reported
 * later, which waits for a decision here, and the linked groups with their day thread settings.
 * Each person links their own chats on their account page.
 */
export function TelegramBot() {
  const api = useApi();
  const answer = useQuery(botQuery(api));
  const bot = answer.data ?? null;
  const pending = useQuery(pendingBotQuery(api)).data ?? null;
  const mention = `@${bot}`;
  return (
    <Section
      title={
        <span className="inline-flex items-center gap-2">
          <Chat size={20} aria-hidden="true" />
          Telegram
        </span>
      }
    >
      {pending !== null && <BotChange current={bot} pending={pending} />}
      {bot !== null && (
        <p className="m-0">
          <Trans>
            The farm’s bot is{' '}
            <a href={botUrl(bot)} target="_blank" rel="noreferrer" className={TEXT_LINK}>
              {mention}
            </a>
            .
          </Trans>
        </p>
      )}
      {answer.isSuccess && bot === null && (
        <p className="m-0 text-muted">
          <Trans>No bot has connected to the server. It is not running or not set up.</Trans>
        </p>
      )}
      <p className="m-0 text-meta text-muted">
        <Trans>Each person links their own chats on their account page, under Notifications.</Trans>
      </p>
      <LinkedGroups
        channel={CHANNEL}
        title={<Trans>Linked groups</Trans>}
        empty={<Trans>No group is linked yet.</Trans>}
      />
    </Section>
  );
}
