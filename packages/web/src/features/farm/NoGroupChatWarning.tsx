import { Trans } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';

const GROUP_CHATS_KEY = ['channel-links', 'group-chats'] as const;

/**
 * A warning under the choice of whom to tell, when that choice reaches only the group chats and
 * the farm has none: nobody would hear of it (notifications design, section 9). Asks the server
 * only once the choice is made; while the count is unknown it says nothing.
 */
export function NoGroupChatWarning({ onlyGroupChats }: { onlyGroupChats: boolean }) {
  const api = useApi();
  const groupChats = useQuery({
    queryKey: GROUP_CHATS_KEY,
    enabled: onlyGroupChats,
    queryFn: async () => {
      const { data } = await api.GET('/api/channel-links/group-chats');
      return data?.count ?? null;
    },
  });
  if (!onlyGroupChats || groupChats.data !== 0) return null;
  return (
    <Alert tone="warning">
      <Trans>The farm has no group chat, so nobody will be told.</Trans>
    </Alert>
  );
}
