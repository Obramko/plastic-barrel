import { useParams } from '@tanstack/react-router';
import { ArchivedPrinterPage } from '../features/archive/ArchivedPrinterPage.tsx';

export function ArchivedPrinterRoute() {
  const { printerId } = useParams({ from: '/archive/$printerId' });
  return <ArchivedPrinterPage key={printerId} printerId={printerId} />;
}
