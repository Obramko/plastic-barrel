import { useLingui } from '@lingui/react/macro';
import { useSearch } from '@tanstack/react-router';
import { RequireView } from '../features/access/RequireView.tsx';
import { QueuesView } from '../features/queues/QueuesView.tsx';

export function QueuesPage() {
  const search = useSearch({ from: '/queues' });
  const { t } = useLingui();
  return (
    <RequireView permission="queues.view" title={t`Queues`}>
      <QueuesView {...search} />
    </RequireView>
  );
}
