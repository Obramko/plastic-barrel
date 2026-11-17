import { useParams } from '@tanstack/react-router';
import { ConnectChatView } from '../features/account/ConnectChatView.tsx';

/** `/connect/{token}`, the address of a bot's "Connect" button (Google spec 6.2). */
export function ConnectPage() {
  const { token } = useParams({ from: '/connect/$token' });
  return <ConnectChatView token={token} />;
}
