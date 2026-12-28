import { useLingui } from '@lingui/react/macro';
import { useParams, useSearch } from '@tanstack/react-router';
import { RequireView } from '../features/access/RequireView.tsx';
import { FillPage } from '../features/fill/FillPage.tsx';

export function FillPlatePage() {
  const { plateId } = useParams({ from: '/plates/$plateId/fill' });
  const { part } = useSearch({ from: '/plates/$plateId/fill' });
  const { t } = useLingui();
  return (
    <RequireView permission="catalog.view" title={t`Fill the bed`}>
      <FillPage key={plateId} plateId={plateId} partId={part} />
    </RequireView>
  );
}
