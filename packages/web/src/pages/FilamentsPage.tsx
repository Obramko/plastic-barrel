import { useLingui } from '@lingui/react/macro';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { RequireView } from '../features/access/RequireView.tsx';
import { FilamentsView } from '../features/production/FilamentsView.tsx';

export function FilamentsPage() {
  const { section } = useSearch({ from: '/filaments' });
  const navigate = useNavigate({ from: '/filaments' });
  const { t } = useLingui();
  return (
    <RequireView permission="catalog.view" title={t`Filaments`}>
      <FilamentsView
        section={section ?? 'colours'}
        // Switching sections replaces the address, so Back leaves the page instead of the section.
        onSectionChange={(next) =>
          void navigate({ search: next === 'colours' ? {} : { section: next }, replace: true })
        }
      />
    </RequireView>
  );
}
