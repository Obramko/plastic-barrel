import { useSearch } from '@tanstack/react-router';
import { PairView } from '../features/kiosk/PairView.tsx';

/** `/pair?code=…`, the address in a kiosk's QR code (kiosk design, section 3). */
export function PairPage() {
  const { code } = useSearch({ from: '/pair' });
  return <PairView code={code} />;
}
