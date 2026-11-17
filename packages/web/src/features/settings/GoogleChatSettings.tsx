import { CheckmarkOutline, CircleDash, DocumentImport } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { FileTrigger } from 'react-aria-components';
import { ApiError, errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { SETTINGS_KEY } from '../../app/settings.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { Section } from '../../ui/Section.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { chatName } from '../account/chatName.ts';
import { type SpaceSettings, SpaceSettingsDialog } from './SpaceSettingsDialog.tsx';

const CHANNEL = 'google-chat';
const GOOGLE_KEY = [...SETTINGS_KEY, 'google'] as const;
const BOT_KEY = ['channel-links', CHANNEL, 'bot'] as const;
const SPACES_KEY = ['channel-links', CHANNEL, 'all'] as const;
/** The bot reports at most once a minute; the state follows it without a reload. */
const BOT_POLL_MS = 60_000;

type KeyState =
  paths['/api/settings/google']['get']['responses'][200]['content']['application/json']['serviceAccountKey'];

/** The largest key file the server takes; a real one is about 2.4 kB. */
const MAX_KEY_BYTES = 16_384;

/**
 * The Google Chat part of the Google page (Google spec 4.3): the service account key, which is
 * write-only (the page shows the account's email and when it was saved), the bot's state from its
 * last report, and the spaces linked to the bot.
 */
export function GoogleChatSettings({
  keyState,
  eventUrl,
}: {
  keyState: KeyState;
  eventUrl: string | null;
}) {
  const { i18n, t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const dates = useDates();
  const now = useNow(BOT_POLL_MS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [configuring, setConfiguring] = useState<string | null>(null);

  const bot = useQuery({
    queryKey: BOT_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/channel-links/{channel}/bot', {
        params: { path: { channel: CHANNEL } },
      });
      if (data === undefined)
        throw new ApiError('GET /api/channel-links/google-chat/bot', response.status);
      return data;
    },
    refetchInterval: BOT_POLL_MS,
  });
  const spaces = useQuery({
    queryKey: SPACES_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/channel-links', {
        params: { query: { channel: CHANNEL } },
      });
      if (data === undefined) throw new ApiError('GET /api/channel-links', response.status);
      return data.filter((link) => link.chatKind === 'group');
    },
  });

  /** Sends a chosen key file to the server, which checks it and keeps it encrypted. */
  async function upload(file: File) {
    setError(null);
    if (file.size > MAX_KEY_BYTES) {
      setError(t`That file is too big for a service account key. Choose the JSON key file.`);
      return;
    }
    setBusy(true);
    try {
      const value = await file.text();
      const { data, error: failure } = await api.PUT('/api/settings/google/service-account-key', {
        body: { value },
      });
      if (data === undefined) {
        setError(errorMessage(failure) ?? t`The server did not take the key file.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: GOOGLE_KEY });
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setBusy(false);
    }
  }

  async function removeKey(): Promise<string | null> {
    const { data, error: failure } = await api.DELETE('/api/settings/google/service-account-key');
    if (data === undefined) return errorMessage(failure) ?? t`The server did not remove the key.`;
    await queryClient.invalidateQueries({ queryKey: GOOGLE_KEY });
    return null;
  }

  /** What a space's row says of its day thread. */
  function dayThreadLine(settings: SpaceSettings | null): string | null {
    if (settings === null) return null;
    if (settings.dayThread === 'off') return t`no day thread`;
    if (settings.openAt === 'first_on_shift') return t`day thread with the first person on shift`;
    const at = settings.openAt;
    return t`day thread at ${at}`;
  }

  const missing = [
    ...(eventUrl === null ? [t`the farm’s public address`] : []),
    ...(keyState.configured ? [] : [t`the service account key`]),
  ].join(', ');
  const lastEventAt = bot.data?.lastEventAt ?? null;
  let lastRequest: string | null = null;
  if (lastEventAt !== null) {
    const at = new Date(lastEventAt);
    const time = dates.time(at);
    const day = dates.format(at, { day: 'numeric', month: 'short' });
    lastRequest =
      dates.day(at) === dates.day(now)
        ? t`Last request from Google at ${time}`
        : t`Last request from Google on ${day} at ${time}`;
  }
  const savedOn =
    keyState.updatedAt === null
      ? null
      : dates.format(new Date(keyState.updatedAt), { dateStyle: 'medium' });

  const chooseFile = (label: string) => (
    <FileTrigger
      acceptedFileTypes={['.json', 'application/json']}
      onSelect={(files) => {
        const file = files?.[0];
        if (file !== undefined) void upload(file);
      }}
    >
      <Button isPending={busy}>
        <DocumentImport size={16} aria-hidden="true" />
        {label}
      </Button>
    </FileTrigger>
  );

  return (
    <Section title={t`Google Chat`}>
      <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1">
        {missing !== '' ? (
          <>
            <StatusMark icon={CircleDash} tone="text-muted" label={t`Off`} truncate={false} />
            <span className="text-muted">· {t`Not set: ${missing}`}</span>
          </>
        ) : lastRequest === null ? (
          <>
            <StatusMark
              icon={CircleDash}
              tone="text-muted"
              label={t`Waiting for Google`}
              truncate={false}
            />
            <span className="text-muted">
              · <Trans>No request from Google has reached the bot yet.</Trans>
            </span>
          </>
        ) : (
          <>
            <StatusMark
              icon={CheckmarkOutline}
              tone="text-done"
              label={t`The bot is reachable`}
              truncate={false}
            />
            <span className="text-muted">· {lastRequest}</span>
          </>
        )}
      </p>
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          The farm’s Chat app sends notifications with buttons to people’s direct messages and keeps
          a day thread in the spaces it is added to. It runs as the google-chat service next to the
          server.
        </Trans>
      </p>
      <div className="flex flex-col gap-1.5">
        <span className="font-semibold text-heading">
          <Trans>Service account key</Trans>
        </span>
        {keyState.configured ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="mono wrap-anywhere">{keyState.clientEmail}</span>
              <span className="text-meta text-muted">
                {savedOn === null ? <Trans>Saved</Trans> : <Trans>Saved on {savedOn}</Trans>}
              </span>
            </span>
            <div className="flex flex-wrap gap-2">
              {chooseFile(t`Replace file`)}
              <Button variant="danger" onPress={() => setRemoving(true)}>
                <Trans>Remove</Trans>
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-start gap-2">
            <p className="m-0 max-w-prose text-meta text-muted">
              <Trans>The JSON key of the Chat app’s service account, from Google Cloud.</Trans>
            </p>
            {chooseFile(t`Choose the key file`)}
          </div>
        )}
        <p className="m-0 max-w-prose text-meta text-muted">
          <Trans>
            The key is kept encrypted and never leaves the server: the bot gets a pass from the farm
            that lasts an hour.
          </Trans>
        </p>
        {error !== null && <Alert tone="error">{error}</Alert>}
      </div>
      <div className="flex flex-col gap-1">
        <span className="font-medium text-meta text-muted">
          <Trans>Linked spaces</Trans>
        </span>
        {spaces.data === undefined || spaces.data.length === 0 ? (
          <p className="m-0 max-w-prose text-muted">
            <Trans>No space is linked yet.</Trans>
          </p>
        ) : (
          <ul className="m-0 list-none p-0">
            {spaces.data.map((space) => {
              // Under "Linked spaces" a space is named as it is in Chat.
              const name = space.title ?? chatName(i18n, { ...space, channel: CHANNEL });
              const by = space.username;
              const thread = dayThreadLine(space.settings);
              return (
                <li
                  key={space.address}
                  className="flex min-h-11 items-center justify-between gap-3 border-rule border-t py-2"
                >
                  <span className="flex min-w-0 flex-col leading-tight">
                    <span className="wrap-anywhere">{name}</span>
                    <span className="text-meta text-muted">
                      <Trans>Linked by {by}</Trans>
                      {thread === null ? null : ` · ${thread}`}
                    </span>
                  </span>
                  <Button
                    aria-label={t`Configure ${name}`}
                    isDisabled={space.settings === null}
                    onPress={() => setConfiguring(space.address)}
                  >
                    <Trans>Configure</Trans>
                  </Button>
                  {space.settings !== null && (
                    <SpaceSettingsDialog
                      name={name}
                      address={space.address}
                      settings={space.settings}
                      isOpen={configuring === space.address}
                      onClose={() => setConfiguring(null)}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <ConfirmDialog
        title={t`Remove the service account key?`}
        isOpen={removing}
        onClose={() => setRemoving(false)}
        confirmLabel={t`Remove the key`}
        onConfirm={removeKey}
      >
        <Trans>The Google Chat bot stops sending messages until a new key is saved.</Trans>
      </ConfirmDialog>
    </Section>
  );
}
