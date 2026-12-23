import { useLingui } from '@lingui/react/macro';
import { useParams, useSearch } from '@tanstack/react-router';
import { RequireView } from '../features/access/RequireView.tsx';
import { PartDetail } from '../features/production/PartDetail.tsx';
import { PartsView } from '../features/production/PartsView.tsx';
import { PlateDetail } from '../features/production/PlateDetail.tsx';
import { PlatesView } from '../features/production/PlatesView.tsx';
import { ProductDetail } from '../features/production/ProductDetail.tsx';
import { ProductsView } from '../features/production/ProductsView.tsx';

export function PartsPage() {
  const { t } = useLingui();
  return (
    <RequireView permission="catalog.view" title={t`Parts`}>
      <PartsView />
    </RequireView>
  );
}

export function PartPage() {
  const { partId } = useParams({ from: '/parts/$partId' });
  const { t } = useLingui();
  // A new key per part, so moving between parts starts each page fresh.
  return (
    <RequireView permission="catalog.view" title={t`Parts`}>
      <PartDetail key={partId} partId={partId} />
    </RequireView>
  );
}

export function ProductsPage() {
  const search = useSearch({ from: '/products' });
  const { t } = useLingui();
  return (
    <RequireView permission="catalog.view" title={t`Products`}>
      <ProductsView {...search} />
    </RequireView>
  );
}

export function ProductPage() {
  const { productId } = useParams({ from: '/products/$productId' });
  const { t } = useLingui();
  return (
    <RequireView permission="catalog.view" title={t`Products`}>
      <ProductDetail key={productId} productId={productId} />
    </RequireView>
  );
}

export function PlatesPage() {
  const { link, profile, printOnce } = useSearch({ from: '/plates' });
  const { t } = useLingui();
  return (
    <RequireView permission="catalog.view" title={t`Plates`}>
      <PlatesView
        linkId={link ?? null}
        profileId={profile ?? null}
        printOnceId={printOnce ?? null}
      />
    </RequireView>
  );
}

export function PlatePage() {
  const { plateId } = useParams({ from: '/plates/$plateId' });
  const { t } = useLingui();
  return (
    <RequireView permission="catalog.view" title={t`Plates`}>
      <PlateDetail key={plateId} plateId={plateId} />
    </RequireView>
  );
}
