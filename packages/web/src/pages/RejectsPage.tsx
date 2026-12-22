import { useLingui } from '@lingui/react/macro';
import { RequireView } from '../features/access/RequireView.tsx';
import { RejectsView } from '../features/rejects/RejectsView.tsx';

export function RejectsPage() {
  const { t } = useLingui();
  return (
    <RequireView permission="rejects.view" title={t`Rejects`}>
      <RejectsView />
    </RequireView>
  );
}
