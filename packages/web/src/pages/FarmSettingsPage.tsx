import { useNavigate, useSearch } from '@tanstack/react-router';
import { FarmSettingsView } from '../features/settings/FarmSettingsView.tsx';
import {
  EXTERNAL_SERVICE_SECTIONS,
  type ExternalServiceSection,
  SYSTEM_SECTIONS,
  type SystemSection,
} from '../features/settings/settingsTabs.ts';

export function FarmSettingsPage() {
  const { tab, section } = useSearch({ from: '/settings' });
  const navigate = useNavigate({ from: '/settings' });
  return (
    <FarmSettingsView
      tab={tab ?? 'general'}
      externalSection={EXTERNAL_SERVICE_SECTIONS.find(
        (name): name is ExternalServiceSection => name === section,
      )}
      systemSection={SYSTEM_SECTIONS.find((name): name is SystemSection => name === section)}
      // The section is kept too, so a sign-in after a restore comes back to it.
      onSystemSectionChange={(next) =>
        void navigate({ search: { tab: 'system', section: next }, replace: true })
      }
      // Switching tabs replaces the address, so Back leaves the settings instead of the tab.
      onTabChange={(next) =>
        void navigate({ search: next === 'general' ? {} : { tab: next }, replace: true })
      }
    />
  );
}
