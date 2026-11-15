import { useSearch } from '@tanstack/react-router';
import { ConditionPage as Page } from '../features/condition/ConditionPage.tsx';

/** `/condition`: every printer's condition in one table (F75); `?printer=` opens that one's panel. */
export function ConditionPage() {
  return <Page printerId={useSearch({ from: '/condition' }).printer} />;
}
