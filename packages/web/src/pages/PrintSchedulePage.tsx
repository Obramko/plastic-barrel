import { useLingui } from '@lingui/react/macro';
import { RequireView } from '../features/access/RequireView.tsx';
import { PrintSchedule } from '../features/queues/bars/PrintSchedule.tsx';

export function PrintSchedulePage() {
  const { t } = useLingui();
  return (
    <RequireView permission="queues.view" title={t`Print schedule`}>
      <PrintSchedule />
    </RequireView>
  );
}
