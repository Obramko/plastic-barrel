import { Trans, useLingui } from '@lingui/react/macro';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';
import { type Api, ApiError, useApi } from '../../app/api.ts';
import { Button } from '../../ui/Button.tsx';
import { chatName } from '../account/chatName.ts';
import {
  type GroupChannel,
  type SpaceSettings,
  SpaceSettingsDialog,
} from './SpaceSettingsDialog.tsx';

/** The group chats linked to a channel's bot, with their settings. */
export function groupChatsQuery(api: Api, channel: GroupChannel) {
  return queryOptions({
    queryKey: ['channel-links', channel, 'all'],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/channel-links', {
        params: { query: { channel } },
      });
      if (data === undefined) throw new ApiError('GET /api/channel-links', response.status);
      return data.filter((link) => link.chatKind === 'group');
    },
  });
}

/**
 * The group chats linked to a channel's bot (Google Chat spaces, Telegram groups), each with who
 * linked it, what its day thread does and **Configure**, which opens its settings (Google spec 8.7).
 */
export function LinkedGroups({
  channel,
  title,
  empty,
}: {
  channel: GroupChannel;
  /** The list's heading, such as "Linked spaces". */
  title: ReactNode;
  /** What the list says while no group is linked. */
  empty: ReactNode;
}) {
  const { i18n, t } = useLingui();
  const api = useApi();
  const [configuring, setConfiguring] = useState<string | null>(null);
  const groups = useQuery(groupChatsQuery(api, channel));

  /** What a group's row says of its day thread. */
  function dayThreadLine(settings: SpaceSettings | null): string | null {
    if (settings === null) return null;
    if (settings.dayThread === 'off') return t`no day thread`;
    if (settings.openAt === 'first_on_shift') return t`day thread with the first person on shift`;
    const at = settings.openAt;
    return t`day thread at ${at}`;
  }

  return (
    <div className="flex flex-col gap-1">
      <span className="font-medium text-meta text-muted">{title}</span>
      <p className="m-0 max-w-prose text-meta text-muted">
        <Trans>
          What each group gets is under{' '}
          <Link
            to="/notification-settings"
            search={{ section: 'groups' }}
            className="text-text underline decoration-control-edge underline-offset-4 hover:decoration-text"
          >
            Notification settings
          </Link>
          .
        </Trans>
      </p>
      {groups.data === undefined || groups.data.length === 0 ? (
        <p className="m-0 max-w-prose text-muted">{empty}</p>
      ) : (
        <ul className="m-0 list-none p-0">
          {groups.data.map((group) => {
            // A group is named as it is in its chat app.
            const name = group.title ?? chatName(i18n, { ...group, channel });
            const by = group.username;
            const thread = dayThreadLine(group.settings);
            return (
              <li
                key={group.address}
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
                  isDisabled={group.settings === null}
                  onPress={() => setConfiguring(group.address)}
                >
                  <Trans>Configure</Trans>
                </Button>
                {group.settings !== null && (
                  <SpaceSettingsDialog
                    channel={channel}
                    name={name}
                    address={group.address}
                    settings={group.settings}
                    isOpen={configuring === group.address}
                    onClose={() => setConfiguring(null)}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
