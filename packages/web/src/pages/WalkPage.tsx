import { useSearch } from '@tanstack/react-router';
import { WalkScreen } from '../features/walk/WalkScreen.tsx';

export function WalkPage() {
  return <WalkScreen search={useSearch({ from: '/walk' })} />;
}
