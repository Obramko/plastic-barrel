import { useRouterState } from '@tanstack/react-router';
import { AuthorizeView } from '../features/aiClients/AuthorizeView.tsx';

/** `/authorize?client_id=…`, where an AI client sends the person to be let in (MCP design). */
export function AuthorizePage() {
  const query = useRouterState({ select: (state) => state.location.searchStr });
  return <AuthorizeView key={query} query={query} />;
}
