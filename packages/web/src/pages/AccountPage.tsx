import { useNavigate, useSearch } from '@tanstack/react-router';
import { AccountView } from '../features/account/AccountView.tsx';

export function AccountPage() {
  const { tab } = useSearch({ from: '/account' });
  const navigate = useNavigate({ from: '/account' });
  return (
    <AccountView
      tab={tab ?? 'general'}
      // Switching tabs replaces the address, so Back leaves the account instead of the tab.
      onTabChange={(next) =>
        void navigate({ search: next === 'general' ? {} : { tab: next }, replace: true })
      }
    />
  );
}
