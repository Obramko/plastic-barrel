import { useParams, useSearch } from '@tanstack/react-router';
import { PrinterSettings } from '../features/printer/PrinterSettings.tsx';

export function PrinterSettingsPage() {
  const { printerId } = useParams({ from: '/printers/$printerId/settings' });
  const { from } = useSearch({ from: '/printers/$printerId/settings' });
  return <PrinterSettings key={printerId} printerId={printerId} from={from} />;
}
