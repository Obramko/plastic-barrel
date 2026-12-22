import { Locked } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, errorMessage, useApi } from '../../app/api.ts';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { USERS_KEY, type User } from './queries.ts';

/**
 * Asks before blocking a person. It names what the farm cannot see through: a bot may run on one of
 * their API tokens, and only the messenger takes them out of a group chat (accounts spec 3.4).
 */
export function BlockUserDialog({ user, onClose }: { user: User | null; onClose: () => void }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const id = user?.id ?? '';
  const name = user?.username ?? '';
  const access = useQuery({
    queryKey: [...USERS_KEY, id, 'access'],
    enabled: user !== null,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/users/{id}/access', {
        params: { path: { id } },
      });
      if (data === undefined) throw new ApiError('GET /api/users/{id}/access', response.status);
      return data;
    },
  });
  const tokens = access.data?.tokens ?? [];
  const groups = access.data?.groupChats ?? [];
  return (
    <ConfirmDialog
      title={t`Block ${name}?`}
      isOpen={user !== null}
      onClose={onClose}
      confirmLabel={t`Block user`}
      confirmIcon={Locked}
      isConfirmDisabled={access.isPending}
      onConfirm={async () => {
        const { response, error } = await api.POST('/api/users/{id}/block', {
          params: { path: { id } },
        });
        if (!response.ok) return errorMessage(error) ?? t`The server did not block the user.`;
        await queryClient.invalidateQueries({ queryKey: USERS_KEY });
        return null;
      }}
    >
      <div className="flex flex-col gap-3">
        <p className="m-0">
          <Trans>
            They are signed out everywhere and cannot sign in. Their access tokens and their own
            chat with the bot stop working, and the farm no longer counts on them for visits.
          </Trans>
        </p>
        <p className="m-0">
          <Trans>Their roles, schedule and history stay, so you can unblock them later.</Trans>
        </p>
        {tokens.length > 0 && (
          <Notice
            text={t`These access tokens stop working. If a bot runs on one of them, it stops too:`}
            items={tokens}
          />
        )}
        {groups.length > 0 && (
          <Notice
            text={t`These group chats keep getting messages. Remove the person from them in the messenger:`}
            items={groups.map((group) => group.title ?? t`a group without a name`)}
          />
        )}
        {access.isError && (
          <p role="alert" className="m-0">
            <Trans>
              Could not load their access tokens and group chats. A bot that runs on one of their
              tokens will stop.
            </Trans>
          </p>
        )}
      </div>
    </ConfirmDialog>
  );
}

function Notice({ text, items }: { text: string; items: string[] }) {
  return (
    <div>
      <p className="m-0">{text}</p>
      <ul className="m-0 mt-1 list-disc pl-5 text-text">
        {items.map((item, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: names repeat, and the list never changes
          <li key={index} className="wrap-anywhere">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}
