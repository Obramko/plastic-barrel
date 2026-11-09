import { useLingui } from '@lingui/react/macro';
import { RequireView } from '../features/access/RequireView.tsx';
import { NeedsDetailsView } from '../features/printing/NeedsDetails.tsx';

export function NeedsDetailsPage() {
  const { t } = useLingui();
  return (
    <RequireView permission="rejects.view" title={t`Needs details`}>
      <NeedsDetailsView />
    </RequireView>
  );
}
