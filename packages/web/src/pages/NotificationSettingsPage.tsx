import { useNavigate, useSearch } from '@tanstack/react-router';
import { NotificationSettingsView } from '../features/notification-settings/NotificationSettingsView.tsx';

export function NotificationSettingsPage() {
  const { section } = useSearch({ from: '/notification-settings' });
  const navigate = useNavigate({ from: '/notification-settings' });
  return (
    <NotificationSettingsView
      section={section ?? 'what-and-when'}
      // Switching sections replaces the address, so Back leaves the page instead of the section.
      onSectionChange={(next) => void navigate({ search: { section: next }, replace: true })}
    />
  );
}
