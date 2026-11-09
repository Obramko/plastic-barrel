import { useLingui } from '@lingui/react/macro';
import { RequireView } from '../features/access/RequireView.tsx';
import { QueuesView } from '../features/queues/QueuesView.tsx';

export function QueuesPage() {
  const { t } = useLingui();
  return (
    <RequireView permission="queues.view" title={t`Queues`}>
      <QueuesView />
    </RequireView>
  );
}
