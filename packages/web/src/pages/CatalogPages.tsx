import { useParams, useSearch } from '@tanstack/react-router';
import { PartDetail } from '../features/production/PartDetail.tsx';
import { PartsView } from '../features/production/PartsView.tsx';
import { PlateDetail } from '../features/production/PlateDetail.tsx';
import { PlatesView } from '../features/production/PlatesView.tsx';
import { ProductDetail } from '../features/production/ProductDetail.tsx';
import { ProductsView } from '../features/production/ProductsView.tsx';

export function PartsPage() {
  return <PartsView />;
}

export function PartPage() {
  const { partId } = useParams({ from: '/parts/$partId' });
  // A new key per part, so moving between parts starts each page fresh.
  return <PartDetail key={partId} partId={partId} />;
}

export function ProductsPage() {
  return <ProductsView />;
}

export function ProductPage() {
  const { productId } = useParams({ from: '/products/$productId' });
  return <ProductDetail key={productId} productId={productId} />;
}

export function PlatesPage() {
  const { link } = useSearch({ from: '/plates' });
  return <PlatesView linkId={link ?? null} />;
}

export function PlatePage() {
  const { plateId } = useParams({ from: '/plates/$plateId' });
  return <PlateDetail key={plateId} plateId={plateId} />;
}
