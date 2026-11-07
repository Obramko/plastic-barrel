import { useNavigate, useSearch } from '@tanstack/react-router';
import { FarmSettingsView } from '../features/settings/FarmSettingsView.tsx';

export function FarmSettingsPage() {
  const { tab, section } = useSearch({ from: '/settings' });
  const navigate = useNavigate({ from: '/settings' });
  return (
    <FarmSettingsView
      tab={tab ?? 'general'}
      externalSection={section}
      // Switching tabs replaces the address, so Back leaves the settings instead of the tab.
      onTabChange={(next) =>
        void navigate({ search: next === 'general' ? {} : { tab: next }, replace: true })
      }
    />
  );
}
