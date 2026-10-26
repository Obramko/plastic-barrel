import { useParams } from '@tanstack/react-router';
import { PrinterDetail } from '../features/printer/PrinterDetail.tsx';

export function PrinterPage() {
  const { printerId } = useParams({ from: '/printers/$printerId' });
  // A new key per printer, so moving between printers starts each page fresh.
  return <PrinterDetail key={printerId} printerId={printerId} />;
}
